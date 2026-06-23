import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  Annotation,
  AnnotationJob,
  AnnotationStatus,
  AnnotationTag,
  AnswerLength,
  CompactOutlineItem,
  Conversation,
  GroupColor,
  JobStatus,
  Message,
  MessageRole,
} from "../shared/domain";
import { CsvTable, type CsvRecord } from "./csv-table";

interface ConversationRow extends CsvRecord {
  id: string;
  title: string;
  model: string;
  created_at: string;
  updated_at: string;
  last_response_id: string;
  parent_conversation_id: string;
  parent_message_id: string;
  trashed_at: string;
}

interface MessageRow extends CsvRecord {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  sequence: string;
  response_id: string;
  created_at: string;
}

interface AnnotationRow extends CsvRecord {
  id: string;
  conversation_id: string;
  message_id: string;
  exact_quote: string;
  prefix: string;
  suffix: string;
  start_offset: string;
  end_offset: string;
  tag_remember: string;
  tag_confused: string;
  tag_challenge: string;
  tag_related: string;
  note: string;
  group_color: string;
  included: string;
  status: string;
  created_at: string;
  updated_at: string;
}

interface JobRow extends CsvRecord {
  id: string;
  parent_conversation_id: string;
  parent_message_id: string;
  child_conversation_id: string;
  group_color: string;
  answer_length: string;
  status: string;
  error: string;
  created_at: string;
  started_at: string;
  completed_at: string;
}

interface JobAnnotationRow extends CsvRecord {
  id: string;
  job_id: string;
  annotation_id: string;
}

interface CompactOutlineRow extends CsvRecord {
  id: string;
  conversation_id: string;
  message_id: string;
  source_outline_id: string;
  title: string;
  sort_order: string;
}

const now = () => new Date().toISOString();
const flag = (value: boolean) => value ? "1" : "0";

export interface CreateAnnotationInput {
  conversationId: string;
  messageId: string;
  exactQuote: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  tags: AnnotationTag[];
  note: string;
}

export class CsvStore {
  private readonly conversations: CsvTable<ConversationRow>;
  private readonly messages: CsvTable<MessageRow>;
  private readonly annotations: CsvTable<AnnotationRow>;
  private readonly jobs: CsvTable<JobRow>;
  private readonly jobAnnotations: CsvTable<JobAnnotationRow>;
  private readonly compactOutlines: CsvTable<CompactOutlineRow>;

  constructor(dataDir: string) {
    this.conversations = new CsvTable(path.join(dataDir, "conversations.csv"), [
      "id", "title", "model", "created_at", "updated_at", "last_response_id",
      "parent_conversation_id", "parent_message_id", "trashed_at",
    ]);
    this.messages = new CsvTable(path.join(dataDir, "messages.csv"), [
      "id", "conversation_id", "role", "content", "sequence", "response_id", "created_at",
    ]);
    this.annotations = new CsvTable(path.join(dataDir, "annotations.csv"), [
      "id", "conversation_id", "message_id", "exact_quote", "prefix", "suffix",
      "start_offset", "end_offset", "tag_remember", "tag_confused", "tag_challenge",
      "tag_related", "note", "group_color", "included", "status", "created_at", "updated_at",
    ]);
    this.jobs = new CsvTable(path.join(dataDir, "annotation_jobs.csv"), [
      "id", "parent_conversation_id", "parent_message_id", "child_conversation_id",
      "group_color", "answer_length", "status", "error", "created_at", "started_at", "completed_at",
    ]);
    this.jobAnnotations = new CsvTable(path.join(dataDir, "job_annotations.csv"), [
      "id", "job_id", "annotation_id",
    ]);
    this.compactOutlines = new CsvTable(path.join(dataDir, "compact_outlines.csv"), [
      "id", "conversation_id", "message_id", "source_outline_id", "title", "sort_order",
    ]);
  }

  async initialize(): Promise<void> {
    await Promise.all([
      this.conversations.initialize(), this.messages.initialize(), this.annotations.initialize(),
      this.jobs.initialize(), this.jobAnnotations.initialize(), this.compactOutlines.initialize(),
    ]);
  }

