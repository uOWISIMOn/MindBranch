export type MessageRole = "user" | "assistant";
export type AnnotationTag = "remember" | "confused" | "challenge" | "related";
export type GroupColor = "red" | "orange" | "yellow" | "green" | "blue" | null;
export type AnnotationStatus = "saved" | "queued" | "running" | "completed" | "cancelled" | "failed";
export type JobStatus = "queued" | "running" | "completed" | "cancelled" | "failed";
export type AnswerLength = "short" | "medium" | "long";

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface HomeSettings {
  title: string;
  description: string;
}

export interface Notebook {
  id: string;
  projectId: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotebookAnnotation {
  id: string;
  notebookId: string;
  exactQuote: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  tags: AnnotationTag[];
  note: string;
  groupColor: GroupColor;
  included: boolean;
  status: "pending" | "processed";
  processedAnswer: string;
  createdAt: string;
  updatedAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  lastResponseId: string | null;
  parentConversationId: string | null;
  parentMessageId: string | null;
  trashedAt: string | null;
  origin: "root" | "annotation";
  sourceNotebookId: string | null;
}

export interface Message {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  sequence: number;
  responseId: string | null;
  createdAt: string;
}

export interface Annotation {
  id: string;
  conversationId: string;
  messageId: string;
  exactQuote: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  tags: AnnotationTag[];
  note: string;
  groupColor: GroupColor;
  included: boolean;
  status: AnnotationStatus;
  processedAnswer: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnnotationJob {
  id: string;
  parentConversationId: string;
  parentMessageId: string;
  childConversationId: string;
  groupColor: GroupColor;
  answerLength: AnswerLength;
  status: JobStatus;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface OutlineItem {
  id: string;
  title: string;
  level: number;
  line: number;
}

export interface CompactOutlineItem {
  id: string;
  title: string;
}

export interface HealthStatus {
  ready: boolean;
  apiKeyConfigured: boolean;
  mockMode: boolean;
  chatModel: string;
}

export type ChatStreamEvent =
  | { type: "delta"; text: string }
  | { type: "assistant_done"; message: Message }
  | { type: "error"; message: string }
  | { type: "done" };

export type AnnotationStreamEvent =
  | { type: "job_queued"; job: AnnotationJob; child: Conversation }
  | { type: "job_started"; job: AnnotationJob }
  | { type: "delta"; text: string; childConversationId: string }
  | { type: "assistant_done"; message: Message; childConversationId: string }
  | { type: "job_cancelled"; job: AnnotationJob }
  | { type: "job_failed"; job: AnnotationJob; message: string }
  | { type: "done"; job: AnnotationJob };
