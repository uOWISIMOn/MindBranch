import "dotenv/config";
import path from "node:path";

function boolFromEnv(value: string | undefined): boolean {
  return value?.toLowerCase() === "true";
}

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  openAiApiKey?: string;
  chatModel: string;
  outlineModel: string;
  mockMode: boolean;
  annotationDelayMs: number;
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT || 8787),
    host: process.env.HOST || "127.0.0.1",
    dataDir: path.resolve(process.env.DATA_DIR || "./data"),
    openAiApiKey: process.env.OPENAI_API_KEY?.trim() || undefined,
    chatModel: process.env.OPENAI_MODEL || "gpt-5.5",
    outlineModel: process.env.OPENAI_OUTLINE_MODEL || "gpt-5.4-mini",
    mockMode: boolFromEnv(process.env.OPENAI_MOCK),
    annotationDelayMs: Number(process.env.ANNOTATION_DELAY_MS || 3000),
  };
}
