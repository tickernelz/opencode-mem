import type { z } from "zod";
import { INTERNAL_CAPTURE_SESSION_TITLE } from "./internal-capture-sessions.js";
/** Dedicated agent registered via the plugin config hook (step-capped). */
export const STRUCTURED_OUTPUT_AGENT = "opencode-mem-structured";

/** Hard ceiling for a single internal structured-output prompt. */
const STRUCTURED_OUTPUT_TIMEOUT_MS = 90_000;

/**
 * Soft agent step budget. OpenCode only injects a last-step warning for
 * `format: json_schema` and can keep looping when forced tool calls fail
 * (seen with opencode-claude-auth in #278). We also abort client-side after
 * this many `step-start` parts.
 */
export const STRUCTURED_OUTPUT_MAX_STEPS = 2;

/** Cap OpenCode schema retries so a bad provider cannot spin forever. */
export const STRUCTURED_OUTPUT_DEFAULT_RETRY_COUNT = 1;

let _structuredOutputTimeoutOverrideMs: number | undefined;
// Configured timeout (CONFIG.opencodeTimeoutMs), injected by the plugin init
// instead of importing config.js here: the provider module is bundled into a
// single-file lazy loader whose import graph must stay free of config side
// effects (config creation banner, DATA_DIR mkdir) for subprocess gates.
let _structuredOutputConfiguredMs: number | undefined;

/**
 * Test helper: override the structured-output prompt timeout. Pass undefined
 * to reset to the configured value.
 */
export function setStructuredOutputTimeoutMsForTests(ms: number | undefined): void {
  _structuredOutputTimeoutOverrideMs = ms;
}

/**
 * Inject the configured structured-output timeout (CONFIG.opencodeTimeoutMs,
 * already normalized/clamped in config.ts). Called once by the plugin init.
 */
export function setStructuredOutputTimeoutConfig(ms: number): void {
  _structuredOutputConfiguredMs = ms;
}

/**
 * Effective structured-output prompt timeout: the test override wins, then
 * the configured value, then the hard-coded default.
 */
function effectiveStructuredOutputTimeoutMs(): number {
  return (
    _structuredOutputTimeoutOverrideMs ??
    _structuredOutputConfiguredMs ??
    STRUCTURED_OUTPUT_TIMEOUT_MS
  );
}

export const STRUCTURED_OUTPUT_PERMISSIONS = [
  { permission: "*", pattern: "*", action: "deny" as const },
  { permission: "StructuredOutput", pattern: "*", action: "allow" as const },
];

export const STRUCTURED_OUTPUT_TOOLS: Record<string, boolean> = {
  "*": false,
  StructuredOutput: true,
};

export const STRUCTURED_OUTPUT_METADATA = {
  "opencode-mem": {
    internal: true,
    purpose: "structured-output",
  },
};

const _internalSessions = new Set<string>();
const _structuredStepCounts = new Map<string, number>();
const _structuredStepAbortErrors = new Map<string, Error>();

/** True while an internal structured-output session is live (create → delete). */
export function isInternalStructuredSession(sessionID: string): boolean {
  return _internalSessions.has(sessionID);
}

/** Test helper: clear tracked internal session IDs. */
export function resetInternalStructuredSessions(): void {
  _internalSessions.clear();
  _structuredStepCounts.clear();
  _structuredStepAbortErrors.clear();
}

export function markInternalSession(sessionID: string): void {
  _internalSessions.add(sessionID);
  _structuredStepCounts.set(sessionID, 0);
  _structuredStepAbortErrors.delete(sessionID);
}

export function unmarkInternalSession(sessionID: string): void {
  _internalSessions.delete(sessionID);
  _structuredStepCounts.delete(sessionID);
}

/**
 * Record a `step-start` on an internal structured-output session.
 * Returns whether the client should abort (step budget exceeded).
 */
export function noteStructuredOutputStep(sessionID: string): {
  tracked: boolean;
  steps: number;
  shouldAbort: boolean;
} {
  if (!_internalSessions.has(sessionID)) {
    return { tracked: false, steps: 0, shouldAbort: false };
  }
  const steps = (_structuredStepCounts.get(sessionID) ?? 0) + 1;
  _structuredStepCounts.set(sessionID, steps);
  if (steps <= STRUCTURED_OUTPUT_MAX_STEPS) {
    return { tracked: true, steps, shouldAbort: false };
  }
  _structuredStepAbortErrors.set(
    sessionID,
    new Error(
      `opencode-mem: structured-output aborted after ${steps} steps ` +
        `(agent maxSteps=${STRUCTURED_OUTPUT_MAX_STEPS} may be ignored while format:json_schema forces tool calls; ` +
        `try a model that supports OpenCode structured output, or configure memoryModel + memoryApiUrl fallback — ` +
        `opencode-claude-auth loops are a common trigger)`
    )
  );
  return { tracked: true, steps, shouldAbort: true };
}

/** Consume a step-budget abort error if the prompt failed after we aborted. */
export function takeStructuredOutputStepAbortError(sessionID: string): Error | undefined {
  const error = _structuredStepAbortErrors.get(sessionID);
  _structuredStepAbortErrors.delete(sessionID);
  return error;
}

function structuredOutputTimeoutError(timeoutMs: number): Error {
  return new Error(
    `opencode-mem: structured-output timed out after ${timeoutMs}ms ` +
      `(provider may be looping on forced StructuredOutput; ` +
      `try a known json_schema-capable model or memoryModel + memoryApiUrl fallback)`
  );
}

