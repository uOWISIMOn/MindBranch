import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from "react";
import Markdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type {
  Annotation,
  AnnotationStreamEvent,
  AnnotationTag,
  AnswerLength,
  CompactOutlineItem,
  Conversation,
  GroupColor,
  HealthStatus,
  Message,
  OutlineItem,
} from "../shared/domain";
import { api, streamAnnotationJob, streamChat } from "./api";

const TAGS: Array<{ id: AnnotationTag; label: string; symbol: string }> = [
  { id: "remember", label: "记住", symbol: "★" },
  { id: "confused", label: "不懂", symbol: "?" },
  { id: "challenge", label: "质疑", symbol: "!" },
  { id: "related", label: "关联", symbol: "↗" },
];
const GROUPS: GroupColor[] = [null, "red", "orange", "yellow", "green", "blue"];
const GROUP_LABELS: Record<Exclude<GroupColor, null>, string> = {
  red: "红组", orange: "橙组", yellow: "黄组", green: "绿组", blue: "蓝组",
};

interface LiveJob {
  jobId: string;
  childConversationId: string;
  title: string;
  text: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed" | "cancelling";
}

interface SelectionDraft {
  exactQuote: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  x: number;
  y: number;
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function headingId(messageId: string, line: number): string {
  return `outline-${messageId}-${line}`;
}

function buildOutline(content: string, messageId: string): OutlineItem[] {
  const result: OutlineItem[] = [];
  content.split("\n").forEach((line, index) => {
    const match = line.match(/^(#{1,3})\s+(.+?)\s*#*$/);
    if (!match) return;
    result.push({
      id: headingId(messageId, index + 1),
      title: match[2].replace(/[*_`]/g, "").trim(),
      level: match[1].length,
      line: index + 1,
    });
  });
  return result.length ? result : [{ id: `answer-${messageId}`, title: "回答正文", level: 1, line: 1 }];
}

function normalizeMath(content: string): string {
  return content
    .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expression) => `$$${expression}$$`)
    .replace(/\\\((.*?)\\\)/g, (_match, expression) => `$${expression}$`)
    .replace(/(?<![$`])\\frac\{([^{}\n]+)\}\{([^{}\n]+)\}/g, (_match, numerator, denominator) => `$\\frac{${numerator}}{${denominator}}$`);
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

function commonSuffixLength(left: string, right: string): number {
  let length = 0;
  while (length < left.length && length < right.length && left[left.length - 1 - length] === right[right.length - 1 - length]) length += 1;
  return length;
}

function commonPrefixLength(left: string, right: string): number {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length += 1;
  return length;
}

export function resolveAnnotationSpan(text: string, annotation: Pick<Annotation, "exactQuote" | "prefix" | "suffix" | "startOffset" | "endOffset">): { start: number; end: number } | null {
  const candidates: number[] = [];
  let index = text.indexOf(annotation.exactQuote);
  while (index >= 0) {
    candidates.push(index);
    index = text.indexOf(annotation.exactQuote, index + Math.max(1, annotation.exactQuote.length));
  }
  if (candidates.length) {
    const best = candidates.reduce((winner, candidate) => {
      const before = text.slice(Math.max(0, candidate - annotation.prefix.length), candidate);
      const after = text.slice(candidate + annotation.exactQuote.length, candidate + annotation.exactQuote.length + annotation.suffix.length);
      const score = commonSuffixLength(before, annotation.prefix) * 3
        + commonPrefixLength(after, annotation.suffix) * 3
        - Math.min(100, Math.abs(candidate - annotation.startOffset)) * .001;
      return score > winner.score ? { candidate, score } : winner;
    }, { candidate: candidates[0], score: Number.NEGATIVE_INFINITY }).candidate;
    return { start: best, end: best + annotation.exactQuote.length };
  }
  if (annotation.startOffset >= 0 && annotation.startOffset < text.length) {
    return { start: annotation.startOffset, end: Math.min(text.length, Math.max(annotation.startOffset + 1, annotation.endOffset)) };
  }
  return null;
}

function collectTextSegments(root: HTMLElement): TextSegment[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let offset = 0;
  let node = walker.nextNode() as Text | null;
  while (node) {
    const length = node.data.length;
    segments.push({ node, start: offset, end: offset + length });
    offset += length;
    node = walker.nextNode() as Text | null;
  }
  return segments;
}

function clearAnnotationHighlights(root: HTMLElement): void {
  const parents = new Set<Node>();
  root.querySelectorAll<HTMLElement>("mark.annotation-highlight").forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parents.add(parent);
    mark.replaceWith(document.createTextNode(mark.textContent || ""));
  });
  parents.forEach((parent) => parent.normalize());
}

function renderAnnotationHighlights(root: HTMLElement, annotations: Annotation[]): void {
  clearAnnotationHighlights(root);
  if (!annotations.length) return;
  const segments = collectTextSegments(root);
  const text = segments.map((segment) => segment.node.data).join("");
  const spans = annotations.flatMap((annotation) => {
    const span = resolveAnnotationSpan(text, annotation);
    return span ? [{ ...span, annotation }] : [];
  });

  for (const segment of [...segments].reverse()) {
    const overlaps = spans.filter((span) => span.start < segment.end && span.end > segment.start);
    if (!overlaps.length || !segment.node.parentNode) continue;
    const boundaries = Array.from(new Set([
      0,
      segment.node.data.length,
      ...overlaps.flatMap((span) => [
        Math.max(0, span.start - segment.start),
        Math.min(segment.node.data.length, span.end - segment.start),
      ]),
    ])).sort((left, right) => left - right);
    const fragment = document.createDocumentFragment();
    for (let boundary = 0; boundary < boundaries.length - 1; boundary += 1) {
      const start = boundaries[boundary];
      const end = boundaries[boundary + 1];
      const content = segment.node.data.slice(start, end);
      if (!content) continue;
      const globalStart = segment.start + start;
      const matching = overlaps.filter((span) => span.start <= globalStart && span.end >= segment.start + end);
      if (!matching.length) fragment.append(content);
      else {
        const mark = document.createElement("mark");
        mark.className = `annotation-highlight${matching.length > 1 ? " annotation-highlight-overlap" : ""}`;
        mark.dataset.annotationIds = matching.map((span) => span.annotation.id).join(" ");
        mark.textContent = content;
        fragment.append(mark);
      }
    }
    segment.node.replaceWith(fragment);
  }
}

let annotationFlashTimer: number | undefined;
let pendingAnnotationFlashId: string | null = null;

function flashAnnotation(annotationId: string, root: ParentNode = document): HTMLElement[] {
  pendingAnnotationFlashId = annotationId;
  document.querySelectorAll<HTMLElement>(".annotation-highlight-jump").forEach((mark) => mark.classList.remove("annotation-highlight-jump"));
  const highlights = Array.from(root.querySelectorAll<HTMLElement>("mark.annotation-highlight"))
    .filter((mark) => (mark.dataset.annotationIds || "").split(" ").includes(annotationId));
  highlights.forEach((mark) => {
    void mark.offsetWidth;
    mark.classList.add("annotation-highlight-jump");
  });
  if (annotationFlashTimer) window.clearTimeout(annotationFlashTimer);
  annotationFlashTimer = window.setTimeout(() => {
    highlights.forEach((mark) => mark.classList.remove("annotation-highlight-jump"));
    if (pendingAnnotationFlashId === annotationId) pendingAnnotationFlashId = null;
  }, 3000);
  return highlights;
}

function scrollToAnnotation(annotation: Annotation, attempt = 0): void {
  const article = document.getElementById(`answer-${annotation.messageId}`);
  const reader = article?.querySelector<HTMLElement>(".answer-reader");
  const scroller = article?.closest<HTMLElement>(".conversation-scroll");
  if (!article || !reader || !scroller) {
    if (attempt < 12) window.setTimeout(() => scrollToAnnotation(annotation, attempt + 1), 50);
    return;
  }

  const highlights = flashAnnotation(annotation.id, reader);
  let target: HTMLElement | null = highlights.at(0) || null;
  if (!target) {
    const contentRoot = reader.querySelector<HTMLElement>(".message-content");
    if (contentRoot) {
      const segments = collectTextSegments(contentRoot);
      const text = segments.map((segment) => segment.node.data).join("");
      const span = resolveAnnotationSpan(text, annotation);
      const segment = span && segments.find((item) => item.start <= span.start && item.end > span.start);
      target = segment?.node.parentElement || null;
    }
  }
  if (!target) target = article;

  scroller.scrollTo({ top: scroller.scrollTop, behavior: "auto" });
  window.requestAnimationFrame(() => {
    const targetRect = target!.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const top = scroller.scrollTop + targetRect.top - scrollerRect.top - scroller.clientHeight * .32;
    scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  });
}

export const MessageContent = memo(function MessageContent({
  content,
  role,
  messageId,
  streaming = false,
}: Pick<Message, "content" | "role"> & { messageId: string; streaming?: boolean }) {
  if (role === "user") return <div className="message-content plain-content">{content}</div>;
  const Heading = (level: 1 | 2 | 3) => ({ node, children, ...props }: any) => {
    const line = node?.position?.start?.line || 1;
    const id = headingId(messageId, line);
    if (level === 1) return <h1 {...props} id={id}>{children}</h1>;
    if (level === 2) return <h2 {...props} id={id}>{children}</h2>;
    return <h3 {...props} id={id}>{children}</h3>;
  };
  return (
    <div className="message-content markdown-content">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeRaw, rehypeSanitize, rehypeKatex]}
        components={{
          h1: Heading(1), h2: Heading(2), h3: Heading(3),
          a: ({ children, ...props }) => <a {...props} target="_blank" rel="noreferrer">{children}</a>,
        }}
      >
        {normalizeMath(content)}
      </Markdown>
      {streaming && <span className="cursor" />}
    </div>
  );
});

function SelectionPopup({
  draft,
  onClose,
  onSave,
}: {
  draft: SelectionDraft;
  onClose: () => void;
  onSave: (tags: AnnotationTag[], note: string, immediate: boolean, answerLength: AnswerLength) => Promise<void>;
}) {
  const [selectedTags, setSelectedTags] = useState<AnnotationTag[]>([]);
  const [note, setNote] = useState("");
  const [answerLength, setAnswerLength] = useState<AnswerLength>("short");
  const [saving, setSaving] = useState(false);
  const save = async (immediate: boolean) => {
    setSaving(true);
    try { await onSave(selectedTags, note, immediate, answerLength); } finally { setSaving(false); }
  };
  return (
    <div className="selection-popup" style={{ left: draft.x, top: draft.y }}>
      <div className="selection-popup-head"><strong>创建批注</strong><button onClick={onClose}>×</button></div>
      <div className="tag-picker">
        {TAGS.map((tag) => (
          <button
            key={tag.id}
            className={selectedTags.includes(tag.id) ? "active" : ""}
            onClick={() => setSelectedTags((current) => current.includes(tag.id)
              ? current.filter((item) => item !== tag.id)
              : [...current, tag.id])}
          >
            <span>{tag.symbol}</span>{tag.label}
          </button>
        ))}
      </div>
      <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="写下此刻的想法（可选）" rows={3} />
      <label className="answer-length-picker">回答长度
        <select value={answerLength} onChange={(event) => setAnswerLength(event.target.value as AnswerLength)}>
          <option value="short">短回答（默认）</option>
          <option value="medium">中回答</option>
          <option value="long">长回答</option>
        </select>
      </label>
      <div className="selection-actions">
        <button disabled={saving} onClick={() => void save(false)}>稍后处理</button>
        <button className="primary" disabled={saving || (!selectedTags.length && !note.trim())} onClick={() => void save(true)}>
          立即处理
        </button>
      </div>
    </div>
  );
}

function AnnotationRail({
  message,
  outline,
  annotations,
  unreadOutlineIds,
  onOutlineSeen,
  onUpdate,
  onProcess,
}: {
  message: Message;
  outline: OutlineItem[];
  annotations: Annotation[];
  unreadOutlineIds: Set<string>;
  onOutlineSeen: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Pick<Annotation, "included">> & { groupColor?: GroupColor }) => Promise<void>;
  onProcess: (ids: string[], answerLength: AnswerLength) => Promise<void>;
}) {
  const [answerLength, setAnswerLength] = useState<AnswerLength>("short");
  const eligible = annotations.filter((item) => item.included && ["saved", "cancelled", "failed"].includes(item.status));
  const processGroups = async () => {
    const grouped = new Map<string, string[]>();
    for (const annotation of eligible) {
      const key = annotation.groupColor || "ungrouped";
      grouped.set(key, [...(grouped.get(key) || []), annotation.id]);
    }
    for (const ids of grouped.values()) await onProcess(ids, answerLength);
  };
  return (
    <aside className="annotation-rail">
      <section className="outline-section">
        <div className="rail-title"><strong>目录</strong><span>{outline.length}</span></div>
        <nav>
          {outline.map((item) => (
            <button
              key={item.id}
              className={`outline-level-${item.level} ${unreadOutlineIds.has(item.id) ? "unread" : ""}`}
              onClick={() => {
                onOutlineSeen(item.id);
                document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              {item.title}{unreadOutlineIds.has(item.id) && <i />}
            </button>
          ))}
        </nav>
      </section>
      <section className="annotations-section">
        <div className="rail-title"><strong>批注</strong><span>{annotations.length}</span></div>
        {!annotations.length && <p className="rail-empty">选择回答文字即可记录想法。</p>}
        <div className="annotation-cards">
          {annotations.map((annotation) => {
            const next = GROUPS[(GROUPS.indexOf(annotation.groupColor) + 1) % GROUPS.length];
            return (
              <article key={annotation.id} className={`annotation-card group-${annotation.groupColor || "none"}`}>
                <div className="annotation-card-top">
                  <input
                    type="checkbox"
                    checked={annotation.included}
                    onChange={(event) => void onUpdate(annotation.id, { included: event.target.checked })}
                    aria-label="是否处理此批注"
                  />
                  <button
                    className={`group-cycle group-${annotation.groupColor || "none"}`}
                    onClick={() => void onUpdate(annotation.id, { groupColor: next })}
                    title="点击依次切换红、橙、黄、绿、蓝、未分组"
                  >
                    <span />{annotation.groupColor ? GROUP_LABELS[annotation.groupColor] : "未分组"}
                  </button>
                  <small>{annotation.status}</small>
                </div>
                <button className="annotation-quote" onClick={() => scrollToAnnotation(annotation)}>
                  “{annotation.exactQuote}”
                </button>
                {!!annotation.tags.length && (
                  <div className="annotation-tags">{annotation.tags.map((id) => <span key={id}>{TAGS.find((tag) => tag.id === id)?.label}</span>)}</div>
                )}
                {annotation.note && <p>{annotation.note}</p>}
              </article>
            );
          })}
        </div>
      </section>
      {!!eligible.length && (
        <div className="process-controls">
          <select value={answerLength} onChange={(event) => setAnswerLength(event.target.value as AnswerLength)}>
            <option value="short">短回答</option><option value="medium">中回答</option><option value="long">长回答</option>
          </select>
          <button className="process-selected" onClick={() => void processGroups()}>按颜色处理</button>
        </div>
      )}
    </aside>
  );
}

function AnswerBlock({
  conversationId,
  message,
  annotations,
  onAnnotationsChanged,
  onProcess,
  onOutlineSeen,
}: {
  conversationId: string;
  message: Message;
  annotations: Annotation[];
  onAnnotationsChanged: () => Promise<void>;
  onProcess: (ids: string[], answerLength: AnswerLength) => Promise<void>;
  onOutlineSeen: (id: string) => void;
}) {
  const readerRef = useRef<HTMLDivElement>(null);
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null);

  useLayoutEffect(() => {
    const contentRoot = readerRef.current?.querySelector<HTMLElement>(".message-content");
    if (contentRoot) {
      renderAnnotationHighlights(contentRoot, annotations);
      if (pendingAnnotationFlashId && annotations.some((annotation) => annotation.id === pendingAnnotationFlashId)) {
        flashAnnotation(pendingAnnotationFlashId, contentRoot);
      }
    }
  }, [message.content, annotations]);

  useEffect(() => {
    if (!selectionDraft) return;
    const closeOnBlank = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest(".selection-popup")) setSelectionDraft(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectionDraft(null);
    };
    document.addEventListener("pointerdown", closeOnBlank);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnBlank);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [selectionDraft]);

  useEffect(() => {
    const reader = readerRef.current;
    const scrollRoot = reader?.closest(".conversation-scroll");
    if (!reader || !scrollRoot) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) onOutlineSeen((entry.target as HTMLElement).id);
    }, { root: scrollRoot, threshold: 0.35 });
    const headings = reader.querySelectorAll<HTMLElement>("[id^='outline-']");
    if (headings.length) headings.forEach((heading) => observer.observe(heading));
    else {
      const answer = reader.closest<HTMLElement>(".answer-block");
      if (answer) observer.observe(answer);
    }
    return () => observer.disconnect();
  }, [message.content, onOutlineSeen]);

  const captureSelection = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const root = readerRef.current?.querySelector<HTMLElement>(".message-content");
    const selection = window.getSelection();
    if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const raw = selection.toString();
    const exactQuote = raw.trim();
    if (!exactQuote) return;
    const before = document.createRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const leading = raw.indexOf(exactQuote);
    const startOffset = before.toString().length + Math.max(0, leading);
    const fullText = root.textContent || "";
    const endOffset = startOffset + exactQuote.length;
    const rect = range.getBoundingClientRect();
    setSelectionDraft({
      exactQuote,
      prefix: fullText.slice(Math.max(0, startOffset - 80), startOffset),
      suffix: fullText.slice(endOffset, endOffset + 80),
      startOffset,
      endOffset,
      x: Math.max(12, Math.min(rect.left, window.innerWidth - 350)),
      y: Math.min(rect.bottom + 10, window.innerHeight - 300),
    });
  };

  const saveAnnotation = async (tags: AnnotationTag[], note: string, immediate: boolean, answerLength: AnswerLength) => {
    if (!selectionDraft) return;
    const annotation = await api.createAnnotation({
      conversationId,
      messageId: message.id,
      exactQuote: selectionDraft.exactQuote,
      prefix: selectionDraft.prefix,
      suffix: selectionDraft.suffix,
      startOffset: selectionDraft.startOffset,
      endOffset: selectionDraft.endOffset,
      tags,
      note,
    });
    setSelectionDraft(null);
    window.getSelection()?.removeAllRanges();
    await onAnnotationsChanged();
    if (immediate) await onProcess([annotation.id], answerLength);
  };

  return (
    <article className="answer-block" id={`answer-${message.id}`} data-message-id={message.id}>
      <div className="answer-reader" ref={readerRef} onMouseUp={captureSelection}>
        <div className="message-meta"><span>AI</span><time>{formatTime(message.createdAt)}</time></div>
        <MessageContent content={message.content} role="assistant" messageId={message.id} />
      </div>
      {selectionDraft && (
        <SelectionPopup draft={selectionDraft} onClose={() => setSelectionDraft(null)} onSave={saveAnnotation} />
      )}
    </article>
  );
}

