import { access } from "node:fs/promises";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { z } from "zod";
import type {
  Annotation,
  AnnotationStreamEvent,
  AnnotationTag,
  AnswerLength,
  ChatStreamEvent,
  GroupColor,
  HealthStatus,
} from "../shared/domain";
import type { AppConfig } from "./config";
import { OpenAiService } from "./openai-service";
import { CsvStore } from "./store";

const tags = ["remember", "confused", "challenge", "related"] as const;
const colors = ["red", "orange", "yellow", "green", "blue"] as const;
const createConversationBody = z.object({ title: z.string().max(80).optional() });
const chatBody = z.object({
  conversationId: z.string().uuid(),
  message: z.string().trim().min(1).max(100_000),
  answerLength: z.enum(["short", "long"]).default("short"),
});
const annotationBody = z.object({
  conversationId: z.string().uuid(),
  messageId: z.string().uuid(),
  exactQuote: z.string().trim().min(1).max(20_000),
  prefix: z.string().max(500).default(""),
  suffix: z.string().max(500).default(""),
  startOffset: z.number().int().min(0),
  endOffset: z.number().int().positive(),
  tags: z.array(z.enum(tags)).max(4).default([]),
  note: z.string().max(20_000).default(""),
});
const annotationPatch = z.object({
  tags: z.array(z.enum(tags)).max(4).optional(),
  note: z.string().max(20_000).optional(),
  groupColor: z.enum(colors).nullable().optional(),
  included: z.boolean().optional(),
});
const processBody = z.object({
  annotationIds: z.array(z.string().uuid()).min(1).max(50),
  answerLength: z.enum(["short", "medium", "long"]).default("short"),
});
const compactOutlineBody = z.object({
  conversationId: z.string().uuid(),
  messageId: z.string().uuid(),
  items: z.array(z.object({
    id: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
    level: z.number().int().min(1).max(6),
    line: z.number().int().positive(),
  })).min(1).max(100),
});

const tagLabels: Record<AnnotationTag, string> = {
  remember: "记住：提炼核心结论，并给出一个主动回忆问题",
  confused: "不懂：解释概念、必要前提和具体例子",
  challenge: "质疑：检查论证、适用边界和可能反例",
  related: "关联：分析批注中提到的概念联系",
};

function waitForDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, delayMs);
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException("Job cancelled", "AbortError"));
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || /aborted|cancelled/i.test(error.message));
}

function buildAnnotationPrompt(annotations: Annotation[], answerLength: AnswerLength): string {
  const blocks = annotations.map((annotation, index) => {
    const intentions = annotation.tags.length
      ? annotation.tags.map((tag) => tagLabels[tag]).join("；")
      : "根据批注内容回应；如果没有批注文字，就解释和延伸所选原文";
    return [
      `### 批注 ${index + 1}`,
      `原文：${annotation.exactQuote}`,
      `处理意图：${intentions}`,
      annotation.note ? `我的想法：${annotation.note}` : "",
    ].filter(Boolean).join("\n");
  });
  return [
    "请针对以下阅读批注继续讨论。逐条回应，但把相关内容组织成一篇连贯回答。",
    "保留批注编号，使回答可以追溯到原文；如果批注包含错误假设，请明确指出。",
    answerLength === "short"
      ? "默认短回答：直接回答关键问题，通常控制在 300 至 500 个中文字符。"
      : answerLength === "medium"
        ? "中等回答：给出必要解释和例子，通常控制在 700 至 1200 个中文字符。"
        : "长回答：完整展开前提、推理、例子和边界，不为压缩篇幅省略关键内容。",
    ...blocks,
  ].join("\n\n");
}

function branchTitle(annotations: Annotation[]): string {
  const note = annotations.find((item) => item.note.trim())?.note.trim();
  const source = note || annotations[0].exactQuote;
  return source.replace(/\s+/g, " ").slice(0, 36) || "批注分支";
}

