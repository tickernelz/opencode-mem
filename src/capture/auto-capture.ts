import { CAPTURE_DEFAULTS } from "./constants.js";
import type { MemPluginInput } from "../host/mem-host.js";
import { memoryClient } from "../memory/client.js";
import { getTags } from "../memory/tags.js";
import { log, serializeError } from "../shared/logger.js";
import { sanitizeMemoryContent } from "../memory/privacy.js";
import { CONFIG } from "../config.js";
import { userPromptManager, type UserPrompt } from "../profile/user-prompt/user-prompt-manager.js";
import {
  buildMarkdownContext,
  getAutoCaptureMarkdownBudget,
  getPromptResponse,
} from "./capture-context.js";
import { generateSummary } from "./capture-summary.js";
import { persistAutoCaptureMemory, updateCapturedMemory } from "./capture-persistence.js";

export {
  buildMarkdownContext,
  getAutoCaptureMarkdownBudget,
  extractAIContent,
  buildBoundedSummaryPrompt,
} from "./capture-context.js";
export { buildCaptureSystemPrompt } from "./capture-summary.js";

interface CaptureHost {
  unavailable: boolean;
  messages?: any[];
}

interface LastCapture {
  directory: string;
  prompt: UserPrompt;
  /** null when the summary was skipped, which also deleted the prompt. */
  memoryId: string | null;
  answerSize: number;
}

const RETRY_BASE_DELAY_MS = 2000;
const MAX_LAST_CAPTURES = 200;

// Work can go on after a capture without a new prompt, e.g. when a background command reports
// back. The last capture of each session is kept so that the next idle can summarize the longer
// answer as a whole.
const lastCaptures = new Map<string, LastCapture>();

function rememberCapture(sessionID: string, capture: LastCapture): void {
  lastCaptures.delete(sessionID);
  lastCaptures.set(sessionID, capture);
  if (lastCaptures.size > MAX_LAST_CAPTURES) lastCaptures.delete(lastCaptures.keys().next().value!);
}

// Serializes captures across sessions. Replacing the old module-wide boolean
// (which silently dropped any session whose idle fired while another capture
// was in flight — a finished session then never got summarized), jobs now
// queue behind the running one. The chain itself never rejects so one failed
// job cannot poison the next; each caller still observes its own job's
// actual outcome.
let captureChain: Promise<void> = Promise.resolve();

export interface PerformAutoCaptureOptions {
  /**
   * Skip this job if it has not started yet once the signal aborts (e.g. the
   * plugin is disposing). In-flight captures are NOT cancelled: model
   * requests were never cancellable and keep their original semantics.
   */
  signal?: AbortSignal;
  /**
   * Prefer durable ready evidence over a live host transcript lookup.
   * Used after session deletion and same-project startup replay, where the
   * host session is already gone. Normal idle capture keeps the live path.
   */
  preferSavedEvidence?: boolean;
}

export async function performAutoCapture(
  ctx: MemPluginInput,
  sessionID: string,
  directory: string,
  options: PerformAutoCaptureOptions = {}
): Promise<void> {
  const run = async () => {
    if (options.signal?.aborted) return;
    await runAutoCapture(ctx, sessionID, directory, options.preferSavedEvidence === true);
  };

  const next = captureChain.then(run, run);
  // Keep the chain alive regardless of this job's outcome; `next` still
  // rejects to the caller when their own job failed.
  captureChain = next.catch(() => {});
  return next;
}

/**
 * Wait until every capture job that has already been enqueued finishes.
 * Used by plugin dispose so the last `memoryClient.close()` (refcount → 0)
 * does not race an in-flight capture that was intentionally left uncancellable.
 */
export function awaitCaptureDrain(): Promise<void> {
  return captureChain;
}

async function continueLastCapture(
  ctx: MemPluginInput,
  sessionID: string,
  directory: string
): Promise<void> {
  const last = lastCaptures.get(sessionID);
  if (!last || last.directory !== directory || !CONFIG.autoCaptureProviderStatus.ready) return;

  const response = await ctx.client.session
    .messages({ path: { id: sessionID } })
    .catch(() => undefined);
  const messages = response?.data;
  if (!Array.isArray(messages)) return;
  const content = getPromptResponse(messages, last.prompt.messageId);
  if (!content || content.size <= last.answerSize) return;

  let prompt: UserPrompt | null = last.prompt;
  if (!last.memoryId) {
    // Put the deleted prompt back, so that it gets a normal capture.
    const { messageId, providerId, modelId } = prompt;
    await userPromptManager.savePrompt(sessionID, messageId, directory, prompt.content);
    if (providerId && modelId) {
      await userPromptManager.setPromptModel(messageId, providerId, modelId);
    }
    prompt = await userPromptManager.getPendingPromptForMessage(sessionID, messageId, directory);
    if (!prompt) return;
  }
  const maxRetries = CONFIG.autoCaptureMaxRetries ?? CAPTURE_DEFAULTS.autoCaptureMaxRetries;
  const host: CaptureHost = { unavailable: false, messages };
  await capturePrompt(ctx, sessionID, directory, prompt, maxRetries, host, false, last.memoryId);
}

