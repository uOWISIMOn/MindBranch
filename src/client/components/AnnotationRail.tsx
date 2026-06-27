import { useState } from "react";
import type { Annotation, AnswerLength, GroupColor, OutlineItem } from "../../shared/domain";
import { GROUP_LABELS, GROUPS, TAGS } from "../constants/annotations";
import { scrollToAnnotation } from "../utils/annotation-highlight";
import { MessageContent } from "./MessageContent";

export function AnnotationRail({ outline, annotations, unreadOutlineIds, onOutlineSeen, onUpdate, onProcess }: {
  outline: OutlineItem[];
  annotations: Annotation[];
  unreadOutlineIds: Set<string>;
  onOutlineSeen: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Pick<Annotation, "included">> & { groupColor?: GroupColor }) => Promise<void>;
  onProcess: (ids: string[], answerLength: AnswerLength) => Promise<void>;
}) {
  const [answerLength, setAnswerLength] = useState<AnswerLength>("short");
  const pending = annotations.filter((item) => item.status !== "completed");
  const processed = annotations.filter((item) => item.status === "completed");
  const eligible = pending.filter((item) => item.included && ["saved", "cancelled", "failed"].includes(item.status));
  const processGroups = async () => {
    const grouped = new Map<string, string[]>();
    for (const annotation of eligible) {
      const key = annotation.groupColor || "ungrouped";
      grouped.set(key, [...(grouped.get(key) || []), annotation.id]);
    }
    for (const ids of grouped.values()) await onProcess(ids, answerLength);
  };
  return <aside className="annotation-rail">
    <section className="outline-section">
      <div className="rail-title"><strong>目录</strong><span>{outline.length}</span></div>
      <nav>{outline.map((item) => <button key={item.id} className={`outline-level-${item.level} ${unreadOutlineIds.has(item.id) ? "unread" : ""}`} onClick={() => { onOutlineSeen(item.id); document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>{item.title}{unreadOutlineIds.has(item.id) && <i />}</button>)}</nav>
    </section>
    <section className="annotations-section">
      <div className="rail-title"><strong>批注</strong><span>{annotations.length}</span></div>
      {!annotations.length && <p className="rail-empty">选择回答文字即可记录想法。</p>}
      <div className="annotation-cards">{pending.map((annotation) => {
        const next = GROUPS[(GROUPS.indexOf(annotation.groupColor) + 1) % GROUPS.length];
        return <article id={`annotation-card-${annotation.id}`} key={annotation.id} className={`annotation-card group-${annotation.groupColor || "none"}`}>
          <div className="annotation-card-top"><input type="checkbox" checked={annotation.included} onChange={(event) => void onUpdate(annotation.id, { included: event.target.checked })} aria-label="是否处理此批注" /><button className={`group-cycle group-${annotation.groupColor || "none"}`} onClick={() => void onUpdate(annotation.id, { groupColor: next })} title="点击依次切换红、橙、黄、绿、蓝、未分组"><span />{annotation.groupColor ? GROUP_LABELS[annotation.groupColor] : "未分组"}</button><small>{annotation.status}</small></div>
          <button className="annotation-quote" onClick={() => scrollToAnnotation(annotation)}>“{annotation.exactQuote}”</button>
          {!!annotation.tags.length && <div className="annotation-tags">{annotation.tags.map((id) => <span key={id}>{TAGS.find((tag) => tag.id === id)?.label}</span>)}</div>}
          {annotation.note && <p>{annotation.note}</p>}
        </article>;
      })}</div>
      {!!processed.length && <details className="processed-annotations"><summary>已处理批注 <span>{processed.length}</span></summary><div>{processed.map((annotation) => <details className="processed-annotation-card" id={`annotation-card-${annotation.id}`} key={annotation.id}><summary>{annotation.exactQuote}</summary><button className="processed-answer-body" onClick={() => scrollToAnnotation(annotation)}>{annotation.note && <span className="processed-content-block processed-note-block"><b>手动批注</b><span>{annotation.note}</span></span>}<span className="processed-content-block processed-quote-block"><b>选中文本</b><span>{annotation.exactQuote}</span></span><span className="processed-content-block processed-ai-block"><b>AI 回答</b>{annotation.processedAnswer ? <MessageContent content={annotation.processedAnswer} role="assistant" messageId={`processed-${annotation.id}`} /> : <span>回答已生成，可进入对应分支查看完整内容。</span>}</span></button></details>)}</div></details>}
    </section>
    {!!eligible.length && <div className="process-controls"><select value={answerLength} onChange={(event) => setAnswerLength(event.target.value as AnswerLength)}><option value="short">短回答</option><option value="medium">中回答</option><option value="long">长回答</option></select><button className="process-selected" onClick={() => void processGroups()}>按颜色处理</button></div>}
  </aside>;
}