  async recoverInterruptedJobs(): Promise<void> {
    const interrupted = (await this.jobs.all())
      .map(this.toJob)
      .filter((job) => job.status === "queued" || job.status === "running");
    if (!interrupted.length) return;
    const jobIds = new Set(interrupted.map((job) => job.id));
    const links = (await this.jobAnnotations.all()).filter((row) => jobIds.has(row.job_id));
    const annotationIds = links.map((row) => row.annotation_id);
    const timestamp = now();
    await this.jobs.mutate((rows) => {
      for (let index = 0; index < rows.length; index += 1) {
        if (jobIds.has(rows[index].id)) {
          rows[index] = this.fromJob({
            ...this.toJob(rows[index]),
            status: "cancelled",
            error: "应用重启，任务已停止",
            completedAt: timestamp,
          });
        }
      }
    });
    await this.setAnnotationsStatus(annotationIds, "cancelled");
    for (const job of interrupted) {
      const messages = await this.listMessages(job.childConversationId);
      if (!messages.some((message) => message.role === "assistant")) {
        await this.setConversationTrashed(job.childConversationId, true);
      }
    }
  }

  async listConversations(includeTrashed = false): Promise<Conversation[]> {
    return (await this.conversations.all())
      .map(this.toConversation)
      .filter((item) => includeTrashed || !item.trashedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listRootConversations(): Promise<Conversation[]> {
    return (await this.listConversations()).filter((item) => !item.parentConversationId);
  }

  async listChildConversations(parentConversationId: string): Promise<Conversation[]> {
    return (await this.listConversations()).filter((item) => item.parentConversationId === parentConversationId);
  }

  async listTrash(): Promise<Conversation[]> {
    return (await this.conversations.all())
      .map(this.toConversation)
      .filter((item) => Boolean(item.trashedAt))
      .sort((a, b) => (b.trashedAt || "").localeCompare(a.trashedAt || ""));
  }

  async getConversation(id: string): Promise<Conversation | null> {
    const row = (await this.conversations.all()).find((item) => item.id === id);
    return row ? this.toConversation(row) : null;
  }

  async createConversation(input: {
    model: string;
    title?: string;
    parentConversationId?: string | null;
    parentMessageId?: string | null;
  }): Promise<Conversation> {
    const timestamp = now();
    const conversation: Conversation = {
      id: randomUUID(),
      title: input.title || "新对话",
      model: input.model,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastResponseId: null,
      parentConversationId: input.parentConversationId || null,
      parentMessageId: input.parentMessageId || null,
      trashedAt: null,
    };
    await this.conversations.mutate((rows) => { rows.push(this.fromConversation(conversation)); });
    return conversation;
  }

  async updateConversation(
    id: string,
    patch: Partial<Pick<Conversation, "title" | "lastResponseId" | "updatedAt" | "trashedAt">>,
  ): Promise<Conversation> {
    let updated: Conversation | null = null;
    await this.conversations.mutate((rows) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) throw new Error("Conversation not found");
      updated = { ...this.toConversation(rows[index]), ...patch, updatedAt: patch.updatedAt || now() };
      rows[index] = this.fromConversation(updated);
    });
    return updated!;
  }

  async setConversationTrashed(id: string, trashed: boolean): Promise<void> {
    const conversations = (await this.conversations.all()).map(this.toConversation);
    const affected = new Set<string>([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of conversations) {
        if (item.parentConversationId && affected.has(item.parentConversationId) && !affected.has(item.id)) {
          affected.add(item.id);
          changed = true;
        }
      }
    }
    const timestamp = trashed ? now() : null;
    await this.conversations.mutate((rows) => {
      for (let index = 0; index < rows.length; index += 1) {
        if (affected.has(rows[index].id)) {
          const conversation = this.toConversation(rows[index]);
          rows[index] = this.fromConversation({ ...conversation, trashedAt: timestamp, updatedAt: now() });
        }
      }
    });
  }

  async listMessages(conversationId: string): Promise<Message[]> {
    return (await this.messages.all())
      .filter((row) => row.conversation_id === conversationId)
      .map(this.toMessage)
      .sort((a, b) => a.sequence - b.sequence);
  }

  async getMessage(id: string): Promise<Message | null> {
    const row = (await this.messages.all()).find((item) => item.id === id);
    return row ? this.toMessage(row) : null;
  }