function ConversationWorkspace({
  conversation,
  compact = false,
  slotId,
  disabled,
  refreshToken,
  externalStream,
  unreadOutlineIds,
  onProcess,
  onChanged,
  onTrash,
  onOutlineChange,
  onOutlineSeen,
  onJumpToSource,
  onError,
}: {
  conversation: Conversation;
  compact?: boolean;
  slotId: "main" | "child";
  disabled: boolean;
  refreshToken: number;
  externalStream?: LiveJob;
  unreadOutlineIds: Set<string>;
  onProcess: (ids: string[], answerLength: AnswerLength) => Promise<void>;
  onChanged: () => Promise<void>;
  onTrash: (id: string) => Promise<void>;
  onOutlineChange: (conversationId: string, outline: CompactOutlineItem[], markUnread: boolean) => void;
  onOutlineSeen: (conversationId: string, id: string) => void;
  onJumpToSource: (annotation: Annotation) => void;
  onError: (message: string) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadedConversationId, setLoadedConversationId] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [sourceAnnotations, setSourceAnnotations] = useState<Annotation[]>([]);
  const [activeAnswerId, setActiveAnswerId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const knownAssistantIds = useRef<Set<string>>(new Set());
  const restoredForConversation = useRef<string | null>(null);
  const conversationIdRef = useRef(conversation.id);

  const reloadAnnotations = async () => {
    setAnnotations(await api.annotations(conversation.id));
  };

  const reload = async () => {
    const requestedConversationId = conversation.id;
    const [nextMessages, nextAnnotations, nextSources] = await Promise.all([
      api.messages(conversation.id),
      api.annotations(conversation.id),
      conversation.parentConversationId ? api.sourceAnnotations(conversation.id) : Promise.resolve([]),
    ]);
    if (conversationIdRef.current !== requestedConversationId) return;
    setMessages(nextMessages);
    setLoadedConversationId(requestedConversationId);
    setAnnotations(nextAnnotations);
    setSourceAnnotations(nextSources);
    const assistants = nextMessages.filter((message) => message.role === "assistant");
    if (!activeAnswerId && assistants.length) setActiveAnswerId(assistants[0].id);
    const initialLoad = knownAssistantIds.current.size === 0;
    const hasNewAnswer = assistants.some((message) => !knownAssistantIds.current.has(message.id));
    knownAssistantIds.current = new Set(assistants.map((message) => message.id));
    void Promise.all(assistants.map(async (message) => {
      const longOutline = buildOutline(message.content, message.id);
      return api.compactOutline(conversation.id, message.id, longOutline)
        .catch(() => longOutline.filter((item) => item.level <= 2).slice(0, 5).map((item) => ({ id: item.id, title: item.title.slice(0, 14) })));
    })).then((compactItems) => {
      if (conversationIdRef.current === requestedConversationId) {
        onOutlineChange(conversation.id, compactItems.flat(), !initialLoad && hasNewAnswer);
      }
    });
  };

  useEffect(() => {
    conversationIdRef.current = conversation.id;
    knownAssistantIds.current = new Set();
    restoredForConversation.current = null;
    setActiveAnswerId(null);
    setMessages([]);
    setAnnotations([]);
    setSourceAnnotations([]);
    setLoadedConversationId(null);
  }, [conversation.id]);

  useEffect(() => {
    void reload();
  }, [conversation.id, refreshToken]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !messages.length || loadedConversationId !== conversation.id || restoredForConversation.current === conversation.id) return;
    restoredForConversation.current = conversation.id;
    const saved = Number(localStorage.getItem(`mindbranch:scroll:${slotId}:${conversation.id}`) || 0);
    requestAnimationFrame(() => {
      scroller.scrollTop = Number.isFinite(saved) ? saved : 0;
      updateActiveAnswer();
    });
  }, [messages, loadedConversationId, conversation.id, slotId]);

  useEffect(() => () => {
    const scroller = scrollRef.current;
    if (scroller) localStorage.setItem(`mindbranch:scroll:${slotId}:${conversation.id}`, String(scroller.scrollTop));
  }, [conversation.id, slotId]);

  useEffect(() => {
    const liveText = streamingText || externalStream?.text;
    if (liveText) {
      const liveId = streamingText ? `stream-${conversation.id}` : `job-${externalStream?.jobId}`;
      onOutlineChange(
        conversation.id,
        buildOutline(liveText, liveId).filter((item) => item.level <= 2).slice(0, 5).map((item) => ({ id: item.id, title: item.title.slice(0, 14) })),
        true,
      );
    }
  }, [streamingText, externalStream?.text]);

  const markVisibleUnread = () => {
    const scroller = scrollRef.current;
    if (!scroller || !unreadOutlineIds.size) return;
    const viewport = scroller.getBoundingClientRect();
    for (const id of unreadOutlineIds) {
      if (id === "__conversation__") continue;
      const element = document.getElementById(id);
      if (!element || !scroller.contains(element)) continue;
      const rect = element.getBoundingClientRect();
      const answer = element.closest<HTMLElement>(".answer-block, .streaming-answer") || element;
      const headings = Array.from(answer.querySelectorAll<HTMLElement>("[id^='outline-']"));
      const headingIndex = headings.indexOf(element);
      const nextHeading = headingIndex >= 0 ? headings[headingIndex + 1] : null;
      const sectionBottom = nextHeading?.getBoundingClientRect().top || answer.getBoundingClientRect().bottom;
      if (rect.top < viewport.bottom - 12 && sectionBottom > viewport.top + 12) {
        onOutlineSeen(conversation.id, id);
      }
    }
  };

  const updateActiveAnswer = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    localStorage.setItem(`mindbranch:scroll:${slotId}:${conversation.id}`, String(scroller.scrollTop));
    markVisibleUnread();
    const blocks = Array.from(scroller.querySelectorAll<HTMLElement>(".answer-block[data-message-id]"));
    if (!blocks.length) return;
    const scrollerTop = scroller.getBoundingClientRect().top;
    let active = blocks[0];
    for (const block of blocks) {
      if (block.getBoundingClientRect().top <= scrollerTop + 100) active = block;
      else break;
    }
    const id = active.dataset.messageId;
    if (id && id !== activeAnswerId) setActiveAnswerId(id);
  };

  const unreadOutlineKey = Array.from(unreadOutlineIds).sort().join("|");
  useEffect(() => {
    const frame = window.requestAnimationFrame(markVisibleUnread);
    return () => window.cancelAnimationFrame(frame);
  }, [streamingText, externalStream?.text, unreadOutlineKey]);

  const submit = async (answerLength: "short" | "long") => {
    const content = draft.trim();
    if (!content || busy || disabled) return;
    setDraft("");
    setBusy(true);
    setStreamingText("");
    try {
      await streamChat(conversation.id, content, answerLength, (streamEvent) => {
        if (streamEvent.type === "delta") setStreamingText((current) => current + streamEvent.text);
        if (streamEvent.type === "assistant_done") setStreamingText("");
        if (streamEvent.type === "error") onError(streamEvent.message);
      });
      await reload();
      await onChanged();
    } finally {
      setBusy(false);
      setStreamingText("");
    }
  };

  const byMessage = useMemo(() => {
    const result = new Map<string, Annotation[]>();
    for (const annotation of annotations) result.set(annotation.messageId, [...(result.get(annotation.messageId) || []), annotation]);
    return result;
  }, [annotations]);
  const jobActive = externalStream && ["queued", "running", "cancelling"].includes(externalStream.status);
  const assistantMessages = messages.filter((message) => message.role === "assistant");
  const activeAnswer = assistantMessages.find((message) => message.id === activeAnswerId) || assistantMessages[0] || null;
  const liveText = streamingText || externalStream?.text || "";
  const liveId = streamingText ? `stream-${conversation.id}` : `job-${externalStream?.jobId}`;
  const railMessage = activeAnswer || (liveText ? {
    id: liveId,
    conversationId: conversation.id,
    role: "assistant" as const,
    content: liveText,
    sequence: messages.length + 1,
    responseId: null,
    createdAt: new Date().toISOString(),
  } : null);
  const railOutline = railMessage ? buildOutline(railMessage.content, railMessage.id) : [];
  const updateAnnotation = async (id: string, patch: Partial<Pick<Annotation, "included">> & { groupColor?: GroupColor }) => {
    await api.updateAnnotation(id, patch);
    await reloadAnnotations();
  };

  return (
    <section className={`conversation-workspace ${compact ? "compact" : ""}`}>
      <header className="conversation-heading">
        <div><span className="eyebrow">{compact ? "CHILD WORKSPACE" : "MAIN WORKSPACE"}</span><h1>{conversation.title}</h1></div>
        <div className="heading-actions"><span className="model-pill">{conversation.model}</span><button onClick={() => void onTrash(conversation.id)}>移入回收站</button></div>
      </header>
      <div className="conversation-body">
        <div className="conversation-scroll" ref={scrollRef} onScroll={updateActiveAnswer}>
          {!messages.length && !externalStream && <div className="empty-chat"><div className="empty-symbol">枝</div><h3>从一个问题开始</h3></div>}
          {messages.map((message, index) => message.role === "user" ? (
            <div key={message.id} className={`question-row ${index === 0 && sourceAnnotations.length ? "with-sources" : ""}`}>
              <article className="user-message">
                <div className="message-meta"><span>你</span><time>{formatTime(message.createdAt)}</time></div>
                <MessageContent content={message.content} role="user" messageId={message.id} />
              </article>
              {index === 0 && !!sourceAnnotations.length && (
                <aside className="source-annotations">
                  <strong>本回答来自以下批注</strong>
                  {sourceAnnotations.map((annotation) => (
                    <button key={annotation.id} onClick={() => onJumpToSource(annotation)}>
                      <span>“{annotation.exactQuote}”</span>{annotation.note && <small>{annotation.note}</small>}
                    </button>
                  ))}
                </aside>
              )}
            </div>
          ) : (
            <AnswerBlock
              key={message.id}
              conversationId={conversation.id}
              message={message}
              annotations={byMessage.get(message.id) || []}
              onAnnotationsChanged={reloadAnnotations}
              onProcess={onProcess}
              onOutlineSeen={(id) => onOutlineSeen(conversation.id, id)}
            />
          ))}
          {streamingText && (
            <div className="streaming-answer" id={`answer-stream-${conversation.id}`}>
              <div className="message-meta"><span>AI</span><span className="live-dot">生成中</span></div>
              <MessageContent content={streamingText} role="assistant" messageId={`stream-${conversation.id}`} streaming />
            </div>
          )}
          {externalStream && !messages.some((item) => item.role === "assistant") && (
            <div className="streaming-answer branch-stream" id={`answer-job-${externalStream.jobId}`}>
              <div className="message-meta"><span>AI 分支</span><span className="live-dot">{externalStream.status === "queued" ? "等待处理" : externalStream.status}</span></div>
              {externalStream.text
                ? <MessageContent content={externalStream.text} role="assistant" messageId={`job-${externalStream.jobId}`} streaming={jobActive} />
                : <p className="queued-copy">3 秒撤回窗口结束后开始生成…</p>}
            </div>
          )}
        </div>
        {railMessage && (
          <AnnotationRail
            key={railMessage.id}
            message={railMessage}
            outline={railOutline}
            annotations={activeAnswer ? byMessage.get(activeAnswer.id) || [] : []}
            unreadOutlineIds={unreadOutlineIds}
            onOutlineSeen={(id) => onOutlineSeen(conversation.id, id)}
            onUpdate={updateAnnotation}
            onProcess={onProcess}
          />
        )}
      </div>
      <form className="composer" onSubmit={(event: FormEvent) => { event.preventDefault(); void submit("short"); }}>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={disabled ? "请先配置 API Key" : "继续提问，Enter 发送短回答"}
          disabled={disabled || busy || Boolean(jobActive)}
          rows={2}
        />
        <div className="answer-buttons">
          <button type="submit" className="send-button short-answer" disabled={disabled || busy || !draft.trim() || Boolean(jobActive)}>{busy ? "生成中…" : "短回答"}</button>
          <button type="button" className="send-button long-answer" disabled={disabled || busy || !draft.trim() || Boolean(jobActive)} onClick={() => void submit("long")}>长回答</button>
        </div>
      </form>
    </section>
  );
}

