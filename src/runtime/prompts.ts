import type { MemPart, MemPluginInput } from "../host/mem-host.js";
import { formatContextForPrompt } from "../memory/context.js";
import { loadRecallMemoriesForSession } from "../memory/memory-recall.js";
import { buildRecallQuery } from "../memory/recall-query.js";
import { getTags } from "../memory/tags.js";
import { sanitizeMemoryContent } from "../memory/privacy.js";
import { userPromptManager } from "../profile/user-prompt/user-prompt-manager.js";
import { isConfigured, CONFIG, initConfig } from "../config.js";
import { log } from "../shared/logger.js";
import { filterInjectedParts } from "../capture/injected-prompt-filter.js";
import { isInternalStructuredSession, rememberSessionModel } from "../ai/opencode-provider.js";
import {
  isInternalCaptureSession,
  isChildSession,
  isStructuredSummaryPromptMessage,
} from "./sessions.js";
import { applyStructuredOutputChatParams } from "./providers.js";

export function createPromptHooks(
  ctx: MemPluginInput,
  tags: ReturnType<typeof getTags>,
  canUseStorage: () => Promise<boolean>,
  isDisposed: () => boolean,
  cancelPendingIdleCapture: (sessionID: string, reason: string) => void,
  latestAuthoredPrompts: Map<string, string>
) {
  const { directory } = ctx;
  const LATEST_AUTHORED_PROMPTS_LIMIT = 1000;

  // Capture remains tied to authored prompts. The V2 context hook can rebuild
  // request context when its in-memory session cache is lost on host/plugin reload.
  const capturePrompt = async (
    sessionID: string,
    messageID: string,
    parts: MemPart[]
  ): Promise<boolean> => {
    initConfig(directory, { onlyIfChanged: true });
    if (!isConfigured() || !CONFIG.chatMessage.enabled) return false;

    const textParts = parts.filter(
      (p): p is MemPart & { type: "text"; text: string } => p.type === "text"
    );

    if (textParts.length === 0) return false;

    // Host- and plugin-injected blocks can arrive in the same parts array as
    // real user input. Recording them would train both
    // auto-capture and profile learning on another plugin's boilerplate.
    const authoredParts = CONFIG.chatMessage.filterInjectedPrompts
      ? filterInjectedParts(textParts, CONFIG.chatMessage.injectionMarkers)
      : textParts;

    if (authoredParts.length === 0) return false;
    const userMessage = authoredParts.map((p) => p.text).join("\n");
    if (!userMessage.trim()) return false;

    if (isStructuredSummaryPromptMessage(userMessage) || isInternalStructuredSession(sessionID)) {
      return false;
    }

    // Orchestrator child sessions (task/subagent) have a parentID; their
    // "user" messages are parent-agent prompts, not human input. Skipping the
    // save keeps them out of auto-capture and profile learning. Like other
    // non-authored turns, a false return also skips memory-context injection
    // for that turn (the V2 prompt hook suppresses it).
    if (!CONFIG.chatMessage.captureChildSessions && (await isChildSession(ctx.client, sessionID))) {
      log("skipping child-session prompt capture", { sessionID });
      return false;
    }

    if (
      !latestAuthoredPrompts.has(sessionID) &&
      latestAuthoredPrompts.size >= LATEST_AUTHORED_PROMPTS_LIMIT
    ) {
      const oldest = latestAuthoredPrompts.keys().next().value;
      if (oldest !== undefined) latestAuthoredPrompts.delete(oldest);
    }
    if (!(await canUseStorage())) return false;
    latestAuthoredPrompts.set(sessionID, sanitizeMemoryContent(userMessage).trim());
    await userPromptManager.savePrompt(sessionID, messageID, directory, userMessage);
    return true;
  };

  const loadMemoryContext = async (sessionID: string): Promise<string> => {
    initConfig(directory, { onlyIfChanged: true });
    const latest = await userPromptManager
      .getLatestPromptTextForSession(sessionID)
      .catch(() => null);
    const queryText = await buildRecallQuery(
      latest ?? latestAuthoredPrompts.get(sessionID) ?? null,
      () => userPromptManager.getPreviousPromptTextsForSession(sessionID),
      CONFIG.chatMessage.injectionMarkers
    );
    const memories = await loadRecallMemoriesForSession(tags.project.tag, sessionID, queryText);

    // Still format an empty project-memory payload so injectProfile can emit
    // <user_profile> on its own (e.g. chatMessage.maxMemories: 0).
    const projectMemories = {
      results: memories.map((m) => ({
        similarity: m.similarity,
        selection: m.selection,
        memory: m.memory,
        id: m.id,
        createdAt: m.createdAt,
        projectName: m.projectName,
      })),
      total: memories.length,
      timing: 0,
    };

    const userId = tags.user.userEmail || null;
    return formatContextForPrompt(userId, projectMemories);
  };

  return {
    memoryContext: {
      ownsPendingCaptureSession: async (sessionID: string) =>
        !isDisposed() &&
        isConfigured() &&
        CONFIG.autoCaptureEnabled &&
        (await canUseStorage()) &&
        userPromptManager.hasPendingCaptureSession(sessionID, directory),
      enabled: () => {
        initConfig(directory, { onlyIfChanged: true });
        return isConfigured() && CONFIG.chatMessage.enabled === true;
      },
      // relevant/both always re-query on each authored turn (issue #460)
      refreshOnPrompt: () => true,
      capturePrompt: async (
        input: { sessionID: string },
        output: { message: { id: string }; parts: MemPart[] }
      ) => {
        // The prompt hook is the "the user is back in this session" signal, so
        // it also opts out of a summary that is still waiting to run. Gated on
        // config because dropping it changes long-standing default behaviour.
        if (CONFIG.autoCaptureIdleResetOnPrompt === true) {
          cancelPendingIdleCapture(input.sessionID, "authored prompt in idle session");
        }
        return capturePrompt(input.sessionID, output.message.id, output.parts);
      },
      load: async (sessionID: string) => {
        initConfig(directory, { onlyIfChanged: true });
        if (
          !isConfigured() ||
          !CONFIG.chatMessage.enabled ||
          isInternalStructuredSession(sessionID) ||
          (await isInternalCaptureSession(ctx.client, sessionID)) ||
          // Same child-session gate as capture: after plugin reload the V2
          // context hook can rehydrate via load() without going through
          // capturePrompt, so skip injection for orchestrator children too.
          (!CONFIG.chatMessage.captureChildSessions &&
            (await isChildSession(ctx.client, sessionID)))
        ) {
          return "";
        }
        if (!(await canUseStorage())) return "";
        return loadMemoryContext(sessionID);
      },
    },
    handleChatParams: async (
      input: {
        agent?: unknown;
        message: { id: string };
        model?: { providerID?: string; id?: string };
      },
      output?: { options?: Record<string, unknown> }
    ) => {
      applyStructuredOutputChatParams(input, output);

      const sessionModel = input?.model;
      if (typeof sessionModel?.providerID === "string" && typeof sessionModel?.id === "string") {
        // Keep the host-resolved model for inherit on idle paths (profile
        // learning, dedup, …). OpenCode v2 no longer writes model.json (#453).
        rememberSessionModel(sessionModel.providerID, sessionModel.id);
      }

      if (!isConfigured() || CONFIG.opencodeModel !== "inherit") return;

      const model = input.model;
      if (typeof model?.providerID !== "string" || typeof model?.id !== "string") return;

      try {
        if (!(await canUseStorage())) return;
        await userPromptManager.setPromptModel(input.message.id, model.providerID, model.id);
      } catch (error) {
        log("chat.params: ERROR", { error: String(error) });
      }
    },
  };
}
