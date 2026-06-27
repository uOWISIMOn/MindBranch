import { memo } from "react";
import Markdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { Message } from "../../shared/domain";
import { normalizeMath } from "../utils/math";
import { headingId } from "../utils/outline";

export const MessageContent = memo(function MessageContent({
  content,
  role,
  messageId,
  streaming = false,
}: Pick<Message, "content" | "role"> & { messageId: string; streaming?: boolean }) {
  if (role === "user") return <div className="message-content plain-content">{content}</div>;
  const Heading = (level: 1 | 2 | 3) => ({ node, children, ...props }: any) => {
    const line = node?.position?.start?.line || 1;
    const id = headingId(messageId, line);
    if (level === 1) return <h1 {...props} id={id}>{children}</h1>;
    if (level === 2) return <h2 {...props} id={id}>{children}</h2>;
    return <h3 {...props} id={id}>{children}</h3>;
  };
  return (
    <div className="message-content markdown-content">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeRaw, rehypeSanitize, rehypeKatex]}
        components={{
          h1: Heading(1), h2: Heading(2), h3: Heading(3),
          a: ({ children, ...props }) => <a {...props} target="_blank" rel="noreferrer">{children}</a>,
        }}
      >
        {normalizeMath(content)}
      </Markdown>
      {streaming && <span className="cursor" />}
    </div>
  );
});
