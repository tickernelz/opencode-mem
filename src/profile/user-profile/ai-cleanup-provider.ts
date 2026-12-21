import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import { loadOpencodeProvider } from "../../ai/opencode-provider-loader.js";
import { bearerAuthHeader } from "../../ai/local-endpoint.js";
import { OPENCODE_PROFILE_CLEANUP_TIMEOUT_MS } from "../../shared/request-timeouts.js";
import { applySafeExtraParams } from "../../ai/providers/base-provider.js";

export interface IndexedProfileItem {
  id: string;
  category?: string;
  description: string;
  confidence?: number;
  frequency?: number;
  [key: string]: unknown;
}

export interface IndexedProfile {
  preferences: IndexedProfileItem[];
  patterns: IndexedProfileItem[];
  workflows: IndexedProfileItem[];
}

export interface AIMapping {
  kept: string[];
  merged: string[][];
  removed: string[];
}

// The model controls this JSON; it may omit fields or return wrong types. Coerce to a
// well-formed AIMapping so rebuildProfileUsing/generateDiff never call .map/.filter/.includes
// on undefined. A missing or malformed mapping degrades to a no-op cleanup (all originals are
// preserved as "unmentioned") rather than aborting or corrupting the profile.
function normalizeAIMapping(raw: any): AIMapping {
  if (!raw || typeof raw !== "object") {
    log("AI cleanup: response missing valid mapping; treating as no-op", {
      mappingType: typeof raw,
    });
    return { kept: [], merged: [], removed: [] };
  }
  const isStr = (x: any): x is string => typeof x === "string";
  const kept = Array.isArray(raw.kept) ? raw.kept.filter(isStr) : [];
  const merged = Array.isArray(raw.merged)
    ? raw.merged
        .filter((g: any): g is any[] => Array.isArray(g))
        .map((g: any[]) => g.filter(isStr))
        .filter((g: string[]) => g.length > 0)
    : [];
  const removed = Array.isArray(raw.removed) ? raw.removed.filter(isStr) : [];
  return { kept, merged, removed };
}

export async function callAICleanup(
  prompt: string,
  directory?: string
): Promise<{ profile: IndexedProfile; mapping: AIMapping }> {
  // Use opencode internal session when opencodeProvider is configured (same pattern as auto-capture).
  // When the client is available, surface OpenCode errors instead of masking them as
  // "No AI provider configured" via a silent fallback (#177).
  if (CONFIG.opencodeProvider && CONFIG.opencodeModel) {
    const { getV2Client } = await loadOpencodeProvider();
    const v2Client = getV2Client();
    if (v2Client) {
      return callViaOpencodeWithClient(v2Client, prompt, directory);
    }
    log("AI cleanup: opencode client unavailable, falling back to external API");
  }

  if (CONFIG.memoryModel && CONFIG.memoryApiUrl) {
    return callViaExternalAPI(prompt);
  }

  throw new Error("No AI provider configured for profile cleanup");
}

