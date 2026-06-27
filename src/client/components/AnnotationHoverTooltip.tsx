import { useCallback, useEffect, useRef, useState } from "react";
import { formatAnnotationHoverAnswer } from "../utils/annotation-highlight";
import { MessageContent } from "./MessageContent";

interface HoverableAnnotation {
  id: string;
  processedAnswer: string;
}

interface TooltipState {
  answer: string;
  x: number;
  y: number;
}

export function AnnotationHoverTooltip({ containerRef, annotations }: {
  containerRef: React.RefObject<HTMLElement | null>;
  annotations: HoverableAnnotation[];
}) {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number>(0);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  const clearHideTimer = useCallback(() => {
    if (hideTimer.current) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = 0;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimer.current = window.setTimeout(() => setTooltip(null), 120);
  }, [clearHideTimer]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onEnter = (event: MouseEvent) => {
      const mark = (event.target as Element | null)?.closest<HTMLElement>("mark.annotation-highlight");
      if (!mark) return;
      const ids = (mark.dataset.annotationIds || "").split(" ").filter(Boolean);
      const answers = ids
        .map((id) => annotationsRef.current.find((a) => a.id === id))
        .filter((a): a is HoverableAnnotation => !!a && !!a.processedAnswer)
        .map((a) => formatAnnotationHoverAnswer(a.processedAnswer))
        .filter(Boolean);
      if (!answers.length) return;

      clearHideTimer();
      const rect = mark.getBoundingClientRect();
      const tooltipWidth = Math.min(360, window.innerWidth - 24);
      const x = Math.max(12, Math.min(rect.left, window.innerWidth - tooltipWidth - 12));
      const spaceAbove = rect.top;
      const spaceBelow = window.innerHeight - rect.bottom;
      const y = spaceAbove > spaceBelow
        ? rect.top  // will be positioned above via bottom anchor
        : rect.bottom + 8;
      setTooltip({ answer: answers.join("\n\n---\n\n"), x, y: spaceAbove > spaceBelow ? -1 : y });

      // Re-measure once rendered, using a flag: y === -1 means "position above mark"
      requestAnimationFrame(() => {
        const el = tooltipRef.current;
        if (!el) return;
        if (spaceAbove > spaceBelow) {
          const tooltipHeight = el.offsetHeight;
          const top = Math.max(8, rect.top - tooltipHeight - 8);
          setTooltip((prev) => prev ? { ...prev, y: top } : null);
        }
      });
    };

    const onLeave = (event: MouseEvent) => {
      const related = event.relatedTarget as Element | null;
      if (related?.closest?.(".annotation-hover-tooltip")) return;
      if (related?.closest?.("mark.annotation-highlight[data-annotation-ids]")) return;
      scheduleHide();
    };

    container.addEventListener("mouseover", onEnter);
    container.addEventListener("mouseout", onLeave);
    return () => {
      container.removeEventListener("mouseover", onEnter);
      container.removeEventListener("mouseout", onLeave);
      clearHideTimer();
    };
  }, [containerRef, clearHideTimer, scheduleHide]);

  useEffect(() => () => clearHideTimer(), [clearHideTimer]);

  if (!tooltip) return null;

  return (
    <div
      ref={tooltipRef}
      className="annotation-hover-tooltip"
      style={{ left: tooltip.x, top: tooltip.y >= 0 ? tooltip.y : undefined }}
      onMouseEnter={clearHideTimer}
      onMouseLeave={scheduleHide}
    >
      <MessageContent content={tooltip.answer} role="assistant" messageId="hover-tooltip" />
    </div>
  );
}