export function preferStepAbortError(sessionID: string, error: unknown): never {
  const stepError = takeStructuredOutputStepAbortError(sessionID);
  if (stepError) throw stepError;
  throw error;
}

export function sessionCreateBody(): Record<string, unknown> {
  return {
    title: INTERNAL_CAPTURE_SESSION_TITLE,
    permission: STRUCTURED_OUTPUT_PERMISSIONS,
    metadata: STRUCTURED_OUTPUT_METADATA,
  };
}

export function sessionPromptFields(args: {
  providerID: string;
  modelID: string;
  variant?: string;
  systemPrompt: string;
  userPrompt: string;
  jsonSchema: Record<string, unknown>;
  retryCount?: number;
}): Record<string, unknown> {
  return {
    model: { providerID: args.providerID, modelID: args.modelID },
    // The V1 session prompt body carries the reasoning variant as a sibling
    // of `model` (SessionPromptData.body.variant), not inside model.
    ...(args.variant ? { variant: args.variant } : {}),
    agent: STRUCTURED_OUTPUT_AGENT,
    system: args.systemPrompt,
    // OpenCode V2 session.prompt requires top-level `text` in addition to parts.
    text: args.userPrompt,
    parts: [{ type: "text", text: args.userPrompt }],
    tools: STRUCTURED_OUTPUT_TOOLS,
    // `noReply` suppresses assistant generation in current OpenCode builds,
    // which also suppresses `info.structured_output`; structured capture needs
    // the assistant run even though the temporary session is deleted afterward.
    format: {
      type: "json_schema",
      schema: args.jsonSchema,
      // Bound schema retries so Claude-auth / incompatible providers fail
      // closed instead of spinning until the 90s timeout (#278).
      retryCount: args.retryCount ?? STRUCTURED_OUTPUT_DEFAULT_RETRY_COUNT,
    },
  };
}

/** Tools-off prompt body: plain text JSON (no format:json_schema / forced tools). */
export function sessionTextJsonPromptFields(args: {
  providerID: string;
  modelID: string;
  variant?: string;
  systemPrompt: string;
  userPrompt: string;
  jsonSchema: Record<string, unknown>;
}): Record<string, unknown> {
  const schemaText = JSON.stringify(args.jsonSchema, null, 2);
  return {
    model: { providerID: args.providerID, modelID: args.modelID },
    ...(args.variant ? { variant: args.variant } : {}),
    agent: STRUCTURED_OUTPUT_AGENT,
    system:
      `${args.systemPrompt}\n\n` +
      `Respond with ONLY a single JSON value that validates against this JSON Schema. ` +
      `No markdown fences, no commentary.\n\nJSON Schema:\n${schemaText}`,
    // OpenCode V2 session.prompt requires top-level `text` in addition to parts.
    text: args.userPrompt,
    parts: [{ type: "text", text: args.userPrompt }],
    tools: { "*": false },
    noReply: false,
  };
}

/**
 * Claude / Google under OpenCode often emit markdown JSON instead of forced
 * `format: json_schema` tool calls; prefer auth-preserving text JSON (#278, #540).
 */
export function shouldUseOpencodeTextJson(providerID: string): boolean {
  const id = providerID.trim().toLowerCase();
  return (
    id === "anthropic" || id.startsWith("anthropic/") || id === "google" || id.startsWith("google/")
  );
}

export function extractAssistantText(parts: unknown[]): string {
  return parts
    .filter(
      (part): part is { type: string; text: string } =>
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string"
    )
    .map((part) => part.text)
    .join("\n")
    .trim();
}

export function parseJsonFromAssistantText(rawText: string): unknown {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? rawText).trim();
  const match = candidate.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!match) {
    throw new Error(
      "opencode-mem: text-json fallback response did not contain valid JSON " +
        "(opencode-claude-auth / anthropic path)"
    );
  }
  try {
    return JSON.parse(match[0]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`opencode-mem: text-json fallback JSON parse failed: ${message}`, {
      cause: error,
    });
  }
}

export interface SdkStructuredOutputArgs<T> {
  providerID: string;
  modelID: string;
  variant?: string;
  systemPrompt: string;
  userPrompt: string;
  directory?: string;
  retryCount?: number;
  jsonSchema: Record<string, unknown>;
  schema: z.ZodType<T>;
}

export async function withStructuredOutputTimeout<T>(
  run: () => Promise<T>,
  onTimeout: () => unknown
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutMs = effectiveStructuredOutputTimeoutMs();
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(structuredOutputTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  try {
    return await Promise.race([run(), timeoutPromise]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("structured-output timed out after")) {
      try {
        await onTimeout();
      } catch {
        // best-effort abort
      }
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface AssistantInfo {
  structured?: unknown;
  structured_output?: unknown;
  error?: { name: string; data?: { message?: string; [key: string]: unknown } };
}

export function formatAssistantError(error: NonNullable<AssistantInfo["error"]>): string {
  if (!error.data) return error.name;

  const details = safeAssistantErrorDetails(error.data);
  if (!error.data.message) return details;

  return details ? `${error.data.message}; ${details}` : error.data.message;
}

function safeAssistantErrorDetails(
  data: NonNullable<NonNullable<AssistantInfo["error"]>["data"]>
): string {
  const safeFields: Record<string, unknown> = {};
  for (const key of ["statusCode", "providerID", "modelID"] as const) {
    const value = data[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      safeFields[key] = value;
    }
  }

  const entries = Object.entries(safeFields);
  if (entries.length === 0) return "";
  return `details=${JSON.stringify(Object.fromEntries(entries))}`;
}

export interface MessageV2WithParts {
  info: AssistantInfo;
  parts: unknown[];
}
