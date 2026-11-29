import { z } from "zod";
import type { ProviderDirectoryEntry } from "../server/api-handlers.js";

/** Minimal message part shape used by memory hooks (replaces SDK Part). */
export type MemPart = {
  id?: string;
  type?: string;
  text?: string;
  synthetic?: boolean;
  metadata?: unknown;
  sessionID?: string;
  messageID?: string;
  [key: string]: unknown;
};

export type MemHostSessionClient = {
  get?(input: { path?: { id?: string }; sessionID?: string }): Promise<{ data?: unknown }>;
  messages(input: { path?: { id?: string }; sessionID?: string }): Promise<{ data?: unknown }>;
  create?(input?: Record<string, unknown>): Promise<{ data?: { id?: string } }>;
  prompt(input: Record<string, unknown>): Promise<{ data?: unknown; response?: Response }>;
  abort?(input: { path?: { id?: string }; sessionID?: string }): Promise<{ data?: unknown }>;
  delete?(input: { path?: { id?: string }; sessionID?: string }): Promise<{ data?: unknown }>;
};

export type MemHostClient = {
  session: MemHostSessionClient;
  tui: {
    showToast(input: Record<string, unknown>): Promise<unknown>;
    appendPrompt?(input?: Record<string, unknown>): Promise<unknown>;
    submitPrompt?(input?: Record<string, unknown>): Promise<unknown>;
  };
  provider: {
    list(): Promise<{
      data?: {
        connected?: string[];
        all?: Array<{
          id: string;
          name?: string;
          models?: Record<string, { id: string; name?: string }>;
        }>;
      };
    }>;
  };
  app?: {
    log?(input?: Record<string, unknown>): Promise<{ data?: boolean }>;
  };
  [key: string]: unknown;
};

export type MemPluginInput = {
  client: MemHostClient;
  directory: string;
  worktree?: string;
  project?: unknown;
  serverUrl?: string | URL;
  providerDirectory?: () => Promise<ProviderDirectoryEntry[]>;
  $?: unknown;
};

/** Session-capable client for structured output (replaces @opencode-ai/sdk OpencodeClient). */
export type MemOpencodeClient = {
  session: {
    create(parameters?: Record<string, unknown>): Promise<unknown>;
    prompt(parameters: Record<string, unknown>): Promise<unknown>;
    delete(parameters: Record<string, unknown>): Promise<unknown>;
    abort?(parameters: Record<string, unknown>): Promise<unknown>;
  };
};

export type MemoryToolArgs = Record<string, z.ZodTypeAny>;

export type MemoryToolDefinition<TArgs extends MemoryToolArgs = MemoryToolArgs> = {
  description: string;
  args: TArgs;
  execute: (args: z.infer<z.ZodObject<TArgs>>, ctx?: unknown) => Promise<unknown>;
};

export const memoryToolSchema = {
  string: () => z.string(),
  number: () => z.number(),
  boolean: () => z.boolean(),
  enum: <const T extends [string, ...string[]]>(values: T) => z.enum(values),
};

export function defineMemoryTool<TArgs extends MemoryToolArgs>(def: {
  description: string;
  args: TArgs;
  execute: (args: z.infer<z.ZodObject<TArgs>>, ctx?: unknown) => Promise<unknown>;
}): MemoryToolDefinition<TArgs> {
  return {
    description: def.description,
    args: def.args,
    execute: def.execute,
  };
}
