import type { Annotation } from "../../shared/domain";

export interface SelectionDraft {
  exactQuote: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  x: number;
  y: number;
}

export function selectionPopupPosition(rect: DOMRect): { x: number; y: number } {
  const popupWidth = Math.min(290, window.innerWidth - 24);
  const estimatedHeight = 150;
  const x = Math.max(12, Math.min(rect.left, window.innerWidth - popupWidth - 12));
  const spaceBelow = window.innerHeight - rect.bottom;
  const y = spaceBelow >= estimatedHeight + 16
    ? rect.bottom + 10
    : Math.max(12, rect.top - estimatedHeight - 10);
  return { x, y };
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

export function resolveAnnotationSpan(
  text: string,
  annotation: Pick<Annotation, "exactQuote" | "prefix" | "suffix" | "startOffset" | "endOffset">,
): { start: number; end: number } | null {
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
