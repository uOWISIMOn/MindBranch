import { randomUUID } from "node:crypto";
import OpenAI from "openai";
import type { ResponseInput } from "openai/resources/responses/responses";
import { z } from "zod";
import type { AnswerLength, CompactOutlineItem, Message, OutlineItem } from "../shared/domain";
import type { AppConfig } from "./config";

export interface ChatCompletionResult {
  text: string;
  responseId: string | null;
}

const compactOutlineSchema = z.object({
  items: z.array(z.object({ source_id: z.string(), title: z.string().min(1).max(24) })).min(1).max(6),
});

const compactOutlineFormat = {
  type: "json_schema",
  name: "compact_outline",
  strict: true,
  schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        minItems: 1,
        maxItems: 6,
        items: {
          type: "object",
          properties: {
            source_id: { type: "string" },
            title: { type: "string" },
          },
          required: ["source_id", "title"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
} as const;

export class OpenAiService {
  private readonly client: OpenAI | null;

  constructor(private readonly config: AppConfig) {
    this.client = config.openAiApiKey ? new OpenAI({ apiKey: config.openAiApiKey }) : null;
  }

  isAvailable(): boolean {
    return this.config.mockMode || this.client !== null;
  }

  async *streamChat(
    messages: Message[],
    previousResponseId: string | null,
    signal?: AbortSignal,
    answerLength: AnswerLength = "long",
  ): AsyncGenerator<string, ChatCompletionResult> {
    const latestUser = [...messages].reverse().find((message) => message.role === "user");
    if (!latestUser) throw new Error("No user message found");

    if (this.config.mockMode) {
      const mockText = [
        "# 模拟回答",
        "## 核心说明",
        `你提出的问题是：“${latestUser.content.slice(0, 120)}”`,
        "## 延伸方向",
        "这段回答用于验证目录、选区批注、颜色分组与子会话流程。配置 API Key 后会改用真实模型。",
      ].join("\n\n");
      for (const chunk of mockText.match(/.{1,10}/gs) || []) {
        if (signal?.aborted) throw new DOMException("Generation cancelled", "AbortError");
        await new Promise((resolve) => setTimeout(resolve, 18));
        yield chunk;
      }
      return { text: mockText, responseId: `mock-${randomUUID()}` };
    }

    if (!this.client) throw new Error("OPENAI_API_KEY 尚未配置");

    const input: string | ResponseInput = previousResponseId
      ? latestUser.content
      : messages.map((message) => ({ role: message.role, content: message.content }));

    const stream = await this.client.responses.create({
      model: this.config.chatModel,
      instructions: [
        "你是一名严谨的学习与知识整理助手。",
        "优先回答用户当前问题，解释关键概念、前提、边界和不确定性。",
        "使用清晰自然的中文，除非用户要求其他语言。",
        "回答应便于长文阅读：用一个一级标题概括主题，用若干二级标题划分子题目。",
        "标题必须准确描述对应段落；不要为了形式制造空洞章节。",
        "数学公式使用标准 LaTeX，并用 $...$ 表示行内公式、$$...$$ 表示块级公式。",
        "不要声称已经执行未实际执行的操作。",
        answerLength === "short"
          ? "用户选择了短回答：直接给出结论和最必要的依据，通常控制在 150 至 300 个中文字符；除非问题本身要求，否则不要展开背景、延伸阅读或多余示例。"
          : answerLength === "medium"
            ? "用户选择了中回答：解释核心概念和必要依据，并补充一个有帮助的例子或边界，保持适中篇幅。"
            : "用户选择了长回答：完整说明关键前提、推理、例子和适用边界；内容应有实质信息，不要为篇幅重复。",
      ].join("\n"),
      input,
      previous_response_id: previousResponseId || undefined,
      reasoning: { effort: "medium" },
      stream: true,
      store: true,
    }, { signal });

    let text = "";
    let responseId: string | null = null;
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        text += event.delta;
        yield event.delta;
      } else if (event.type === "response.completed") {
        responseId = event.response.id;
      }
    }
    return { text, responseId };
  }

  async compactOutline(items: OutlineItem[]): Promise<CompactOutlineItem[]> {
    if (!items.length) return [];
    if (this.config.mockMode) {
      return items.filter((item) => item.level <= 2).slice(0, 5).map((item) => ({
        id: item.id,
        title: item.title.slice(0, 14),
      }));
    }
    if (!this.client) throw new Error("OPENAI_API_KEY 尚未配置");
    const response = await this.client.responses.create({
      model: this.config.outlineModel,
      reasoning: { effort: "low" },
      instructions: [
        "把长回答目录压缩为适合分支导航的短目录。",
        "只选择最重要的 2 到 6 项，标题不超过 12 个中文字符。",
        "source_id 必须原样使用输入条目的 id，不得虚构。",
        "不要修改原回答，也不要输出目录之外的内容。",
      ].join("\n"),
      input: JSON.stringify(items.map((item) => ({ id: item.id, title: item.title, level: item.level }))),
      text: { format: compactOutlineFormat },
    });
    const parsed = compactOutlineSchema.parse(JSON.parse(response.output_text));
    const validIds = new Set(items.map((item) => item.id));
    const seen = new Set<string>();
    return parsed.items
      .filter((item) => validIds.has(item.source_id) && !seen.has(item.source_id) && seen.add(item.source_id))
      .map((item) => ({ id: item.source_id, title: item.title }));
  }
}
