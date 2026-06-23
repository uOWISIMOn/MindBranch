import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageContent, resolveAnnotationSpan } from "./App";

describe("MessageContent", () => {
  it("renders bare fraction LaTeX with KaTeX", () => {
    const html = renderToStaticMarkup(
      <MessageContent
        role="assistant"
        messageId="math-answer"
        content={String.raw`梯度为 \frac{\partial L}{\partial w}`}
      />,
    );

    expect(html).toContain("katex");
    expect(html).toContain("mfrac");
  });

  it("renders safe HTML embedded in Markdown", () => {
    const html = renderToStaticMarkup(
      <MessageContent role="assistant" messageId="html-answer" content="<strong>重点</strong>" />,
    );

    expect(html).toContain("<strong>重点</strong>");
  });

  it("uses surrounding context when the same keyword occurs more than once", () => {
    const text = "第一处使用 PlatformIO。后文再次推荐 PlatformIO 插件作为开发环境。";
    const expectedStart = text.lastIndexOf("PlatformIO");
    const span = resolveAnnotationSpan(text, {
      exactQuote: "PlatformIO",
      prefix: "第一处使用 PlatformIO。后文再次推荐 ",
      suffix: " 插件作为开发环境。",
      startOffset: 2,
      endOffset: 12,
    });

    expect(span).toEqual({ start: expectedStart, end: expectedStart + "PlatformIO".length });
  });
});