async function callViaExternalAPI(
  prompt: string
): Promise<{ profile: IndexedProfile; mapping: AIMapping }> {
  const t0 = Date.now();
  const systemPrompt =
    "You are a user profile cleanup assistant. Merge duplicate entries and return only JSON.";

  const requestBody: Record<string, unknown> = {};
  if (CONFIG.memoryExtraParams) {
    applySafeExtraParams(requestBody, CONFIG.memoryExtraParams);
  }

  Object.assign(requestBody, {
    model: CONFIG.memoryModel,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: prompt },
    ],
    temperature: 0.3,
    response_format: { type: "json_object" },
  });

  const response = await fetch(`${CONFIG.memoryApiUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...bearerAuthHeader(CONFIG.memoryApiKey),
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(CONFIG.userProfileCleanupTimeoutMs),
  });

  log("AI cleanup: external API http done", { httpMs: Date.now() - t0, status: response.status });

  if (!response.ok) {
    throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  }

  const data: any = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("No content in API response");

  log("AI cleanup: external API parsing done", {
    totalMs: Date.now() - t0,
    respLen: content.length,
  });

  const parsed = JSON.parse(content);
  return {
    profile: parsed as IndexedProfile,
    mapping: normalizeAIMapping(parsed.mapping),
  };
}

type PromptPart = { type?: string; text?: string };
type PromptInfo = {
  error?: { name: string; data?: { message?: string } };
};
type PromptResultShape = {
  data?: { info?: PromptInfo; parts?: PromptPart[] };
  info?: PromptInfo;
  parts?: PromptPart[];
};

/**
 * Extract assistant text from an OpenCode session.prompt result.
 * AssistantMessage has no `text` field; content lives in `parts` (#177).
 */
export function extractTextFromPromptResult(promptResult: unknown): {
  info: PromptInfo | undefined;
  rawText: string;
} {
  const result = promptResult as PromptResultShape;
  const info = result?.data?.info ?? result?.info;
  const parts = result?.data?.parts ?? result?.parts ?? [];
  const rawText = parts
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text)
    .join("\n")
    .trim();
  return { info, rawText };
}

function raceWithTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function callViaOpencodeWithClient(
  v2Client: any,
  prompt: string,
  directory?: string
): Promise<{ profile: IndexedProfile; mapping: AIMapping }> {
  const t0 = Date.now();
  const systemPrompt =
    "You are a user profile cleanup assistant. Merge duplicate entries and return only JSON without markdown wrapping.";

  // Resolve `opencodeModel: "inherit"` before creating the session, so the
  // literal "inherit" never reaches session.prompt. callAICleanup only routes
  // here when both opencodeProvider and opencodeModel are set.
  const { resolveOpencodeModelRef } = await loadOpencodeProvider();
  const model = resolveOpencodeModelRef({
    providerID: CONFIG.opencodeProvider!,
    modelID: CONFIG.opencodeModel!,
  });
  log("AI cleanup: model resolved", model);

  const created = (await raceWithTimeout(
    v2Client.session.create({
      title: "opencode-mem profile cleanup",
      directory,
    }),
    30000,
    "session.create timeout"
  )) as any;
  log("AI cleanup: session.create result", {
    rawType: typeof created,
    keys: Object.keys(created || {}),
    hasData: !!created?.data,
    dataId: created?.data?.id,
  });

  const sessionID = created?.data?.id || created?.id || created?.sessionID;
  if (!sessionID) throw new Error("session.create returned no session id");

  log("AI cleanup: session created", { sessionID, createMs: Date.now() - t0 });

  try {
    const TIMEOUT_MS = OPENCODE_PROFILE_CLEANUP_TIMEOUT_MS;
    const promptResult = await raceWithTimeout(
      v2Client.session.prompt({
        sessionID,
        directory,
        model,
        // V1 prompt body: variant is a sibling of `model`, not inside it.
        ...(CONFIG.opencodeVariant ? { variant: CONFIG.opencodeVariant } : {}),
        system: systemPrompt,
        parts: [{ type: "text", text: prompt }],
        // `noReply` suppresses assistant generation; cleanup needs the JSON reply (#177).
        noReply: false,
      }),
      TIMEOUT_MS,
      `opencodeClient prompt timeout after ${TIMEOUT_MS}ms`
    );

    log("AI cleanup: session.prompt done", { promptMs: Date.now() - t0 });

    const { info, rawText } = extractTextFromPromptResult(promptResult);

    if (!info) throw new Error("prompt response missing info");
    if (info.error)
      throw new Error(`opencode reported ${info.error.name}: ${info.error.data?.message ?? ""}`);

    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("AI response did not contain valid JSON");

    const parsed = JSON.parse(jsonMatch[0]);
    return {
      profile: parsed as IndexedProfile,
      mapping: normalizeAIMapping(parsed.mapping),
    };
  } finally {
    try {
      await v2Client.session.delete({ sessionID, directory });
    } catch {
      // ignore cleanup failures for ephemeral sessions
    }
  }
}