export async function buildApp(config: AppConfig) {
  const app = Fastify({ logger: true });
  const store = new CsvStore(config.dataDir);
  const ai = new OpenAiService(config);
  const activeJobs = new Map<string, AbortController>();
  await store.initialize();
  await store.recoverInterruptedJobs();

  app.get("/api/health", async (): Promise<HealthStatus> => ({
    ready: true,
    apiKeyConfigured: Boolean(config.openAiApiKey),
    mockMode: config.mockMode,
    chatModel: config.chatModel,
  }));

  app.get("/api/conversations", async () => store.listConversations());
  app.get("/api/conversations/roots", async () => store.listRootConversations());
  app.get("/api/conversations/trash", async () => store.listTrash());

  app.get("/api/conversations/:id/children", async (request) => {
    const { id } = request.params as { id: string };
    return store.listChildConversations(id);
  });

  app.post("/api/conversations", async (request, reply) => {
    const body = createConversationBody.parse(request.body || {});
    const conversation = await store.createConversation({ model: config.chatModel, title: body.title });
    return reply.code(201).send(conversation);
  });

  app.post("/api/conversations/:id/trash", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!(await store.getConversation(id))) return reply.code(404).send({ message: "Conversation not found" });
    await store.setConversationTrashed(id, true);
    return reply.code(204).send();
  });

  app.post("/api/conversations/:id/restore", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!(await store.getConversation(id))) return reply.code(404).send({ message: "Conversation not found" });
    await store.setConversationTrashed(id, false);
    return reply.code(204).send();
  });

  app.get("/api/conversations/:id/messages", async (request, reply) => {
    const { id } = request.params as { id: string };
    const conversation = await store.getConversation(id);
    if (!conversation) return reply.code(404).send({ message: "Conversation not found" });
    return store.listMessages(id);
  });

  app.get("/api/conversations/:id/annotations", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!(await store.getConversation(id))) return reply.code(404).send({ message: "Conversation not found" });
    return store.listAnnotations(id);
  });

  app.get("/api/conversations/:id/source-annotations", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!(await store.getConversation(id))) return reply.code(404).send({ message: "Conversation not found" });
    return store.listSourceAnnotations(id);
  });

  app.post("/api/outlines/compact", async (request, reply) => {
    const body = compactOutlineBody.parse(request.body);
    const message = await store.getMessage(body.messageId);
    if (!message || message.conversationId !== body.conversationId || message.role !== "assistant") {
      return reply.code(400).send({ message: "目录必须属于当前 AI 回答" });
    }
    const cached = await store.getCompactOutline(body.messageId);
    if (cached.length) return cached;
    try {
      const compact = await ai.compactOutline(body.items);
      const result = compact.length ? compact : body.items.slice(0, 5).map((item) => ({ id: item.id, title: item.title.slice(0, 14) }));
      await store.saveCompactOutline(body.conversationId, body.messageId, result);
      return result;
    } catch (error) {
      request.log.warn(error, "Compact outline generation failed; using deterministic fallback");
      const preferred = body.items.filter((item) => item.level <= 2);
      const fallback = (preferred.length ? preferred : body.items).slice(0, 5).map((item) => ({ id: item.id, title: item.title.slice(0, 14) }));
      await store.saveCompactOutline(body.conversationId, body.messageId, fallback);
      return fallback;
    }
  });

  app.post("/api/annotations", async (request, reply) => {
    const body = annotationBody.parse(request.body);
    const message = await store.getMessage(body.messageId);
    if (!message || message.conversationId !== body.conversationId || message.role !== "assistant") {
      return reply.code(400).send({ message: "批注必须锚定到当前会话中的 AI 回答" });
    }
    if (body.endOffset <= body.startOffset) {
      return reply.code(400).send({ message: "批注范围无效" });
    }
    const annotation = await store.createAnnotation(body);
    return reply.code(201).send(annotation);
  });

  app.patch("/api/annotations/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = annotationPatch.parse(request.body);
    try {
      return await store.updateAnnotation(id, body);
    } catch (error) {
      return reply.code(404).send({ message: error instanceof Error ? error.message : "Annotation not found" });
    }
  });

  app.post("/api/chat/stream", async (request, reply) => {
    const body = chatBody.parse(request.body);
    const conversation = await store.getConversation(body.conversationId);
    if (!conversation || conversation.trashedAt) {
      return reply.code(404).send({ message: "Conversation not found" });
    }
    if (!ai.isAvailable()) {
      return reply.code(503).send({ message: "请在 .env 中配置 OPENAI_API_KEY，或启用 OPENAI_MOCK=true" });
    }

    const priorMessages = await store.listMessages(conversation.id);
    const question = await store.appendMessage(conversation.id, "user", body.message);
    if (priorMessages.length === 0 && !conversation.parentConversationId) {
      await store.updateConversation(conversation.id, {
        title: body.message.replace(/\s+/g, " ").slice(0, 42),
      });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const controller = new AbortController();
    reply.raw.on("close", () => controller.abort());
    const send = (event: ChatStreamEvent) => {
      if (!reply.raw.destroyed) reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    try {
      const stream = ai.streamChat([...priorMessages, question], conversation.lastResponseId, controller.signal, body.answerLength);
      let result = await stream.next();
      while (!result.done) {
        send({ type: "delta", text: result.value });
        result = await stream.next();
      }
      const answer = await store.appendMessage(conversation.id, "assistant", result.value.text, result.value.responseId);
      await store.updateConversation(conversation.id, { lastResponseId: result.value.responseId });
      send({ type: "assistant_done", message: answer });
      send({ type: "done" });
    } catch (error) {
      if (!isAbort(error)) {
        request.log.error(error, "Chat stream failed");
        send({ type: "error", message: error instanceof Error ? error.message : "对话请求失败" });
      }
    } finally {
      reply.raw.end();
    }
  });

  app.post("/api/annotation-jobs/stream", async (request, reply) => {
    const body = processBody.parse(request.body);
    const annotations = await store.getAnnotations(body.annotationIds);
    if (annotations.length !== body.annotationIds.length) {
      return reply.code(400).send({ message: "部分批注不存在" });
    }
    const first = annotations[0];
    if (annotations.some((item) => item.conversationId !== first.conversationId || item.messageId !== first.messageId)) {
      return reply.code(400).send({ message: "同一处理组只能包含同一回答中的批注" });
    }
    if (!ai.isAvailable()) {
      return reply.code(503).send({ message: "请先配置 API Key 或启用模拟模式" });
    }

    const groupColor = annotations.every((item) => item.groupColor === first.groupColor)
      ? first.groupColor
      : null;
    const child = await store.createConversation({
      model: config.chatModel,
      title: branchTitle(annotations),
      parentConversationId: first.conversationId,
      parentMessageId: first.messageId,
    });
    let job = await store.createJob({
      parentConversationId: first.conversationId,
      parentMessageId: first.messageId,
      childConversationId: child.id,
      groupColor,
      answerLength: body.answerLength,
      annotationIds: annotations.map((item) => item.id),
    });
    await store.setAnnotationsStatus(body.annotationIds, "queued");

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const controller = new AbortController();
    activeJobs.set(job.id, controller);
    reply.raw.on("close", () => controller.abort());
    const send = (event: AnnotationStreamEvent) => {
      if (!reply.raw.destroyed) reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    send({ type: "job_queued", job, child });

    let partial = "";
    try {
      await waitForDelay(config.annotationDelayMs, controller.signal);
      job = await store.updateJob(job.id, { status: "running", startedAt: new Date().toISOString() });
      await store.setAnnotationsStatus(body.annotationIds, "running");
      send({ type: "job_started", job });

      const prompt = buildAnnotationPrompt(annotations, body.answerLength);
      const lengthLabel = body.answerLength === "short" ? "短回答" : body.answerLength === "medium" ? "中回答" : "长回答";
      const question = await store.appendMessage(child.id, "user", `回应以下 ${annotations.length} 条批注（${lengthLabel}）`);
      const stream = ai.streamChat([{ ...question, content: prompt }], null, controller.signal);
      let result = await stream.next();
      while (!result.done) {
        partial += result.value;
        send({ type: "delta", text: result.value, childConversationId: child.id });
        result = await stream.next();
      }
      const answer = await store.appendMessage(child.id, "assistant", result.value.text, result.value.responseId);
      await store.updateConversation(child.id, { lastResponseId: result.value.responseId });
      await store.setAnnotationsStatus(body.annotationIds, "completed");
      job = await store.updateJob(job.id, { status: "completed", completedAt: new Date().toISOString() });
      send({ type: "assistant_done", message: answer, childConversationId: child.id });
      send({ type: "done", job });
    } catch (error) {
      if (isAbort(error)) {
        if (partial) {
          await store.appendMessage(child.id, "assistant", `${partial}\n\n> 已停止生成`, null);
          await store.updateConversation(child.id, { title: `未完成 · ${child.title}`.slice(0, 80) });
        } else {
          await store.setConversationTrashed(child.id, true);
        }
        await store.setAnnotationsStatus(body.annotationIds, "cancelled");
        job = await store.updateJob(job.id, { status: "cancelled", completedAt: new Date().toISOString() });
        send({ type: "job_cancelled", job });
      } else {
        request.log.error(error, "Annotation job failed");
        await store.setAnnotationsStatus(body.annotationIds, "failed");
        job = await store.updateJob(job.id, {
          status: "failed",
          error: error instanceof Error ? error.message : "批注处理失败",
          completedAt: new Date().toISOString(),
        });
        send({ type: "job_failed", job, message: job.error || "批注处理失败" });
      }
    } finally {
      activeJobs.delete(job.id);
      reply.raw.end();
    }
  });

  app.post("/api/annotation-jobs/:id/cancel", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = await store.getJob(id);
    if (!job) return reply.code(404).send({ message: "Annotation job not found" });
    if (job.status === "completed" || job.status === "cancelled" || job.status === "failed") return job;
    activeJobs.get(id)?.abort();
    return reply.code(202).send({ ...job, status: "cancelled" });
  });

  const distPath = path.resolve("dist");
  try {
    await access(distPath);
    await app.register(fastifyStatic, { root: distPath });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) return reply.code(404).send({ message: "Not found" });
      return reply.sendFile("index.html");
    });
  } catch {
    // Vite serves the client during development.
  }

  return app;
}