function BranchTree({
  conversations,
  outlines,
  unread,
  activeId,
  onSelect,
  onSelectOutline,
}: {
  conversations: Conversation[];
  outlines: Record<string, CompactOutlineItem[]>;
  unread: Record<string, string[]>;
  activeId: string | null;
  onSelect: (id: string) => void;
  onSelectOutline: (conversationId: string, outlineId: string) => void;
}) {
  const children = useMemo(() => {
    const map = new Map<string | null, Conversation[]>();
    for (const item of conversations) map.set(item.parentConversationId, [...(map.get(item.parentConversationId) || []), item]);
    return map;
  }, [conversations]);
  const render = (parentId: string | null, depth = 0): React.ReactNode => (children.get(parentId) || []).map((item) => (
    <div key={item.id}>
      <button className={`branch-item ${activeId === item.id ? "active" : ""} ${unread[item.id]?.length ? "unread" : ""}`} style={{ paddingLeft: 12 + depth * 14 }} onClick={() => onSelect(item.id)}>
        <span className="branch-mark">{depth ? "└" : "●"}</span><span>{item.title}</span>{unread[item.id]?.length ? <i /> : null}
      </button>
      {!!outlines[item.id]?.length && (
        <div className="branch-outline">
          {outlines[item.id].map((outline) => (
            <button className={unread[item.id]?.includes(outline.id) ? "unread" : ""} key={outline.id} style={{ paddingLeft: 26 + depth * 14 }} onClick={() => onSelectOutline(item.id, outline.id)}>
              {outline.title}{unread[item.id]?.includes(outline.id) ? <i /> : null}
            </button>
          ))}
        </div>
      )}
      {render(item.id, depth + 1)}
    </div>
  ));
  return <div className="branch-tree">{render(null)}</div>;
}

