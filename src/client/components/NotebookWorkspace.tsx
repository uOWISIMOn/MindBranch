import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { AnnotationTag, AnswerLength, Notebook, NotebookAnnotation } from "../../shared/domain";
import { api, streamChat } from "../api";
import { GROUP_LABELS, GROUPS, TAGS } from "../constants/annotations";
import { flashAnnotation, handleHighlightNavigation, renderAnnotationHighlights } from "../utils/annotation-highlight";
import { selectionPopupPosition, type SelectionDraft } from "../utils/selection";
import { AnnotationHoverTooltip } from "./AnnotationHoverTooltip";
import { MessageContent } from "./MessageContent";
import { SelectionPopup } from "./SelectionPopup";

interface NotebookWorkspaceProps {
  notebook: Notebook;
  initialMode: "edit" | "read";
  onUpdated: (notebook: Notebook) => void;
  onConversationsChanged: () => Promise<void>;
  onError: (message: string) => void;
}

export function NotebookWorkspace({
  notebook,
  initialMode,
  onUpdated,
  onConversationsChanged,
  onError,
}: NotebookWorkspaceProps) {
  const [mode, setMode] = useState<"edit" | "read">(initialMode);
  const [title, setTitle] = useState(notebook.title);
  const [content, setContent] = useState(notebook.content);
  const [annotations, setAnnotations] = useState<NotebookAnnotation[]>([]);
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null);
  const [asking, setAsking] = useState(false);
  const [answerLength, setAnswerLength] = useState<AnswerLength>("short");
  const readerRef = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);

  useEffect(() => {
    void api.notebookAnnotations(notebook.id).then(setAnnotations);
  }, [notebook.id]);

  useEffect(() => {
    if (!selectionDraft) return;
    const closePopup = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".selection-popup")) return;
      setSelectionDraft(null);
      window.getSelection()?.removeAllRanges();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setSelectionDraft(null);
      window.getSelection()?.removeAllRanges();
    };
    document.addEventListener("pointerdown", closePopup);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closePopup);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [selectionDraft]);

  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      void api.updateNotebook(notebook.id, { title, content }).then(onUpdated);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [title, content, notebook.id]);

  useLayoutEffect(() => {
    const root = readerRef.current?.querySelector<HTMLElement>(".message-content");
    if (root && mode === "read") renderAnnotationHighlights(root, annotations);
  }, [mode, content, annotations]);

  useLayoutEffect(() => {
    if (mode !== "read" || !readerRef.current) return;
    const saved = Number(localStorage.getItem(`mindbranch:notebook-scroll:${notebook.id}`) || 0);
    const frame = window.requestAnimationFrame(() => {
      if (readerRef.current) readerRef.current.scrollTop = saved;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode, notebook.id]);

  const captureSelection = (event: MouseEvent) => {
    if (mode !== "read" || event.button !== 0) return;
    const root = readerRef.current?.querySelector<HTMLElement>(".message-content");
    const selection = window.getSelection();
    if (!root || !selection || !selection.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const raw = selection.toString();
    const exactQuote = raw.trim();
    if (!exactQuote) return;
    const before = document.createRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const startOffset = before.toString().length + Math.max(0, raw.indexOf(exactQuote));
    const endOffset = startOffset + exactQuote.length;
    const fullText = root.textContent || "";
    const rect = range.getBoundingClientRect();
    setSelectionDraft({
      exactQuote,
      prefix: fullText.slice(Math.max(0, startOffset - 80), startOffset),
      suffix: fullText.slice(endOffset, endOffset + 80),
      startOffset,
      endOffset,
      ...selectionPopupPosition(rect),
    });
  };

  const askAnnotationGroup = async (items: NotebookAnnotation[], requestedLength: AnswerLength): Promise<void> => {
    const conversation = await api.createConversation(notebook.projectId, {
      origin: "annotation",
      sourceNotebookId: notebook.id,
    });
    const lengthInstruction = requestedLength === "short"
      ? "请简短回答"
      : requestedLength === "medium"
        ? "请适度展开回答"
        : "请详细深入回答";
    const annotationContext = items.map((annotation, index) => [
      `<!--MB_ANNOTATION_START:${annotation.id}-->`,
      `批注 ${index + 1}：${annotation.exactQuote}`,
      annotation.note ? `我的批注：${annotation.note}` : "",
      annotation.tags.length ? `标签：${annotation.tags.map((tag) => TAGS.find((item) => item.id === tag)?.label || tag).join("、")}` : "",
      `<!--MB_ANNOTATION_END:${annotation.id}-->`,
    ].filter(Boolean).join("\n")).join("\n\n");
    const prompt = [
      `我正在阅读记事本《${title}》，想针对下面 ${items.length} 条批注询问你。`,
      annotationContext,
      lengthInstruction,
      "请逐项回答，并将每项回答完整放在对应的 <!--MB_ANNOTATION_START:id--> 与 <!--MB_ANNOTATION_END:id--> 之间。标记必须原样保留，不要放入代码块。",
    ].filter(Boolean).join("\n\n");
    let streamError = "";
    let responseText = "";
    await streamChat(conversation.id, prompt, requestedLength, (event) => {
      if (event.type === "error") streamError = event.message;
      if (event.type === "delta") responseText += event.text;
      if (event.type === "assistant_done") responseText = event.message.content;
    });
    if (streamError) throw new Error(streamError);
    const updated = await Promise.all(items.map((annotation) => {
      const start = `<!--MB_ANNOTATION_START:${annotation.id}-->`;
      const end = `<!--MB_ANNOTATION_END:${annotation.id}-->`;
      const startIndex = responseText.indexOf(start);
      const endIndex = startIndex >= 0 ? responseText.indexOf(end, startIndex + start.length) : -1;
      const processedAnswer = startIndex >= 0 && endIndex >= 0
        ? responseText.slice(startIndex + start.length, endIndex).trim()
        : responseText.trim();
      return api.updateNotebookAnnotation(annotation.id, { status: "processed", processedAnswer });
    }));
    setAnnotations((current) => current.map((annotation) => updated.find((item) => item.id === annotation.id) || annotation));
  };

  const processNotebookAnnotations = async (items: NotebookAnnotation[], requestedLength: AnswerLength) => {
    if (!items.length) return;
    setAsking(true);
    try {
      const grouped = new Map<string, NotebookAnnotation[]>();
      for (const annotation of items) {
        const key = annotation.groupColor || "ungrouped";
        grouped.set(key, [...(grouped.get(key) || []), annotation]);
      }
      for (const group of grouped.values()) await askAnnotationGroup(group, requestedLength);
      await onConversationsChanged();
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : "询问 AI 失败");
    } finally {
      setAsking(false);
    }
  };

  const updateNotebookAnnotation = async (
    id: string,
    patch: Partial<Pick<NotebookAnnotation, "groupColor" | "included" | "status" | "processedAnswer">>,
  ) => {
    const updated = await api.updateNotebookAnnotation(id, patch);
    setAnnotations((current) => current.map((item) => item.id === id ? updated : item));
  };

  const pendingAnnotations = annotations.filter((annotation) => annotation.status !== "processed");
  const processedAnnotations = annotations.filter((annotation) => annotation.status === "processed");
  const jumpToNotebookAnnotation = (annotationId: string) => {
    setMode("read");
    window.setTimeout(() => {
      const root = readerRef.current?.querySelector<HTMLElement>(".message-content");
      if (!root) return;
      const highlights = flashAnnotation(annotationId, root);
      highlights[0]?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  };

  const saveAnnotation = async (tags: AnnotationTag[], note: string, immediate: boolean, selectedLength: AnswerLength) => {
    if (!selectionDraft) return;
    const annotation = await api.createNotebookAnnotation(notebook.id, { ...selectionDraft, tags, note });
    setAnnotations(await api.notebookAnnotations(notebook.id));
    setSelectionDraft(null);
    window.getSelection()?.removeAllRanges();
    if (immediate) await processNotebookAnnotations([annotation], selectedLength);
  };

  return (
    <section className="notebook-workspace">
      <header className="notebook-heading">
        <input value={title} onChange={(event) => setTitle(event.target.value)} aria-label="记事本标题" />
        <div className="mode-switch">
          <button className={mode === "edit" ? "active" : ""} onClick={() => { setMode("edit"); setSelectionDraft(null); }}>编辑</button>
          <button className={mode === "read" ? "active" : ""} onClick={() => setMode("read")}>阅读</button>
        </div>
      </header>
      <div className="notebook-body">
        <div className="notebook-page">
          {mode === "edit" ? (
            <textarea className="markdown-editor" value={content} onChange={(event) => setContent(event.target.value)} placeholder="# 开始记录…\n\n支持 Markdown 语法" autoFocus />
          ) : (
            <div
              className="notebook-reader"
              ref={readerRef}
              onMouseUp={captureSelection}
              onClick={handleHighlightNavigation}
              onScroll={(event) => localStorage.setItem(`mindbranch:notebook-scroll:${notebook.id}`, String(event.currentTarget.scrollTop))}
            >
              {content.trim() ? <MessageContent content={content} role="assistant" messageId={`notebook-${notebook.id}`} /> : <p className="notebook-empty">这个记事本还是空的。切换到编辑模式开始记录。</p>}
              <AnnotationHoverTooltip containerRef={readerRef} annotations={annotations} />
            </div>
          )}
        </div>
        <aside className="notebook-annotations">
          <div className="rail-title"><strong>批注</strong><span>{annotations.length}</span></div>
          {mode === "edit" && <p className="notebook-hint">编辑模式可自由选择和修改文本，不会弹出批注窗口。</p>}
          {mode === "read" && !annotations.length && <p className="notebook-hint">选择正文中的文字即可添加批注。</p>}
          <div className="notebook-annotation-list">
            {pendingAnnotations.map((annotation) => {
              const next = GROUPS[(GROUPS.indexOf(annotation.groupColor) + 1) % GROUPS.length];
              return <article id={`annotation-card-${annotation.id}`} className={`notebook-annotation-card group-${annotation.groupColor || "none"}`} key={annotation.id}>
                <div className="annotation-card-top">
                  <input type="checkbox" checked={annotation.included} onChange={(event) => void updateNotebookAnnotation(annotation.id, { included: event.target.checked })} aria-label="是否处理此批注" />
                  <button className={`group-cycle group-${annotation.groupColor || "none"}`} onClick={() => void updateNotebookAnnotation(annotation.id, { groupColor: next })}>
                    <span />{annotation.groupColor ? GROUP_LABELS[annotation.groupColor] : "未分组"}
                  </button>
                </div>
                <q>{annotation.exactQuote}</q>
                {!!annotation.tags.length && <div className="annotation-tags">{annotation.tags.map((tag) => <span key={tag}>{TAGS.find((item) => item.id === tag)?.label}</span>)}</div>}
                {annotation.note && <p>{annotation.note}</p>}
              </article>;
            })}
            {!!processedAnnotations.length && <details className="processed-annotations notebook-processed-annotations">
              <summary>已处理批注 <span>{processedAnnotations.length}</span></summary>
              <div>
                {processedAnnotations.map((annotation) => <details className="processed-annotation-card" id={`annotation-card-${annotation.id}`} key={annotation.id}>
                  <summary>{annotation.exactQuote}</summary>
                  <button className="processed-answer-body" onClick={() => jumpToNotebookAnnotation(annotation.id)}>
                    {annotation.note && <span className="processed-content-block processed-note-block"><b>手动批注</b><span>{annotation.note}</span></span>}
                    <span className="processed-content-block processed-quote-block"><b>选中文本</b><span>{annotation.exactQuote}</span></span>
                    <span className="processed-content-block processed-ai-block"><b>AI 回答</b>{annotation.processedAnswer ? <MessageContent content={annotation.processedAnswer} role="assistant" messageId={`processed-${annotation.id}`} /> : <span>回答已生成，请进入对应对话查看。</span>}</span>
                  </button>
                </details>)}
              </div>
            </details>}
          </div>
          <div className="notebook-process-controls">
            <select value={answerLength} onChange={(event) => setAnswerLength(event.target.value as AnswerLength)}>
              <option value="short">短回答</option><option value="medium">中回答</option><option value="long">长回答</option>
            </select>
            <button disabled={asking || !pendingAnnotations.some((annotation) => annotation.included)} onClick={() => void processNotebookAnnotations(pendingAnnotations.filter((annotation) => annotation.included), answerLength)}>
              {asking ? "AI 回答中…" : `处理已选批注 (${pendingAnnotations.filter((annotation) => annotation.included).length})`}
            </button>
          </div>
        </aside>
      </div>
      {selectionDraft && <SelectionPopup draft={selectionDraft} onSave={saveAnnotation} />}
    </section>
  );
}
