import type { MouseEvent } from "react";
import type { Annotation, NotebookAnnotation } from "../../shared/domain";
import { resolveAnnotationSpan } from "./selection";

type HighlightAnnotation = Annotation | NotebookAnnotation;
interface TextSegment { node: Text; start: number; end: number }
const flashTimers = new WeakMap<HTMLElement, number>();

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

export function formatAnnotationHoverAnswer(answer: string): string {
  return answer.replace(/^\s*#{1,6}\s*[^\r\n]*(?:\r?\n)+/, "").trimStart();
}

export function renderAnnotationHighlights(root: HTMLElement, annotations: HighlightAnnotation[]): void {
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
      0, segment.node.data.length,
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
        const processed = matching.every((span) => ["completed", "processed"].includes(span.annotation.status || ""));
        mark.className = `annotation-highlight${matching.length > 1 ? " annotation-highlight-overlap" : ""}${processed ? " annotation-highlight-processed" : ""}`;
        mark.dataset.annotationIds = matching.map((span) => span.annotation.id).join(" ");
        mark.textContent = content;
        fragment.append(mark);
      }
    }
    segment.node.replaceWith(fragment);
  }
}

export function flashAnnotation(annotationId: string, root: ParentNode = document): HTMLElement[] {
  const highlights = Array.from(root.querySelectorAll<HTMLElement>("mark.annotation-highlight"))
    .filter((mark) => (mark.dataset.annotationIds || "").split(" ").includes(annotationId));
  highlights.forEach((mark) => {
    mark.classList.remove("annotation-highlight-jump");
    void mark.offsetWidth;
    mark.classList.add("annotation-highlight-jump");
    const existing = flashTimers.get(mark);
    if (existing) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      mark.classList.remove("annotation-highlight-jump");
      flashTimers.delete(mark);
    }, 1000);
    flashTimers.set(mark, timer);
  });
  return highlights;
}

export function scrollToAnnotation(annotation: Annotation, attempt = 0): void {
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
  window.requestAnimationFrame(() => {
    const targetRect = target!.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const top = scroller.scrollTop + targetRect.top - scrollerRect.top - scroller.clientHeight * .32;
    scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  });
}

export function focusAnnotationCard(annotationId: string): void {
  const card = document.getElementById(`annotation-card-${annotationId}`);
  if (!card) return;
  const section = card.closest<HTMLDetailsElement>("details.processed-annotations");
  if (section) section.open = true;
  const item = card.matches("details") ? card as HTMLDetailsElement : card.closest<HTMLDetailsElement>("details.processed-annotation-card");
  if (item) item.open = true;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.remove("annotation-card-focus");
  void card.offsetWidth;
  card.classList.add("annotation-card-focus");
  window.setTimeout(() => card.classList.remove("annotation-card-focus"), 2200);
}

export function handleHighlightNavigation(event: MouseEvent): void {
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) return;
  const target = (event.target as Element | null)?.closest<HTMLElement>("mark.annotation-highlight");
  const annotationId = target?.dataset.annotationIds?.split(" ").find(Boolean);
  if (annotationId) focusAnnotationCard(annotationId);
}