export default function App() {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [trash, setTrash] = useState<Conversation[]>([]);
  const [activeMainId, setActiveMainId] = useState<string | null>(null);
  const [activeChildId, setActiveChildId] = useState<string | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [outlines, setOutlines] = useState<Record<string, CompactOutlineItem[]>>({});
  const outlinesRef = useRef<Record<string, CompactOutlineItem[]>>({});
  const [unread, setUnread] = useState<Record<string, string[]>>(() => {
    try { return JSON.parse(localStorage.getItem("mindbranch:unread") || "{}"); } catch { return {}; }
  });
  const [liveJobs, setLiveJobs] = useState<Record<string, LiveJob>>({});
  const [refreshToken, setRefreshToken] = useState(0);
  const [error, setError] = useState("");

  const reloadConversations = async () => {
    const [active, trashed] = await Promise.all([api.conversations(), api.trash()]);
    setConversations(active);
    setTrash(trashed);
    return active;
  };

  useEffect(() => {
    void (async () => {
      try {
        const [status, active] = await Promise.all([api.health(), reloadConversations()]);
        setHealth(status);
        let list = active;
        if (!list.length) {
          const created = await api.createConversation();
          list = [created];
          setConversations(list);
        }
        const firstRoot = list.find((item) => !item.parentConversationId) || list[0];
        setActiveMainId(firstRoot.id);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "应用初始化失败");
      }
    })();
  }, []);

  const children = conversations.filter((item) => item.parentConversationId === activeMainId);
  useEffect(() => {
    const saved = localStorage.getItem(`mindbranch:active-child:${activeMainId}`);
    setActiveChildId(children.some((item) => item.id === saved) ? saved : children[0]?.id || null);
  }, [activeMainId]);

  useEffect(() => {
    localStorage.setItem("mindbranch:unread", JSON.stringify(unread));
  }, [unread]);

  const changed = async () => {
    await reloadConversations();
    setRefreshToken((value) => value + 1);
  };

  const processAnnotations = async (annotationIds: string[], answerLength: AnswerLength) => {
    try {
      await streamAnnotationJob(annotationIds, answerLength, (event: AnnotationStreamEvent) => {
        if (event.type === "job_queued") {
          setLiveJobs((current) => ({
            ...current,
            [event.child.id]: {
              jobId: event.job.id,
              childConversationId: event.child.id,
              title: event.child.title,
              text: "",
              status: "queued",
            },
          }));
          setUnread((current) => ({ ...current, [event.child.id]: Array.from(new Set([...(current[event.child.id] || []), "__conversation__"])) }));
          void changed();
        } else if (event.type === "job_started") {
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "running" } }));
          setRefreshToken((value) => value + 1);
        } else if (event.type === "delta") {
          setLiveJobs((current) => ({ ...current, [event.childConversationId]: { ...current[event.childConversationId], text: (current[event.childConversationId]?.text || "") + event.text } }));
        } else if (event.type === "done") {
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "completed" } }));
          void changed();
        } else if (event.type === "job_cancelled") {
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "cancelled" } }));
          void changed();
        } else if (event.type === "job_failed") {
          setError(event.message);
          setLiveJobs((current) => ({ ...current, [event.job.childConversationId]: { ...current[event.job.childConversationId], status: "failed" } }));
        }
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "批注处理失败");
    }
  };

  const cancelJob = async (job: LiveJob) => {
    setLiveJobs((current) => ({ ...current, [job.childConversationId]: { ...job, status: "cancelling" } }));
    await api.cancelJob(job.jobId);
  };

  const trashConversation = async (id: string) => {
    await api.trashConversation(id);
    const list = await reloadConversations();
    if (id === activeChildId) {
      setActiveChildId(null);
      localStorage.removeItem(`mindbranch:active-child:${activeMainId}`);
    }
    if (id === activeMainId) {
      const root = list.find((item) => !item.parentConversationId);
      setActiveMainId(root?.id || null);
    }
    setRefreshToken((value) => value + 1);
  };

  const restoreConversation = async (id: string) => {
    await api.restoreConversation(id);
    await reloadConversations();
  };

  const createConversation = async () => {
    const created = await api.createConversation();
    await reloadConversations();
    setActiveMainId(created.id);
  };

  const activeMain = conversations.find((item) => item.id === activeMainId) || null;
  const activeChild = conversations.find((item) => item.id === activeChildId) || null;
  const chatDisabled = Boolean(health && !health.apiKeyConfigured && !health.mockMode);
  const activeJobList = Object.values(liveJobs).filter((job) => ["queued", "running", "cancelling"].includes(job.status));
  const updateOutline = (conversationId: string, outline: CompactOutlineItem[], markUnread: boolean) => {
    const previousOutline = outlinesRef.current[conversationId] || [];
    const previousIds = new Set(previousOutline.map((item) => item.id));
    outlinesRef.current = { ...outlinesRef.current, [conversationId]: outline };
    setOutlines(outlinesRef.current);
    setUnread((unreadState) => {
      const currentUnread = unreadState[conversationId] || [];
      const isTransient = (id: string) => id.includes("outline-stream-") || id.includes("answer-stream-") || id.includes("outline-job-") || id.includes("answer-job-");
      const lineNumber = (id: string) => id.match(/-(\d+)$/)?.[1] || null;
      const newIds = markUnread ? outline.filter((item) => {
        if (previousIds.has(item.id)) return false;
        const equivalentLiveItem = previousOutline.find((previous) => isTransient(previous.id)
          && (previous.title === item.title || (lineNumber(previous.id) && lineNumber(previous.id) === lineNumber(item.id))));
        return !equivalentLiveItem || currentUnread.includes(equivalentLiveItem.id);
      }).map((item) => item.id) : [];
      const outlineIds = new Set(outline.map((item) => item.id));
      const existing = currentUnread.filter((id) => {
        return !isTransient(id) || outlineIds.has(id);
      });
      const next = Array.from(new Set([...existing, ...newIds]));
      if (!next.length && !unreadState[conversationId]?.length) return unreadState;
      const result = { ...unreadState };
      if (next.length) result[conversationId] = next;
      else delete result[conversationId];
      return result;
    });
  };
  const markOutlineSeen = (conversationId: string, id: string) => {
    setUnread((current) => {
      const next = (current[conversationId] || []).filter((item) => item !== id && item !== "__conversation__");
      if (next.length === (current[conversationId] || []).length) return current;
      const result = { ...current };
      if (next.length) result[conversationId] = next;
      else delete result[conversationId];
      return result;
    });
  };
  const selectOutline = (conversationId: string, outlineId: string) => {
    setActiveMainId(conversationId);
    markOutlineSeen(conversationId, outlineId);
    window.setTimeout(() => document.getElementById(outlineId)?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  };
  const selectChild = (id: string) => {
    setActiveChildId(id);
    localStorage.setItem(`mindbranch:active-child:${activeMainId}`, id);
    markOutlineSeen(id, "__conversation__");
  };
  const jumpToSource = (annotation: Annotation) => {
    setActiveMainId(annotation.conversationId);
    window.setTimeout(() => scrollToAnnotation(annotation), 100);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/"><span>MB</span><strong>MindBranch</strong></a>
        <div className="system-status">
          <span className={`status-dot ${health?.mockMode ? "mock" : health?.apiKeyConfigured ? "online" : "offline"}`} />
          {!health ? "连接本地服务" : health.mockMode ? "模拟模式" : health.apiKeyConfigured ? "API 已连接" : "API 未配置"}
        </div>
      </header>
      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}>关闭</button></div>}
      {chatDisabled && <div className="setup-banner">请在 <code>.env</code> 中配置 <code>OPENAI_API_KEY</code>。</div>}

      <div className="workspace">
        <aside className="navigation-panel">
          <div className="panel-heading"><div><span className="eyebrow">BRANCHES</span><h2>会话分支</h2></div><button className="icon-button" onClick={() => void createConversation()}>＋</button></div>
          <BranchTree
            conversations={conversations}
            outlines={outlines}
            unread={unread}
            activeId={activeMainId}
            onSelect={(id) => {
              setActiveMainId(id);
              markOutlineSeen(id, "__conversation__");
            }}
            onSelectOutline={selectOutline}
          />
          <button className="trash-toggle" onClick={() => setShowTrash((value) => !value)}>回收站 <span>{trash.length}</span></button>
          {showTrash && (
            <div className="trash-list">
              {!trash.length && <p>回收站为空</p>}
              {trash.map((item) => <div key={item.id}><span>{item.title}</span><button onClick={() => void restoreConversation(item.id)}>恢复</button></div>)}
            </div>
          )}
        </aside>

        <main className={`content-stack ${children.length ? "has-children" : ""}`}>
          {activeMain && (
            <div className="main-zone">
              <ConversationWorkspace
                key={activeMain.id}
                slotId="main"
                conversation={activeMain}
                disabled={chatDisabled}
                refreshToken={refreshToken}
                externalStream={liveJobs[activeMain.id]}
                onProcess={processAnnotations}
                onChanged={changed}
                onTrash={trashConversation}
                onOutlineChange={updateOutline}
                unreadOutlineIds={new Set(unread[activeMain.id] || [])}
                onOutlineSeen={markOutlineSeen}
                onJumpToSource={jumpToSource}
                onError={setError}
              />
            </div>
          )}
          {!!children.length && (
            <section className="child-zone">
              <div className="child-tabs">
                <span>子会话</span>
                {children.map((child) => (
                  <button key={child.id} className={`${activeChildId === child.id ? "active" : ""} ${unread[child.id]?.length ? "unread" : ""}`} onClick={() => selectChild(child.id)}>
                    <i className={liveJobs[child.id]?.status || "saved"} />{child.title}
                  </button>
                ))}
              </div>
              {activeChild && (
                <ConversationWorkspace
                  compact
                  key={activeChild.id}
                  slotId="child"
                  conversation={activeChild}
                  disabled={chatDisabled}
                  refreshToken={refreshToken}
                  externalStream={liveJobs[activeChild.id]}
                  onProcess={processAnnotations}
                  onChanged={changed}
                  onTrash={trashConversation}
                  onOutlineChange={updateOutline}
                  unreadOutlineIds={new Set(unread[activeChild.id] || [])}
                  onOutlineSeen={markOutlineSeen}
                  onJumpToSource={jumpToSource}
                  onError={setError}
                />
              )}
              {!activeChild && <div className="child-placeholder">子会话已生成。点击上方未读标签后展开，不会打断主回答阅读位置。</div>}
            </section>
          )}
        </main>
      </div>

      <div className="job-toasts">
        {activeJobList.map((job) => (
          <div className="job-toast" key={job.jobId}>
            <div><strong>{job.status === "queued" ? "批注将在 3 秒后处理" : job.status === "cancelling" ? "正在停止" : "正在生成子回答"}</strong><span>{job.title}</span></div>
            {job.status !== "cancelling" && <button onClick={() => void cancelJob(job)}>{job.status === "queued" ? "撤回" : "停止生成"}</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
