import { useState } from "react";
import type { AnnotationTag, AnswerLength } from "../../shared/domain";
import type { SelectionDraft } from "../utils/selection";

export function SelectionPopup({ draft, onSave }: {
  draft: SelectionDraft;
  onSave: (tags: AnnotationTag[], note: string, immediate: boolean, answerLength: AnswerLength) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (immediate: boolean, answerLength: AnswerLength = "short") => {
    setSaving(true);
    const tags: AnnotationTag[] = note.trim() ? [] : ["confused"];
    try { await onSave(tags, note, immediate, answerLength); } finally { setSaving(false); }
  };
  return (
    <div className="selection-popup" style={{ left: draft.x, top: draft.y }}>
      <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="写下此刻的想法（可选）" rows={3} />
      <div className="selection-actions">
        <button className="answer-length-action" disabled={saving} onClick={() => void save(true, "short")}>短回答</button>
        <button className="answer-length-action" disabled={saving} onClick={() => void save(true, "medium")}>中回答</button>
        <button className="answer-length-action" disabled={saving} onClick={() => void save(true, "long")}>长回答</button>
        <button className="later-action" disabled={saving} onClick={() => void save(false)}>稍后处理</button>
      </div>
    </div>
  );
}