  async appendMessage(
    conversationId: string,
    role: MessageRole,
    content: string,
    responseId: string | null = null,
  ): Promise<Message> {
    const existing = await this.listMessages(conversationId);
    const message: Message = {
      id: randomUUID(), conversationId, role, content, sequence: existing.length + 1,
      responseId, createdAt: now(),
    };
    await this.messages.mutate((rows) => { rows.push(this.fromMessage(message)); });
    return message;
  }

  async createAnnotation(input: CreateAnnotationInput): Promise<Annotation> {
    const timestamp = now();
    const annotation: Annotation = {
      id: randomUUID(),
      ...input,
      groupColor: null,
      included: true,
      status: "saved",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.annotations.mutate((rows) => { rows.push(this.fromAnnotation(annotation)); });
    return annotation;
  }

  async getAnnotations(ids: string[]): Promise<Annotation[]> {
    const wanted = new Set(ids);
    return (await this.annotations.all()).filter((row) => wanted.has(row.id)).map(this.toAnnotation);
  }

  async listAnnotations(conversationId: string): Promise<Annotation[]> {
    return (await this.annotations.all())
      .filter((row) => row.conversation_id === conversationId)
      .map(this.toAnnotation)
      .sort((a, b) => a.startOffset - b.startOffset || a.createdAt.localeCompare(b.createdAt));
  }

  async updateAnnotation(
    id: string,
    patch: Partial<Pick<Annotation, "tags" | "note" | "groupColor" | "included" | "status">>,
  ): Promise<Annotation> {
    let updated: Annotation | null = null;
    await this.annotations.mutate((rows) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) throw new Error("Annotation not found");
      updated = { ...this.toAnnotation(rows[index]), ...patch, updatedAt: now() };
      rows[index] = this.fromAnnotation(updated);
    });
    return updated!;
  }

  async setAnnotationsStatus(ids: string[], status: AnnotationStatus): Promise<void> {
    const wanted = new Set(ids);
    await this.annotations.mutate((rows) => {
      for (let index = 0; index < rows.length; index += 1) {
        if (wanted.has(rows[index].id)) {
          rows[index] = this.fromAnnotation({ ...this.toAnnotation(rows[index]), status, updatedAt: now() });
        }
      }
    });
  }

  async createJob(input: {
    parentConversationId: string;
    parentMessageId: string;
    childConversationId: string;
    groupColor: GroupColor;
    answerLength: AnswerLength;
    annotationIds: string[];
  }): Promise<AnnotationJob> {
    const job: AnnotationJob = {
      id: randomUUID(),
      parentConversationId: input.parentConversationId,
      parentMessageId: input.parentMessageId,
      childConversationId: input.childConversationId,
      groupColor: input.groupColor,
      answerLength: input.answerLength,
      status: "queued",
      error: null,
      createdAt: now(),
      startedAt: null,
      completedAt: null,
    };
    await this.jobs.mutate((rows) => { rows.push(this.fromJob(job)); });
    await this.jobAnnotations.mutate((rows) => {
      for (const annotationId of input.annotationIds) {
        rows.push({ id: randomUUID(), job_id: job.id, annotation_id: annotationId });
      }
    });
    return job;
  }

  async getJob(id: string): Promise<AnnotationJob | null> {
    const row = (await this.jobs.all()).find((item) => item.id === id);
    return row ? this.toJob(row) : null;
  }

  async listSourceAnnotations(childConversationId: string): Promise<Annotation[]> {
    const jobRow = (await this.jobs.all()).find((row) => row.child_conversation_id === childConversationId);
    if (!jobRow) return [];
    const annotationIds = (await this.jobAnnotations.all())
      .filter((row) => row.job_id === jobRow.id)
      .map((row) => row.annotation_id);
    return this.getAnnotations(annotationIds);
  }

  async getCompactOutline(messageId: string): Promise<CompactOutlineItem[]> {
    return (await this.compactOutlines.all())
      .filter((row) => row.message_id === messageId)
      .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
      .map((row) => ({ id: row.source_outline_id, title: row.title }));
  }

  async saveCompactOutline(
    conversationId: string,
    messageId: string,
    items: CompactOutlineItem[],
  ): Promise<void> {
    await this.compactOutlines.mutate((rows) => {
      const kept = rows.filter((row) => row.message_id !== messageId);
      items.forEach((item, index) => kept.push({
        id: randomUUID(),
        conversation_id: conversationId,
        message_id: messageId,
        source_outline_id: item.id,
        title: item.title,
        sort_order: String(index),
      }));
      return kept;
    });
  }

  async updateJob(
    id: string,
    patch: Partial<Pick<AnnotationJob, "status" | "error" | "startedAt" | "completedAt">>,
  ): Promise<AnnotationJob> {
    let updated: AnnotationJob | null = null;
    await this.jobs.mutate((rows) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) throw new Error("Annotation job not found");
      updated = { ...this.toJob(rows[index]), ...patch };
      rows[index] = this.fromJob(updated);
    });
    return updated!;
  }

  private toConversation = (row: ConversationRow): Conversation => ({
    id: row.id,
    title: row.title,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastResponseId: row.last_response_id || null,
    parentConversationId: row.parent_conversation_id || null,
    parentMessageId: row.parent_message_id || null,
    trashedAt: row.trashed_at || null,
  });

  private fromConversation = (item: Conversation): ConversationRow => ({
    id: item.id,
    title: item.title,
    model: item.model,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
    last_response_id: item.lastResponseId || "",
    parent_conversation_id: item.parentConversationId || "",
    parent_message_id: item.parentMessageId || "",
    trashed_at: item.trashedAt || "",
  });

  private toMessage = (row: MessageRow): Message => ({
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role as MessageRole,
    content: row.content,
    sequence: Number(row.sequence),
    responseId: row.response_id || null,
    createdAt: row.created_at,
  });

  private fromMessage = (item: Message): MessageRow => ({
    id: item.id,
    conversation_id: item.conversationId,
    role: item.role,
    content: item.content,
    sequence: String(item.sequence),
    response_id: item.responseId || "",
    created_at: item.createdAt,
  });

  private toAnnotation = (row: AnnotationRow): Annotation => {
    const tags: AnnotationTag[] = [];
    if (row.tag_remember === "1") tags.push("remember");
    if (row.tag_confused === "1") tags.push("confused");
    if (row.tag_challenge === "1") tags.push("challenge");
    if (row.tag_related === "1") tags.push("related");
    return {
      id: row.id,
      conversationId: row.conversation_id,
      messageId: row.message_id,
      exactQuote: row.exact_quote,
      prefix: row.prefix,
      suffix: row.suffix,
      startOffset: Number(row.start_offset),
      endOffset: Number(row.end_offset),
      tags,
      note: row.note,
      groupColor: (row.group_color || null) as GroupColor,
      included: row.included !== "0",
      status: (row.status || "saved") as AnnotationStatus,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };

  private fromAnnotation = (item: Annotation): AnnotationRow => ({
    id: item.id,
    conversation_id: item.conversationId,
    message_id: item.messageId,
    exact_quote: item.exactQuote,
    prefix: item.prefix,
    suffix: item.suffix,
    start_offset: String(item.startOffset),
    end_offset: String(item.endOffset),
    tag_remember: flag(item.tags.includes("remember")),
    tag_confused: flag(item.tags.includes("confused")),
    tag_challenge: flag(item.tags.includes("challenge")),
    tag_related: flag(item.tags.includes("related")),
    note: item.note,
    group_color: item.groupColor || "",
    included: flag(item.included),
    status: item.status,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  });

  private toJob = (row: JobRow): AnnotationJob => ({
    id: row.id,
    parentConversationId: row.parent_conversation_id,
    parentMessageId: row.parent_message_id,
    childConversationId: row.child_conversation_id,
    groupColor: (row.group_color || null) as GroupColor,
    answerLength: (row.answer_length || "short") as AnswerLength,
    status: row.status as JobStatus,
    error: row.error || null,
    createdAt: row.created_at,
    startedAt: row.started_at || null,
    completedAt: row.completed_at || null,
  });

  private fromJob = (item: AnnotationJob): JobRow => ({
    id: item.id,
    parent_conversation_id: item.parentConversationId,
    parent_message_id: item.parentMessageId,
    child_conversation_id: item.childConversationId,
    group_color: item.groupColor || "",
    answer_length: item.answerLength,
    status: item.status,
    error: item.error || "",
    created_at: item.createdAt,
    started_at: item.startedAt || "",
    completed_at: item.completedAt || "",
  });
}
