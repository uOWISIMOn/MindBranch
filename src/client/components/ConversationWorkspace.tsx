import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent } from "react";
import type {
  Annotation,
  AnnotationTag,
  AnswerLength,
  CompactOutlineItem,
  Conversation,
  GroupColor,
  Message,
} from "../../shared/domain";
import { api, streamChat } from "../api";
import { buildOutline } from "../utils/outline";
import {
  handleHighlightNavigation,
  renderAnnotationHighlights,
} from "../utils/annotation-highlight";
import { resolveAnnotationSpan, selectionPopupPosition, type SelectionDraft } from "../utils/selection";
import { AnnotationHoverTooltip } from "./AnnotationHoverTooltip";
import { AnnotationRail } from "./AnnotationRail";
import { MessageContent } from "./MessageContent";
import { SelectionPopup } from "./SelectionPopup";

export interface LiveJob {
  jobId: string;
  childConversationId: string;
  title: string;
  text: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed" | "cancelling";
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

const ANSWER_LENGTH_LABELS: Record<AnswerLength, string> = {
  short: "短回答",
  medium: "中回答",
  long: "长回答",
};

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
    const popupPosition = selectionPopupPosition(rect);
    setSelectionDraft({
      exactQuote,
      prefix: fullText.slice(Math.max(0, startOffset - 80), startOffset),
      suffix: fullText.slice(endOffset, endOffset + 80),
      startOffset,
      endOffset,
      ...popupPosition,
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
      <div className="answer-reader" ref={readerRef} onMouseUp={captureSelection} onClick={handleHighlightNavigation}>
        <div className="message-meta"><span>AI</span><time>{formatTime(message.createdAt)}</time></div>
        <MessageContent content={message.content} role="assistant" messageId={message.id} />
      </div>
      {selectionDraft && (
        <SelectionPopup draft={selectionDraft} onSave={saveAnnotation} />
      )}
    </article>
  );
}

export function ConversationWorkspace({
  conversation,
  disabled,
  externalStream,
  unreadOutlineIds,
  onProcess,
  onChanged,
  onOutlineChange,
  onOutlineSeen,
  onJumpToSource,
  onError,
}: {
  conversation: Conversation;
  disabled: boolean;
  externalStream?: LiveJob;
  unreadOutlineIds: Set<string>;
  onProcess: (ids: string[], answerLength: AnswerLength) => Promise<void>;
  onChanged: () => Promise<void>;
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
  const [pendingQuestion, setPendingQuestion] = useState<{ content: string; createdAt: string } | null>(null);
  const [annotationWidth, setAnnotationWidth] = useState(() => Number(localStorage.getItem("mindbranch:annotation-width") || 320));
  const [defaultAnswerLength, setDefaultAnswerLength] = useState<AnswerLength>(() => {
    const stored = localStorage.getItem("mindbranch:default-answer-length");
    return stored === "short" || stored === "medium" || stored === "long" ? stored : "short";
  });
  const [streamingText, setStreamingText] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const resizingAnnotation = useRef(false);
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
    setPendingQuestion(null);
  }, [conversation.id]);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!resizingAnnotation.current || !bodyRef.current) return;
      const rect = bodyRef.current.getBoundingClientRect();
      const maxWidth = Math.min(560, rect.width * 0.55);
      const nextWidth = Math.min(maxWidth, Math.max(230, rect.right - event.clientX));
      setAnnotationWidth(nextWidth);
      localStorage.setItem("mindbranch:annotation-width", String(Math.round(nextWidth)));
    };
    const stop = () => {
      resizingAnnotation.current = false;
      document.body.classList.remove("is-resizing-annotation-rail");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
  }, []);

  useEffect(() => {
    void reload();
  }, [conversation.id, conversation.updatedAt]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !messages.length || loadedConversationId !== conversation.id || restoredForConversation.current === conversation.id) return;
    restoredForConversation.current = conversation.id;
    const saved = Number(localStorage.getItem(`mindbranch:scroll:main:${conversation.id}`) || 0);
    requestAnimationFrame(() => {
      scroller.scrollTop = Number.isFinite(saved) ? saved : 0;
      updateActiveAnswer();
    });
  }, [messages, loadedConversationId, conversation.id]);

  useEffect(() => () => {
    const scroller = scrollRef.current;
    if (scroller) localStorage.setItem(`mindbranch:scroll:main:${conversation.id}`, String(scroller.scrollTop));
  }, [conversation.id]);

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

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const nextHeight = Math.min(190, Math.max(65, textarea.scrollHeight));
    textarea.style.height = `${nextHeight}px`;
  }, [draft]);

  useEffect(() => {
    if (!pendingQuestion && !streamingText) return;
    const frame = window.requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pendingQuestion, streamingText]);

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
    localStorage.setItem(`mindbranch:scroll:main:${conversation.id}`, String(scroller.scrollTop));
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

  const submit = async (answerLength: AnswerLength) => {
    const content = draft.trim();
    if (!content || busy || disabled) return;
    setPendingQuestion({ content, createdAt: new Date().toISOString() });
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
      setPendingQuestion(null);
      await onChanged();
    } finally {
      setBusy(false);
      setStreamingText("");
      setPendingQuestion(null);
    }
  };

  const chooseAndSubmit = (answerLength: AnswerLength) => {
    setDefaultAnswerLength(answerLength);
    localStorage.setItem("mindbranch:default-answer-length", answerLength);
    void submit(answerLength);
  };

  const byMessage = useMemo(() => {
    const result = new Map<string, Annotation[]>();
    for (const annotation of annotations) result.set(annotation.messageId, [...(result.get(annotation.messageId) || []), annotation]);
    return result;
  }, [annotations]);
  const jobActive = externalStream && ["queued", "running", "cancelling"].includes(externalStream.status);
  const controlsBusy = busy || Boolean(jobActive);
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
    <section className={`conversation-workspace ${railMessage ? "has-rail" : "no-rail"}`} style={{ "--annotation-width": `${annotationWidth}px` } as CSSProperties}>
      <div className={`conversation-body ${railMessage ? "has-rail" : "no-rail"}`} ref={bodyRef}>
        <div className="conversation-scroll" ref={scrollRef} onScroll={updateActiveAnswer}>
          {!messages.length && !externalStream && !pendingQuestion && <div className="empty-chat"><div className="empty-symbol">MB</div><h3>问一个问题开始</h3></div>}
          {messages.map((message, index) => message.role === "user" ? (
            <div key={message.id} className={`question-row ${index === 0 && sourceAnnotations.length ? "with-sources" : ""}`}>
              <article className="user-message">
                <div className="message-meta"><span>你</span><time>{formatTime(message.createdAt)}</time></div>
                <MessageContent content={message.content} role="user" messageId={message.id} />
              </article>
              {index === 0 && !!sourceAnnotations.length && (
                <aside className="source-annotations">
                  <strong>来自原回答的批注</strong>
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
          {pendingQuestion && (
            <div className="question-row pending-question">
              <article className="user-message">
                <div className="message-meta"><span>你</span><time>{formatTime(pendingQuestion.createdAt)}</time></div>
                <MessageContent content={pendingQuestion.content} role="user" messageId={`pending-${conversation.id}`} />
              </article>
            </div>
          )}
          {streamingText && (
            <div className="streaming-answer" id={`answer-stream-${conversation.id}`}>
              <div className="message-meta"><span>AI</span><span className="live-dot">生成中</span></div>
              <MessageContent content={streamingText} role="assistant" messageId={`stream-${conversation.id}`} streaming />
            </div>
          )}
          {externalStream && !messages.some((item) => item.role === "assistant") && (
            <div className="streaming-answer branch-stream" id={`answer-job-${externalStream.jobId}`}>
              <div className="message-meta"><span>AI 分支</span><span className="live-dot">{externalStream.status === "queued" ? "等待开始" : externalStream.status}</span></div>
              {externalStream.text
                ? <MessageContent content={externalStream.text} role="assistant" messageId={`job-${externalStream.jobId}`} streaming={jobActive} />
                : <p className="queued-copy">正在等待 API...</p>}
            </div>
          )}
          <AnnotationHoverTooltip containerRef={scrollRef} annotations={annotations} />
        </div>
        {railMessage && (
          <div
            className="annotation-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize annotations"
            onPointerDown={(event) => {
              event.preventDefault();
              resizingAnnotation.current = true;
              document.body.classList.add("is-resizing-annotation-rail");
            }}
          />
        )}
        {railMessage && (
          <AnnotationRail
            key={railMessage.id}
            outline={railOutline}
            annotations={activeAnswer ? byMessage.get(activeAnswer.id) || [] : []}
            unreadOutlineIds={unreadOutlineIds}
            onOutlineSeen={(id) => onOutlineSeen(conversation.id, id)}
            onUpdate={updateAnnotation}
            onProcess={onProcess}
          />
        )}
      </div>
      <form className="composer" onSubmit={(event: FormEvent) => { event.preventDefault(); void submit(defaultAnswerLength); }}>
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={disabled ? "请先配置 API Key" : "继续提问，Enter 发送"}
          disabled={disabled || busy || Boolean(jobActive)}
          rows={2}
        />
        <div className="answer-buttons">
          {controlsBusy ? (
            <div className="answer-progress" aria-live="polite">
              <span />
              <strong>{busy ? "正在处理" : "批注处理中"}</strong>
              <small>{busy ? ANSWER_LENGTH_LABELS[defaultAnswerLength] : "请稍候"}</small>
            </div>
          ) : (["short", "medium", "long"] as const).map((answerLength) => (
            <button
              type="button"
              className={`send-button ${defaultAnswerLength === answerLength ? "active" : ""}`}
              disabled={disabled}
              onClick={() => chooseAndSubmit(answerLength)}
              key={answerLength}
            >
              {ANSWER_LENGTH_LABELS[answerLength]}
            </button>
          ))}
        </div>
      </form>
    </section>
  );
}
