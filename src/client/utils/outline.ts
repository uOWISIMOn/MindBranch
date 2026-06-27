import type { OutlineItem } from "../../shared/domain";

export function headingId(messageId: string, line: number): string {
  return `outline-${messageId}-${line}`;
}

export function buildOutline(content: string, messageId: string): OutlineItem[] {
  const result: OutlineItem[] = [];
  content.split("\n").forEach((line, index) => {
    const match = line.match(/^(#{1,3})\s+(.+?)\s*#*$/);
    if (!match) return;
    result.push({
      id: headingId(messageId, index + 1),
      title: match[2].replace(/[*_`]/g, "").trim(),
      level: match[1].length,
      line: index + 1,
    });
  });
  return result.length ? result : [{ id: `answer-${messageId}`, title: "回答正文", level: 1, line: 1 }];
}