async function runAutoCapture(
  ctx: MemPluginInput,
  sessionID: string,
  directory: string,
  preferSavedEvidence = false
): Promise<void> {
  if (preferSavedEvidence) lastCaptures.delete(sessionID);
  else await continueLastCapture(ctx, sessionID, directory);

  const prompts = await userPromptManager.getUncapturedPromptsForSession(sessionID);
  if (prompts.length === 0) {
    return;
  }

  if (!CONFIG.autoCaptureProviderStatus.ready) {
    return;
  }

  const maxRetries = CONFIG.autoCaptureMaxRetries ?? CAPTURE_DEFAULTS.autoCaptureMaxRetries;
  const host: CaptureHost = { unavailable: false };
  for (const prompt of prompts) {
    if (
      prompt.projectPath &&
      prompt.projectPath.replace(/\\/g, "/") !== directory.replace(/\\/g, "/")
    )
      continue;
    await capturePrompt(ctx, sessionID, directory, prompt, maxRetries, host, preferSavedEvidence);
  }
}

function isMissingSessionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { name?: unknown; _tag?: unknown };
  return value.name === "Session.NotFoundError" || value._tag === "Session.NotFoundError";
}

function buildEvidenceContext(prompt: UserPrompt, savedEvidence: string): string {
  return buildMarkdownContext(
    sanitizeMemoryContent(prompt.content),
    [
      "Preserved observations from this request. Evidence may be bounded or partial; describe only observed outcomes, not inferred completion.\n" +
        savedEvidence,
    ],
    [],
    null,
    getAutoCaptureMarkdownBudget()
  );
}

