import type { MemPluginInput } from "../host/mem-host.js";
import { randomUUID } from "node:crypto";
import type { MemoryType } from "../types/index.js";
import { log, serializeError } from "../shared/logger.js";
import { CONFIG } from "../config.js";
import { loadOpencodeProvider } from "../ai/opencode-provider-loader.js";
import { memoryClient } from "../memory/client.js";
import type { UserPrompt } from "../profile/user-prompt/user-prompt-manager.js";
import { utf8ByteLength } from "../shared/utils/context-limit.js";
import { MAX_CAPTURE_SUMMARY_BYTES } from "./capture-tool-evidence.js";
import { type CaptureChannel, isChannelConfigured, showFallbackToast } from "./capture-summary.js";
import {
  applyUpdateOnCaptureDecision,
  buildUpdateOnCaptureDecisionPrompt,
  filterUpdateOnCaptureCandidates,
  type UpdateOnCaptureCandidate,
  type UpdateOnCaptureDecision,
} from "./update-on-capture.js";

export async function persistAutoCaptureMemory(
  ctx: MemPluginInput,
  directory: string,
  sessionID: string,
  prompt: UserPrompt,
  summaryWithTags: string,
  type: string,
  tags: string[],
  containerTag: string,
  metadata: Record<string, unknown>
): Promise<{ success: boolean; id?: string; error?: string; action: string }> {
  if (!CONFIG.updateOnCaptureEnabled) {
    const result = await memoryClient.addMemory(summaryWithTags, containerTag, metadata as any);
    return {
      success: result.success,
      id: result.success ? result.id : undefined,
      error: result.success ? undefined : result.error,
      action: "add",
    };
  }

  const scope = CONFIG.memory.defaultScope === "all-projects" ? "all-projects" : "project";
  // Exclude pinned rows before shard limits, then recheck before mutation.
  const search = await memoryClient.searchMemories(summaryWithTags, containerTag, scope, {
    similarityThreshold: CONFIG.updateOnCaptureSimilarityThreshold,
    limit: CONFIG.updateOnCaptureMaxCandidates,
    excludePinned: true,
  });

  const rawCandidates: UpdateOnCaptureCandidate[] = (search.success ? search.results : []).map(
    (r: any) => ({
      id: String(r.id),
      content: String(r.memory ?? r.content ?? ""),
      similarity: Number(r.similarity ?? 0),
      isPinned: Number(r.isPinned ?? 0) === 1 || r.isPinned === true,
    })
  );
  const candidates = filterUpdateOnCaptureCandidates(rawCandidates);

  if (candidates.length === 0) {
    const result = await memoryClient.addMemory(summaryWithTags, containerTag, metadata as any);
    return {
      success: result.success,
      id: result.success ? result.id : undefined,
      error: result.success ? undefined : result.error,
      action: "add",
    };
  }

  let decision: UpdateOnCaptureDecision;
  try {
    decision = await decideUpdateOnCapture(
      ctx,
      directory,
      sessionID,
      prompt,
      summaryWithTags,
      candidates
    );
  } catch (error) {
    log("update-on-capture: decision failed, falling back to add", serializeError(error));
    decision = { action: "add" };
  }

  // The optional rewrite call must not bypass the capture memory size bound.
  // Fall back to the already bounded new summary, without truncating a caveat.
  if (decision.content && utf8ByteLength(decision.content) > MAX_CAPTURE_SUMMARY_BYTES) {
    decision = { action: "add" };
  }
  return applyUpdateOnCaptureDecision(
    memoryClient as any,
    decision,
    {
      summary: summaryWithTags,
      type,
      tags,
      containerTag,
      metadata: metadata as any,
    },
    new Set(candidates.map((c) => c.id))
  );
}

/** Rewrites the memory of an earlier capture, unless it was pinned or moved to the trash since. */
export async function updateCapturedMemory(
  memoryId: string,
  summaryWithTags: string,
  type: string,
  tags: string[],
  containerTag: string,
  metadata: Record<string, unknown>
): Promise<{ success: boolean; id?: string; error?: string; action: string }> {
  // Unlike a new capture, a continuation must never fall back to adding a memory.
  const existing = await memoryClient.getMemoryById(memoryId);
  if (!existing.success && existing.error !== "Memory not found") {
    return { success: false, action: "update", error: existing.error };
  }
  if (
    !existing.success ||
    existing.memory.isPinned ||
    existing.memory.containerTag !== containerTag
  ) {
    return { success: true, action: "skip" };
  }
  const result = await memoryClient.updateMemory(memoryId, {
    content: summaryWithTags,
    type: type as MemoryType,
    tags,
    metadataPatch: {
      source: "auto-capture",
      updatedByCapture: true,
      promptId: metadata.promptId,
      sessionID: metadata.sessionID,
      captureTimestamp: metadata.captureTimestamp,
    },
  });
  return { ...result, id: memoryId, action: "update" };
}

