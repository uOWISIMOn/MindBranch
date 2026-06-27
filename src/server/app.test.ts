import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppConfig } from "./config";
import { buildApp } from "./app";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function testConfig(mockMode = true): Promise<AppConfig> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "mindbranch-api-"));
  tempDirs.push(dataDir);
  return {
    port: 0,
    host: "127.0.0.1",
    dataDir,
    chatModel: "mock-chat",
    outlineModel: "mock-outline",
    mockMode,
  };
}

describe("MVP API", () => {
  it("rejects malformed route ids with a structured 400 response", async () => {
    const app = await buildApp(await testConfig());
    const response = await app.inject({ method: "GET", url: "/api/conversations/not-a-uuid/messages" });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe("Invalid request");
    const queryResponse = await app.inject({ method: "GET", url: "/api/conversations?projectId=not-a-uuid" });
    expect(queryResponse.statusCode).toBe(400);
    await app.close();
  });

  it("creates an isolated project with a markdown notebook and reading annotation", async () => {
    const app = await buildApp(await testConfig());
    const createdProject = await app.inject({
      method: "POST", url: "/api/projects", payload: { name: "研究项目" },
    });
    expect(createdProject.statusCode).toBe(201);
    const project = createdProject.json();

    const conversations = await app.inject({
      method: "GET", url: `/api/conversations?projectId=${project.id}`,
    });
    expect(conversations.json()).toHaveLength(1);

    const createdNotebook = await app.inject({
      method: "POST", url: "/api/notebooks", payload: { projectId: project.id, title: "阅读笔记" },
    });
    expect(createdNotebook.statusCode).toBe(201);
    const notebook = createdNotebook.json();
    const notebookBranch = await app.inject({
      method: "POST", url: "/api/conversations",
      payload: { projectId: project.id, origin: "annotation", sourceNotebookId: notebook.id },
    });
    expect(notebookBranch.json()).toMatchObject({ origin: "annotation", sourceNotebookId: notebook.id });

    const updatedNotebook = await app.inject({
      method: "PATCH", url: `/api/notebooks/${notebook.id}`,
      payload: { content: "# 标题\n\n这是一段 Markdown 文本。" },
    });
    expect(updatedNotebook.json().content).toContain("Markdown");

    const annotation = await app.inject({
      method: "POST", url: `/api/notebooks/${notebook.id}/annotations`,
      payload: {
        exactQuote: "Markdown", prefix: "这是一段 ", suffix: " 文本。",
        startOffset: 8, endOffset: 16, tags: ["remember"], note: "重点",
      },
    });
    expect(annotation.statusCode).toBe(201);
    expect(annotation.json()).toMatchObject({ included: true, groupColor: null });
    const grouped = await app.inject({
      method: "PATCH", url: `/api/notebook-annotations/${annotation.json().id}`,
      payload: { included: false, groupColor: "blue" },
    });
    expect(grouped.json()).toMatchObject({ included: false, groupColor: "blue" });
    const annotations = await app.inject({ method: "GET", url: `/api/notebooks/${notebook.id}/annotations` });
    expect(annotations.json()).toHaveLength(1);
    const settings = await app.inject({
      method: "PATCH", url: "/api/home-settings", payload: { title: "我的知识库", description: "自定义首页" },
    });
    expect(settings.json()).toEqual({ title: "我的知识库", description: "自定义首页" });
    expect((await app.inject({ method: "DELETE", url: `/api/projects/${project.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/projects" })).json()).toHaveLength(0);

    await app.close();
  });

  it("streams a conversation, annotates an answer, and creates a child branch", async () => {
    const app = await buildApp(await testConfig());
    const created = await app.inject({ method: "POST", url: "/api/conversations", payload: {} });
    expect(created.statusCode).toBe(201);
    const conversation = created.json();
    expect(conversation.origin).toBe("root");

    const chat = await app.inject({
      method: "POST",
      url: "/api/chat/stream",
      payload: { conversationId: conversation.id, message: "解释牛顿第二定律", answerLength: "medium" },
    });
    expect(chat.statusCode).toBe(200);
    expect(chat.body).toContain("event: assistant_done");
    const messagesResponse = await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/messages`,
    });
    const messages = messagesResponse.json();
    const answer = messages.find((message: { role: string }) => message.role === "assistant");

    const compactOutline = await app.inject({
      method: "POST",
      url: "/api/outlines/compact",
      payload: {
        conversationId: conversation.id,
        messageId: answer.id,
        items: [
          { id: `outline-${answer.id}-1`, title: "模拟回答", level: 1, line: 1 },
          { id: `outline-${answer.id}-3`, title: "核心说明", level: 2, line: 3 },
        ],
      },
    });
    expect(compactOutline.statusCode).toBe(200);
    expect(compactOutline.json()).toHaveLength(2);

    const createdAnnotation = await app.inject({
      method: "POST",
      url: "/api/annotations",
      payload: {
        conversationId: conversation.id,
        messageId: answer.id,
        exactQuote: "核心说明",
        prefix: "",
        suffix: "",
        startOffset: 0,
        endOffset: 4,
        tags: ["confused"],
        note: "请举例",
      },
    });
    expect(createdAnnotation.statusCode).toBe(201);

    const branch = await app.inject({
      method: "POST",
      url: "/api/annotation-jobs/stream",
      payload: { annotationIds: [createdAnnotation.json().id], answerLength: "medium" },
    });
    expect(branch.statusCode).toBe(200);
    expect(branch.body).toContain("event: job_queued");
    expect(branch.body).toContain("event: assistant_done");
    const processedAnnotations = await app.inject({
      method: "GET", url: `/api/conversations/${conversation.id}/annotations`,
    });
    expect(processedAnnotations.json()[0]).toMatchObject({ status: "completed" });
    expect(processedAnnotations.json()[0].processedAnswer.length).toBeGreaterThan(0);

    const children = await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/children`,
    });
    expect(children.json()).toHaveLength(1);
    expect(children.json()[0].origin).toBe("annotation");
    const sourceAnnotations = await app.inject({
      method: "GET",
      url: `/api/conversations/${children.json()[0].id}/source-annotations`,
    });
    expect(sourceAnnotations.json().map((item: { id: string }) => item.id)).toEqual([createdAnnotation.json().id]);
    expect(branch.body).toContain('"answerLength":"medium"');
    await app.close();
  });

  it("moves completed conversations to trash and restores them", async () => {
    const app = await buildApp(await testConfig());
    const created = await app.inject({ method: "POST", url: "/api/conversations", payload: {} });
    const id = created.json().id;
    expect((await app.inject({ method: "POST", url: `/api/conversations/${id}/trash` })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/conversations/trash" })).json()).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: `/api/conversations/${id}/restore` })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/conversations/trash" })).json()).toHaveLength(0);
    await app.close();
  });

  it("cancels an annotation job after the API request starts", async () => {
    const config = await testConfig();
    const app = await buildApp(config);
    const conversation = (await app.inject({ method: "POST", url: "/api/conversations", payload: {} })).json();
    await app.inject({
      method: "POST",
      url: "/api/chat/stream",
      payload: { conversationId: conversation.id, message: "测试撤回" },
    });
    const messages = (await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/messages`,
    })).json();
    const answer = messages.find((message: { role: string }) => message.role === "assistant");
    const annotation = (await app.inject({
      method: "POST",
      url: "/api/annotations",
      payload: {
        conversationId: conversation.id,
        messageId: answer.id,
        exactQuote: "模拟回答",
        prefix: "",
        suffix: "",
        startOffset: 0,
        endOffset: 4,
        tags: ["remember"],
        note: "",
      },
    })).json();

    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/annotation-jobs/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ annotationIds: [annotation.id] }),
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let content = "";
    while (!content.includes("\n\n")) {
      const chunk = await reader.read();
      content += decoder.decode(chunk.value, { stream: !chunk.done });
    }
    const firstBlock = content.slice(0, content.indexOf("\n\n"));
    const queued = JSON.parse(firstBlock.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
    const cancelled = await fetch(`http://127.0.0.1:${address.port}/api/annotation-jobs/${queued.job.id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(cancelled.status).toBe(202);

    while (true) {
      const chunk = await reader.read();
      content += decoder.decode(chunk.value, { stream: !chunk.done });
      if (chunk.done) break;
    }
    expect(content).toContain("event: job_cancelled");
    await app.close();
  });

  it("rejects chat when neither an API key nor mock mode is configured", async () => {
    const app = await buildApp(await testConfig(false));
    const created = await app.inject({ method: "POST", url: "/api/conversations", payload: {} });
    const response = await app.inject({
      method: "POST",
      url: "/api/chat/stream",
      payload: { conversationId: created.json().id, message: "test" },
    });
    expect(response.statusCode).toBe(503);
    await app.close();
  });
});
