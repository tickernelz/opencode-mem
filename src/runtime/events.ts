import type { MemPluginInput } from "../host/mem-host.js";
import { isSessionExecutionTerminal } from "../host/mem-host-client.js";
import { memoryClient } from "../memory/client.js";
import { buildMemoryProvenanceSuffix } from "../memory/memory-provenance.js";
import { getTags } from "../memory/tags.js";
import { performAutoCapture } from "../capture/auto-capture.js";
import { isCaptureEvidenceEvent } from "../capture/capture-evidence-events.js";
import { CaptureEvidenceRecorder } from "../capture/capture-evidence.js";
import { performUserProfileLearning } from "../profile/user-memory-learning.js";
import { isConfigured, CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import { isInternalCaptureSession, resolveSessionAgent, resolveSessionModel } from "./sessions.js";

interface EventDependencies {
  ctx: MemPluginInput;
  canUseStorage: () => Promise<boolean>;
  isDisposed: () => boolean;
  isServerOwner: () => boolean;
  captureEvidence: CaptureEvidenceRecorder;
  cancelPendingIdleCapture: (sessionID: string) => void;
  pluginLifetime: AbortController;
  runCoalescedRefresh: () => Promise<void>;
  idleTimers: Map<string, ReturnType<typeof setTimeout>>;
  autoCaptureIdleDelayMs: () => number;
}
export function createEventHandler({
  ctx,
  canUseStorage,
  isDisposed,
  isServerOwner,
  captureEvidence,
  cancelPendingIdleCapture,
  pluginLifetime,
  runCoalescedRefresh,
  idleTimers,
  autoCaptureIdleDelayMs,
}: EventDependencies) {
  const { directory } = ctx;
  return async (input: { event: { type: string; properties?: any } }) => {
    const event = input.event;
    if (
      (isCaptureEvidenceEvent(event.type) || event.type === "session.compaction.ended") &&
      !(await canUseStorage())
    )
      return;
    if (!isDisposed() && isConfigured() && CONFIG.autoCaptureEnabled) {
      try {
        await captureEvidence.observe(event);
      } catch (error) {
        log("Capture evidence preservation failed", { error: String(error) });
      }
      if (event.type === "session.deleted") {
        const sessionID = event.properties?.sessionID ?? event.properties?.info?.id;
        if (typeof sessionID === "string") {
          // Deletion supersedes a pending idle debounce for the same session.
          cancelPendingIdleCapture(sessionID);
          // Evidence checkpoint is best-effort above; still attempt recovery.
          void performAutoCapture(ctx, sessionID, directory, {
            signal: pluginLifetime.signal,
            preferSavedEvidence: true,
          }).catch((error) => log("Deleted-session capture deferred", { error: String(error) }));
        }
      }
    }

    // Late host provider registration: user-config providers can appear
    // (or disappear) after plugin setup; refresh the connectivity snapshot.
    if (event.type === "provider.updated" || event.type === "model.updated") {
      if (!isDisposed()) runCoalescedRefresh();
      return;
    }

    // V2 execution-terminal events drive auto-capture and profile learning.
    if (isSessionExecutionTerminal(event.type)) {
      if (!isConfigured() || !CONFIG.autoCaptureEnabled) return;
      if (isDisposed()) return;
      const sessionID = event.properties?.sessionID;
      if (!sessionID) return;

      // Transient structured-output sessions must not re-trigger capture/learning
      // (that self-schedules an unbounded idle → LLM → idle loop).
      if (await isInternalCaptureSession(ctx.client, sessionID)) {
        log("Skipping idle processing for internal capture session", { sessionID });
        return;
      }

      // The internal-capture check above awaits: dispose may have run while it
      // was in flight. Never arm post-dispose timers.
      if (isDisposed()) return;

      // Same-session idles debounce into one capture; different sessions
      // each keep their own pending timer (see idleTimers comment above).
      // The debounce window itself is configurable: "autoCaptureIdleDelayMs".
      const existingTimer = idleTimers.get(sessionID);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(async () => {
        try {
          idleTimers.delete(sessionID);
          await performAutoCapture(ctx, sessionID, directory, {
            signal: pluginLifetime.signal,
          });

          // Prompts are shared across projects, but web-server ownership tracks
          // whoever bound the port first and is never handed over while that
          // process stays reachable. Gating learning on it stalls the queue
          // whenever the owner stops seeing sessions, and disables learning
          // outright when the web server is off. Any active instance may learn;
          // performUserProfileLearning holds a cross-process lock internally.
          if (isDisposed()) return;
          await performUserProfileLearning(ctx, directory);

          // Retention cleanup stays owner-only: it is storage-wide maintenance
          // that has no reason to run once per active instance.
          if (isServerOwner()) {
            const { cleanupService } = await import("../memory/cleanup-service.js");
            if (await cleanupService.shouldRunCleanup()) await cleanupService.runCleanup();

            const { dreamingService } = await import("../memory/dreaming-service.js");
            await dreamingService.maybeRun(directory);
          }
        } catch (error) {
          log("Idle processing error", { error: String(error) });
        } finally {
          // Only drop the entry if it is still ours: a newer idle for this
          // session may have re-armed a fresh timer while we ran.
          if (idleTimers.get(sessionID) === timer) idleTimers.delete(sessionID);
        }
      }, autoCaptureIdleDelayMs());
      idleTimers.set(sessionID, timer);
      // Dispose may have cleared the map between the isDisposed() check above
      // and this set; never leave an orphan timer armed after cleanup.
      if (isDisposed()) {
        clearTimeout(timer);
        idleTimers.delete(sessionID);
      }
    }

    if (event.type === "session.compaction.ended") {
      const sessionID = event.properties?.sessionID;
      if (!isConfigured() || !CONFIG.compaction.enabled) return;
      if (!sessionID) return;

      try {
        const tags = getTags(directory);

        const memoriesResult = await memoryClient.searchMemoriesBySessionID(
          sessionID,
          tags.project.tag,
          CONFIG.compaction.memoryLimit
        );

        if (!memoriesResult.success || memoriesResult.results.length === 0) {
          return;
        }

        const memoryContext = formatMemoriesForCompaction(memoriesResult.results);
        const agent = await resolveSessionAgent(ctx.client, sessionID);
        if (!agent) {
          log("Compaction: skipped memory injection because session agent could not be resolved", {
            sessionID,
          });
          return;
        }
        const current = await resolveSessionModel(ctx.client, sessionID);

        await ctx.client.session.prompt({
          path: { id: sessionID },
          body: {
            parts: [
              {
                id: `prt-compaction-${Date.now()}`,
                type: "text",
                text: memoryContext,
                synthetic: true,
              },
            ],
            noReply: true,
            agent,
            ...(current ? { model: current.model } : {}),
            ...(current?.variant ? { variant: current.variant } : {}),
          },
        });

        if (ctx.client?.tui) {
          await ctx.client.tui
            .showToast({
              body: {
                title: "Memory Restored",
                message: `${memoriesResult.results.length} memories injected after compaction`,
                variant: "success",
                duration: 3000,
              },
            })
            .catch(() => {});
        }

        log("Compaction memory injected", {
          sessionID,
          count: memoriesResult.results.length,
          agent: agent ?? null,
          model: current ? `${current.model.providerID}/${current.model.modelID}` : null,
        });
      } catch (error) {
        log("Compaction handler error", { error: String(error) });
      }
    }
  };
}
const EMBEDDED_TAGS_FOOTER_RE = /\n*Tags: ([^\n]*)\s*$/;

function normalizeTagsKey(tags: string[]): string {
  return tags
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
    .sort()
    .join("\0");
}

function stripMatchingEmbeddedTagsFooter(memory: string, tags: string[]): string {
  const match = memory.match(EMBEDDED_TAGS_FOOTER_RE);
  if (!match) {
    return memory;
  }

  const footerValue = match[1];
  if (footerValue === undefined) {
    return memory;
  }

  const embeddedTags = footerValue
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);

  if (normalizeTagsKey(embeddedTags) !== normalizeTagsKey(tags)) {
    return memory;
  }

  return memory.replace(EMBEDDED_TAGS_FOOTER_RE, "");
}

export function formatMemoriesForCompaction(memories: any[]): string {
  let output = `## Restored Session Memory\n\n`;

  memories.forEach((m, i) => {
    const tags = Array.isArray(m.tags) ? m.tags : [];
    const body =
      tags.length > 0 ? stripMatchingEmbeddedTagsFooter(m.memory ?? "", tags) : (m.memory ?? "");

    output += `### Memory ${i + 1}${buildMemoryProvenanceSuffix(m)}\n`;
    output += `${body}\n\n`;
    if (tags.length > 0) {
      output += `Tags: ${tags.join(", ")}\n\n`;
    }
  });

  return output;
}
