import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { CompactOutlineItem, Conversation } from "../../shared/domain";

export function BranchTree({
  conversations,
  outlines,
  unread,
  activeId,
  mode,
  onSelect,
  onSelectOutline,
  onTrashConversation,
}: {
  conversations: Conversation[];
  outlines: Record<string, CompactOutlineItem[]>;
  unread: Record<string, string[]>;
  activeId: string | null;
  mode: "roots" | "branches";
  onSelect: (id: string) => void;
  onSelectOutline: (conversationId: string, outlineId: string) => void;
  onTrashConversation: (id: string) => Promise<void>;
}) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const children = useMemo(() => {
    const map = new Map<string | null, Conversation[]>();
    for (const item of conversations) map.set(item.parentConversationId, [...(map.get(item.parentConversationId) || []), item]);
    return map;
  }, [conversations]);

  useEffect(() => {
    if (!openMenuId) return;
    const close = () => setOpenMenuId(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openMenuId]);

  const trashConversation = async (id: string) => {
    await onTrashConversation(id);
    setOpenMenuId(null);
  };

  const renderItem = (item: Conversation, depth: number, recurse: boolean): ReactNode => (
    <div key={item.id}>
      <div className={`branch-item ${activeId === item.id ? "active" : ""} ${unread[item.id]?.length ? "unread" : ""}`}>
        <button className="branch-item-main" style={{ paddingLeft: 12 + depth * 14 }} onClick={() => onSelect(item.id)}>
          <span className="branch-mark">{depth ? "-" : "*"}</span><span>{item.title}</span>{unread[item.id]?.length ? <i /> : null}
        </button>
        <button
          className="branch-menu-trigger"
          onClick={(event) => {
            event.stopPropagation();
            setOpenMenuId((current) => current === item.id ? null : item.id);
          }}
          aria-label="Conversation menu"
          aria-expanded={openMenuId === item.id}
        >
          ...
        </button>
        {openMenuId === item.id && (
          <div className="branch-menu" onPointerDown={(event) => event.stopPropagation()}>
            <button onClick={() => void trashConversation(item.id)}>Move to trash</button>
          </div>
        )}
      </div>
      {!!outlines[item.id]?.length && <div className="branch-outline">
        {outlines[item.id].map((outline) => <button className={unread[item.id]?.includes(outline.id) ? "unread" : ""} key={outline.id} style={{ paddingLeft: 26 + depth * 14 }} onClick={() => onSelectOutline(item.id, outline.id)}>
          {outline.title}{unread[item.id]?.includes(outline.id) ? <i /> : null}
        </button>)}
      </div>}
      {recurse && (children.get(item.id) || []).map((child) => renderItem(child, depth + 1, true))}
    </div>
  );
  const roots = (children.get(null) || []).filter((item) => item.origin === "root");
  const standalone = (children.get(null) || []).filter((item) => item.origin === "annotation");
  if (mode === "roots") return <div className="branch-tree">{roots.map((item) => renderItem(item, 0, false))}</div>;
  return <div className="branch-tree branch-groups">
    {roots.map((root) => {
      const branches = children.get(root.id) || [];
      return branches.length ? <section className="branch-group" key={root.id}><div className="branch-group-label">{root.title}</div>{branches.map((item) => renderItem(item, 0, true))}</section> : null;
    })}
    {!!standalone.length && <section className="branch-group"><div className="branch-group-label">Notebook annotations</div>{standalone.map((item) => renderItem(item, 0, true))}</section>}
    {!conversations.some((item) => item.origin === "annotation") && <p className="navigation-empty">No annotation branches</p>}
  </div>;
}
