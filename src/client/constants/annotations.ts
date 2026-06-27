import type { AnnotationTag, GroupColor } from "../../shared/domain";

export const TAGS: Array<{ id: AnnotationTag; label: string; symbol: string }> = [
  { id: "remember", label: "记住", symbol: "★" },
  { id: "confused", label: "不懂", symbol: "?" },
  { id: "challenge", label: "质疑", symbol: "!" },
  { id: "related", label: "关联", symbol: "↗" },
];

export const GROUPS: GroupColor[] = [null, "red", "orange", "yellow", "green", "blue"];
export const GROUP_LABELS: Record<Exclude<GroupColor, null>, string> = {
  red: "红组", orange: "橙组", yellow: "黄组", green: "绿组", blue: "蓝组",
};