/** With a memoryId the prompt was captured before: that memory is rewritten, without a new claim. */
async function capturePrompt(
  ctx: MemPluginInput,
  sessionID: string,
  directory: string,
  prompt: UserPrompt,
  maxRetries: number,
  host: CaptureHost,
  preferSavedEvidence = false,
  memoryId: string | null = null
): Promise<void> {
  let claimedPromptId: string | null = null;
  let attempt = prompt.capture_attempts || 0;
  let phase: "claim" | "context" | "summary" | "persist" = "claim";

  try {
    // After a missing session, skip unbacked prompts without taking more claims.
    let savedEvidence = host.unavailable
      ? await userPromptManager.getCaptureEvidence(prompt.id, directory)
      : null;
    if (host.unavailable && !savedEvidence) return;
    if (!memoryId) {
      if (!(await userPromptManager.claimPrompt(prompt.id))) {
        return;
      }
      claimedPromptId = prompt.id;
    }

    while (attempt < maxRetries) {
      attempt++;
      try {
        if (!ctx.client) {
          throw new Error("Client not available");
        }

        phase = "context";
        const tags = getTags(directory);
        let context: string | undefined;
        let answerSize: number | undefined;
        let missingError: unknown;
        if (!preferSavedEvidence && !host.unavailable) {
          try {
            // A snapshot may predate a later turn. Refresh missing/incomplete windows.
            let content = host.messages && getPromptResponse(host.messages, prompt.messageId);
            if (!content) {
              host.messages = undefined;
              const response = await ctx.client.session.messages({ path: { id: sessionID } });
              if ("error" in response && isMissingSessionError(response.error))
                throw response.error;
              if (!Array.isArray(response.data)) return;
              content = getPromptResponse(response.data, prompt.messageId);
              if (!content) return;
              host.messages = response.data;
            }
            answerSize = content.size;
            context = buildMarkdownContext(
              prompt.content,
              content.textResponses,
              content.toolCalls,
              // The latest memory would be the one that is about to be rewritten.
              memoryId ? null : await getLatestProjectMemory(tags.project.tag),
              getAutoCaptureMarkdownBudget()
            );
          } catch (error) {
            if (!isMissingSessionError(error)) throw error;
            missingError = error;
            host.unavailable = true;
          }
        }
        if (preferSavedEvidence || host.unavailable) {
          savedEvidence ??= await userPromptManager.getCaptureEvidence(prompt.id, directory);
          if (!savedEvidence) {
            host.unavailable = true;
            log("Auto-capture skipped: session context unavailable; prompt retained", {
              phase,
              outcome: "skipped",
              reason: "session_not_found",
              promptId: prompt.id,
              sessionID,
              ...(missingError
                ? serializeError(missingError)
                : { error: "Session.NotFoundError", name: "Session.NotFoundError" }),
            });
            return;
          }
          context = buildEvidenceContext(prompt, savedEvidence);
        }

        if (!context) {
          return;
        }

        phase = "summary";
        let summaryResult: { summary: string; type: string; tags: string[] } | null;
        try {
          summaryResult = await generateSummary(
            ctx,
            context,
            sessionID,
            directory,
            prompt.content,
            prompt
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`Summary generation failed: ${message}`, { cause: error });
        }

        if (!summaryResult || summaryResult.type === "skip") {
          log("Auto-capture skipped", {
            promptId: prompt.id,
            sessionID,
            type: summaryResult?.type,
          });
          if (!memoryId) await userPromptManager.deletePrompt(prompt.id);
          claimedPromptId = null;
          if (answerSize !== undefined) {
            rememberCapture(sessionID, { directory, prompt, memoryId, answerSize });
          }
          return;
        }

        const summaryWithTags =
          summaryResult.tags && summaryResult.tags.length > 0
            ? `${summaryResult.summary}\n\nTags: ${summaryResult.tags.join(", ")}`
            : summaryResult.summary;

        phase = "persist";
        const persistMeta = {
          source: "auto-capture" as const,
          type: summaryResult.type as any,
          tags: summaryResult.tags,
          sessionID,
          promptId: prompt.id,
          captureTimestamp: Date.now(),
          displayName: tags.project.displayName,
          userName: tags.project.userName,
          userEmail: tags.project.userEmail,
          projectPath: tags.project.projectPath,
          projectName: tags.project.projectName,
          gitRepoUrl: tags.project.gitRepoUrl,
        };

        const result = memoryId
          ? await updateCapturedMemory(
              memoryId,
              summaryWithTags,
              summaryResult.type,
              summaryResult.tags || [],
              tags.project.tag,
              persistMeta
            )
          : await persistAutoCaptureMemory(
              ctx,
              directory,
              sessionID,
              prompt,
              summaryWithTags,
              summaryResult.type,
              summaryResult.tags || [],
              tags.project.tag,
              persistMeta
            );

        if (result.success) {
          if (result.action === "skip") {
            lastCaptures.delete(sessionID);
            return;
          }
          if (!memoryId) {
            await userPromptManager.linkMemoryToPrompt(prompt.id, result.id!);
            await userPromptManager.markAsCaptured(prompt.id);
          }
          claimedPromptId = null;
          // update-on-capture may have rewritten the memory of another prompt: leave that one alone.
          if (answerSize !== undefined && (memoryId || result.action !== "update")) {
            rememberCapture(sessionID, { directory, prompt, memoryId: result.id!, answerSize });
          }
          log("Auto-capture memory persisted", {
            promptId: prompt.id,
            sessionID,
            memoryId: result.id,
            action: result.action,
          });

          if (CONFIG.showAutoCaptureToasts) {
            const action = result.action || "add";
            const toastByAction: Record<string, { title: string; message: string }> = {
              add: {
                title: "Memory Captured",
                message: "Project memory saved from conversation",
              },
              update: {
                title: "Memory Updated",
                message: "Similar existing memory was rewritten with current facts",
              },
              supersede: {
                title: "Memory Superseded",
                message: "New memory saved; outdated entry moved to trash",
              },
            };
            const toast = toastByAction[action] ?? toastByAction.add!;
            await ctx.client?.tui
              .showToast({
                body: {
                  title: toast.title,
                  message: toast.message,
                  variant: "success",
                  duration: 3000,
                },
              })
              .catch(() => {});
          }
          return;
        } else {
          throw new Error(`Memory persistence failed: ${result.error || "database write failed"}`);
        }
      } catch (error) {
        host.messages = undefined;
        savedEvidence = null;
        if (!memoryId) await userPromptManager.recordFailedAttempt(prompt.id);

        if (attempt < maxRetries) {
          log(`Auto-capture warning (attempt ${attempt}/${maxRetries})`, {
            phase,
            ...serializeError(error),
          });
          await new Promise((resolve) =>
            setTimeout(resolve, RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1))
          );
        } else {
          throw error;
        }
      }
    }
  } catch (error) {
    const errMsg = serializeError(error).error;
    log(`Auto-capture final error after ${attempt} attempts`, {
      phase,
      ...serializeError(error),
    });
    if (CONFIG.showErrorToasts) {
      const shortReason = errMsg.length > 100 ? errMsg.substring(0, 100) + "..." : errMsg;
      await ctx.client?.tui
        .showToast({
          body: {
            title: "Auto Capture Failed",
            message: shortReason,
            variant: "error",
            duration: 5000,
          },
        })
        .catch(() => {});
    }
  } finally {
    if (claimedPromptId !== null) {
      try {
        await userPromptManager.releaseClaim(claimedPromptId);
      } catch (releaseErr) {
        log(
          `Failed to release captured=2 claim for prompt ${claimedPromptId}: ${
            releaseErr instanceof Error ? releaseErr.message : String(releaseErr)
          }`
        );
      }
    }
  }
}

async function getLatestProjectMemory(containerTag: string): Promise<string | null> {
  try {
    const result = await memoryClient.listMemories(containerTag, 1);
    if (!result.success || result.memories.length === 0) {
      return null;
    }

    const latest = result.memories[0];
    if (!latest) {
      return null;
    }

    const content = sanitizeMemoryContent(latest.summary);

    if (content.length <= 500) {
      return content;
    }

    return content.substring(0, 500) + "...";
  } catch {
    return null;
  }
}