async function decideUpdateOnCapture(
  ctx: MemPluginInput,
  directory: string,
  sessionID: string,
  prompt: UserPrompt,
  summary: string,
  candidates: UpdateOnCaptureCandidate[]
): Promise<UpdateOnCaptureDecision> {
  const order = CONFIG.autoCaptureProviderOrder ?? "opencode-first";
  const channels: CaptureChannel[] =
    order === "external-first" ? ["external", "opencode"] : ["opencode", "external"];

  let lastError: unknown;
  for (let i = 0; i < channels.length; i++) {
    const channel = channels[i]!;
    if (!isChannelConfigured(channel)) continue;
    try {
      return channel === "opencode"
        ? await tryOpencodeUpdateDecision(directory, summary, candidates, prompt)
        : await tryExternalUpdateDecision(summary, candidates, sessionID, prompt);
    } catch (error) {
      lastError = error;
      const nextConfigured = channels.slice(i + 1).find((c) => isChannelConfigured(c));
      if (!nextConfigured) break;
      showFallbackToast(ctx, channel, error);
    }
  }
  if (lastError) throw lastError;
  return { action: "add" };
}

async function tryOpencodeUpdateDecision(
  directory: string,
  summary: string,
  candidates: UpdateOnCaptureCandidate[],
  prompt?: { id?: string; providerId: string | null; modelId: string | null }
): Promise<UpdateOnCaptureDecision> {
  const { ensureProviderConnected, getV2Client, generateStructuredOutput } =
    await loadOpencodeProvider();

  let providerID = CONFIG.opencodeProvider!;
  let modelID = CONFIG.opencodeModel!;
  if (modelID === "inherit") {
    if (!prompt?.providerId || !prompt?.modelId) {
      throw new Error(
        "opencode-mem: opencodeModel is 'inherit' but no session model was recorded for this prompt"
      );
    }
    providerID = prompt.providerId;
    modelID = prompt.modelId;
  }

  if (!(await ensureProviderConnected(providerID))) {
    throw new Error(`opencode provider '${providerID}' is not connected`);
  }
  const v2Client = getV2Client();
  if (!v2Client) {
    throw new Error("opencode-mem: v2 client not initialized");
  }

  const { z } = await import("zod");
  const schema = z.object({
    action: z.enum(["add", "update", "supersede"]),
    targetId: z.string().optional(),
    content: z.string().optional(),
    reason: z.string().optional(),
  });

  return generateStructuredOutput({
    client: v2Client,
    directory,
    providerID,
    modelID,
    ...(CONFIG.opencodeVariant ? { variant: CONFIG.opencodeVariant } : {}),
    systemPrompt:
      "You decide whether a new memory should add, update, or supersede similar existing memories. Return only structured JSON.",
    userPrompt: buildUpdateOnCaptureDecisionPrompt(summary, candidates),
    schema,
  });
}

async function tryExternalUpdateDecision(
  summary: string,
  candidates: UpdateOnCaptureCandidate[],
  sessionID: string,
  prompt?: { id?: string; providerId: string | null; modelId: string | null }
): Promise<UpdateOnCaptureDecision> {
  const { AIProviderFactory } = await import("../ai/ai-provider-factory.js");
  const { buildMemoryProviderConfig } = await import("../ai/provider-config.js");

  const providerConfig = buildMemoryProviderConfig(CONFIG);
  const provider = AIProviderFactory.createProvider(CONFIG.memoryProvider, providerConfig);
  const toolSchema = {
    type: "function" as const,
    function: {
      name: "decide_memory_write",
      description: "Decide how to store a new memory relative to similar existing ones",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["add", "update", "supersede"],
          },
          targetId: { type: "string" },
          content: { type: "string" },
          reason: { type: "string" },
        },
        required: ["action"],
      },
    },
  };

  const captureSessionID = `update-on-capture-${prompt?.id ?? sessionID}-${randomUUID()}`;
  const result = await provider.executeToolCall(
    "You decide whether a new memory should add, update, or supersede similar existing memories.",
    buildUpdateOnCaptureDecisionPrompt(summary, candidates),
    toolSchema,
    captureSessionID
  );

  if (!result.success || !result.data) {
    throw new Error(result.error || "Failed to decide update-on-capture action");
  }

  const action = result.data.action;
  if (action !== "add" && action !== "update" && action !== "supersede") {
    return { action: "add" };
  }
  return {
    action,
    targetId: typeof result.data.targetId === "string" ? result.data.targetId : undefined,
    content: typeof result.data.content === "string" ? result.data.content : undefined,
    reason: typeof result.data.reason === "string" ? result.data.reason : undefined,
  };
}
