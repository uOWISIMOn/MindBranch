import { useCallback, useEffect, useRef, useState } from "react";
import type { CompactOutlineItem } from "../../shared/domain";

type OutlineMap = Record<string, CompactOutlineItem[]>;
type UnreadMap = Record<string, string[]>;

function loadUnread(): UnreadMap {
  try {
    return JSON.parse(localStorage.getItem("mindbranch:unread") || "{}");
  } catch {
    return {};
  }
}

function isTransientOutline(id: string): boolean {
  return id.includes("outline-stream-")
    || id.includes("answer-stream-")
    || id.includes("outline-job-")
    || id.includes("answer-job-");
}

function lineNumber(id: string): string | null {
  return id.match(/-(\d+)$/)?.[1] || null;
}

export function useOutline() {
  const [outlines, setOutlines] = useState<OutlineMap>({});
  const outlinesRef = useRef<OutlineMap>({});
  const [unread, setUnread] = useState<UnreadMap>(loadUnread);

  useEffect(() => {
    localStorage.setItem("mindbranch:unread", JSON.stringify(unread));
  }, [unread]);

  const updateOutline = useCallback((conversationId: string, outline: CompactOutlineItem[], markUnread: boolean) => {
    const previousOutline = outlinesRef.current[conversationId] || [];
    const previousIds = new Set(previousOutline.map((item) => item.id));
    outlinesRef.current = { ...outlinesRef.current, [conversationId]: outline };
    setOutlines(outlinesRef.current);
    setUnread((unreadState) => {
      const currentUnread = unreadState[conversationId] || [];
      const newIds = markUnread ? outline.filter((item) => {
        if (previousIds.has(item.id)) return false;
        const equivalentLiveItem = previousOutline.find((previous) => isTransientOutline(previous.id)
          && (previous.title === item.title || (lineNumber(previous.id) && lineNumber(previous.id) === lineNumber(item.id))));
        return !equivalentLiveItem || currentUnread.includes(equivalentLiveItem.id);
      }).map((item) => item.id) : [];
      const outlineIds = new Set(outline.map((item) => item.id));
      const existing = currentUnread.filter((id) => !isTransientOutline(id) || outlineIds.has(id));
      const next = Array.from(new Set([...existing, ...newIds]));
      if (!next.length && !unreadState[conversationId]?.length) return unreadState;
      const result = { ...unreadState };
      if (next.length) result[conversationId] = next;
      else delete result[conversationId];
      return result;
    });
  }, []);

  const markOutlineSeen = useCallback((conversationId: string, id: string) => {
    setUnread((current) => {
      const currentIds = current[conversationId] || [];
      const next = currentIds.filter((item) => item !== id && item !== "__conversation__");
      if (next.length === currentIds.length) return current;
      const result = { ...current };
      if (next.length) result[conversationId] = next;
      else delete result[conversationId];
      return result;
    });
  }, []);

  const markConversationUnread = useCallback((conversationId: string) => {
    setUnread((current) => ({
      ...current,
      [conversationId]: Array.from(new Set([...(current[conversationId] || []), "__conversation__"])),
    }));
  }, []);

  return { outlines, unread, updateOutline, markOutlineSeen, markConversationUnread };
}
