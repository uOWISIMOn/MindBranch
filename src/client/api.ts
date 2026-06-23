import type {
  Annotation,
  AnnotationStreamEvent,
  AnnotationTag,
  AnswerLength,
  ChatStreamEvent,
  Conversation,
  CompactOutlineItem,
  GroupColor,
  HealthStatus,
  Message,
  OutlineItem,
} from "../shared/domain";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(body.message || `Request failed: ${response.status}`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const api = {
  health: () => request<HealthStatus>("/api/health"),
  conversations: () => request<Conversation[]>("/api/conversations"),
  roots: () => request<Conversation[]>("/api/conversations/roots"),
  trash: () => request<Conversation[]>("/api/conversations/trash"),
  children: (conversationId: string) =>
    request<Conversation[]>(`/api/conversations/${conversationId}/children`),
  createConversation: () => request<Conversation>("/api/conversations", {
    method: "POST",
    body: "{}",
  }),
  trashConversation: (conversationId: string) =>
    request<void>(`/api/conversations/${conversationId}/trash`, { method: "POST", body: "{}" }),
  restoreConversation: (conversationId: string) =>
    request<void>(`/api/conversations/${conversationId}/restore`, { method: "POST", body: "{}" }),
  messages: (conversationId: string) =>
    request<Message[]>(`/api/conversations/${conversationId}/messages`),
  annotations: (conversationId: string) =>
    request<Annotation[]>(`/api/conversations/${conversationId}/annotations`),
  sourceAnnotations: (conversationId: string) =>
    request<Annotation[]>(`/api/conversations/${conversationId}/source-annotations`),
  compactOutline: (conversationId: string, messageId: string, items: OutlineItem[]) =>
    request<CompactOutlineItem[]>("/api/outlines/compact", {
      method: "POST",
      body: JSON.stringify({ conversationId, messageId, items }),
    }),
  createAnnotation: (input: {
    conversationId: string;
    messageId: string;
    exactQuote: string;
    prefix: string;
    suffix: string;
    startOffset: number;
    endOffset: number;
    tags: AnnotationTag[];
    note: string;
  }) => request<Annotation>("/api/annotations", { method: "POST", body: JSON.stringify(input) }),
  updateAnnotation: (
    annotationId: string,
    patch: Partial<Pick<Annotation, "tags" | "note" | "included">> & { groupColor?: GroupColor },
  ) => request<Annotation>(`/api/annotations/${annotationId}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  }),
  cancelJob: (jobId: string) => request(`/api/annotation-jobs/${jobId}/cancel`, {
    method: "POST",
    body: "{}",
  }),
};

async function consumeSse<T>(
  response: Response,
  onEvent: (event: T) => void,
): Promise<void> {
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(body.message || "无法开始流式请求");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const consumeBlock = (block: string) => {
    const data = block.split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice(6))
      .join("\n");
    if (data) onEvent(JSON.parse(data) as T);
  };
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      consumeBlock(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");
    }
    if (done) break;
  }
  if (buffer.trim()) consumeBlock(buffer);
}

export async function streamChat(
  conversationId: string,
  message: string,
  answerLength: "short" | "long",
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch("/api/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId, message, answerLength }),
    signal,
  });
  await consumeSse(response, onEvent);
}

export async function streamAnnotationJob(
  annotationIds: string[],
  answerLength: AnswerLength,
  onEvent: (event: AnnotationStreamEvent) => void,
): Promise<void> {
  const response = await fetch("/api/annotation-jobs/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ annotationIds, answerLength }),
  });
  await consumeSse(response, onEvent);
}
