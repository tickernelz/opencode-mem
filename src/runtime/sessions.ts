import { log } from "../shared/logger.js";
import {
  isInternalCaptureSessionTitle,
  isTrackedInternalCaptureSession,
} from "../ai/internal-capture-sessions.js";

export function isStructuredSummaryPromptMessage(userMessage: string): boolean {
  // This is the plugin's own structured-summary or profile-analysis request.
  // Capturing it would create self-referential memories / an infinite learning loop.
  if (userMessage.includes("# User Profile Analysis")) {
    return true;
  }
  return userMessage.includes("Analyze this conversation.") && userMessage.includes('type="skip"');
}

function extractSessionTitle(response: unknown): string | undefined {
  if (!response || typeof response !== "object") return undefined;
  const obj = response as {
    data?: { title?: string };
    title?: string;
  };
  return obj.data?.title ?? obj.title;
}

function unwrapSdkData<T>(response: unknown): T | undefined {
  if (!response || typeof response !== "object") return undefined;
  const obj = response as { data?: T };
  return (obj.data ?? response) as T;
}

/**
 * Resolve the session's active agent so compaction memory injection does not
 * reset OpenCode to the stock "general-purpose" fallback (issue #236).
 *
 * Preference order:
 * 1. session.get().agent (v2 hosts)
 * 2. Latest non-compaction user message agent
 * 3. Latest non-compaction / non-summary assistant mode (v1) or agent (v2)
 */
export async function resolveSessionAgent(
  client: unknown,
  sessionID: string
): Promise<string | undefined> {
  const sessionClient = (
    client as {
      session?: {
        get?: (args: unknown) => Promise<unknown>;
        messages?: (args: unknown) => Promise<unknown>;
      };
    }
  )?.session;

  if (typeof sessionClient?.get === "function") {
    try {
      const session = unwrapSdkData<{ agent?: string }>(
        await sessionClient.get({ path: { id: sessionID } })
      );
      if (typeof session?.agent === "string" && session.agent.trim()) {
        return session.agent.trim();
      }
    } catch (error) {
      log("resolveSessionAgent: session.get failed", { sessionID, error: String(error) });
    }
  }

  if (typeof sessionClient?.messages !== "function") {
    return undefined;
  }

  try {
    const messages = unwrapSdkData<
      Array<{
        info?: {
          role?: string;
          agent?: string;
          mode?: string;
          summary?: boolean;
        };
      }>
    >(await sessionClient.messages({ path: { id: sessionID } }));

    if (!Array.isArray(messages)) return undefined;

    for (let i = messages.length - 1; i >= 0; i--) {
      const info = messages[i]?.info;
      if (!info) continue;

      if (info.role === "user") {
        if (typeof info.agent === "string" && info.agent.trim()) {
          return info.agent.trim();
        }
        continue;
      }

      if (info.role === "assistant") {
        if (info.summary === true || info.mode === "compaction") continue;
        const agent =
          (typeof info.agent === "string" && info.agent.trim()) ||
          (typeof info.mode === "string" && info.mode.trim()) ||
          undefined;
        if (agent) return agent;
      }
    }
  } catch (error) {
    log("resolveSessionAgent: session.messages failed", { sessionID, error: String(error) });
  }

  return undefined;
}

/**
 * Resolve the session's current model (the server-side `session.model`, written by the most
 * recent real user message and left untouched by compaction). Compaction memory injection must
 * pass it explicitly: OpenCode resolves `input.model ?? agent.model ?? session.model`, so when the
 * active agent declares its own model the injected message would otherwise switch the session to
 * that agent's default model and variant.
 */
export async function resolveSessionModel(
  client: unknown,
  sessionID: string
): Promise<{ model: { providerID: string; modelID: string }; variant?: string } | undefined> {
  const sessionClient = (client as { session?: { get?: (args: unknown) => Promise<unknown> } })
    ?.session;
  if (typeof sessionClient?.get !== "function") return undefined;

  try {
    const session = unwrapSdkData<{
      model?: { providerID?: string; id?: string; variant?: string };
    }>(await sessionClient.get({ path: { id: sessionID } }));
    const model = session?.model;
    if (typeof model?.providerID !== "string" || typeof model?.id !== "string") return undefined;
    const variant =
      typeof model.variant === "string" && model.variant && model.variant !== "default"
        ? model.variant
        : undefined;
    return {
      model: { providerID: model.providerID, modelID: model.id },
      ...(variant ? { variant } : {}),
    };
  } catch (error) {
    log("resolveSessionModel: session.get failed", { sessionID, error: String(error) });
    return undefined;
  }
}

export async function isInternalCaptureSession(
  client: unknown,
  sessionID: string
): Promise<boolean> {
  // Fast path: sessions we created ourselves (survives brief post-delete window).
  if (isTrackedInternalCaptureSession(sessionID)) {
    return true;
  }

  const sessionClient = (
    client as {
      session?: {
        get?: (args: unknown) => Promise<unknown>;
      };
    }
  )?.session;

  // Plugin host client uses path-based args (same as session.messages).
  if (typeof sessionClient?.get === "function") {
    try {
      const response = await sessionClient.get({ path: { id: sessionID } });
      const title = extractSessionTitle(response);
      if (isInternalCaptureSessionTitle(title)) {
        return true;
      }
      log("internal capture session check via session.get", {
        sessionID,
        title: title ?? null,
        matched: false,
      });
    } catch (error) {
      log("internal capture session check via session.get failed", {
        sessionID,
        error: String(error),
      });
    }
  } else {
    log("internal capture session check: session.get unavailable", { sessionID });
  }

  return false;
}

/**
 * Bounded per-plugin cache of sessionID → has-parentID lookups. parentID never
 * changes for a session, so each session pays one session.get across all its
 * messages instead of one per message.
 */
const CHILD_SESSION_LOOKUPS: Map<string, boolean> = new Map();
const CHILD_SESSION_LOOKUP_CACHE_LIMIT = 1000;

export function clearChildSessionCache() {
  CHILD_SESSION_LOOKUPS.clear();
}

function extractSessionParentID(response: unknown): string | undefined {
  if (!response || typeof response !== "object") return undefined;
  const obj = response as {
    data?: { parentID?: string };
    parentID?: string;
  };
  const parentID = obj.data?.parentID ?? obj.parentID;
  // Empty string is not a real parent link (OpenCode uses a non-empty id).
  return typeof parentID === "string" && parentID.length > 0 ? parentID : undefined;
}

export async function isChildSession(client: unknown, sessionID: string): Promise<boolean> {
  const cached = CHILD_SESSION_LOOKUPS.get(sessionID);
  if (cached !== undefined) return cached;

  const sessionClient = (
    client as {
      session?: {
        get?: (args: unknown) => Promise<unknown>;
      };
    }
  )?.session;

  if (typeof sessionClient?.get !== "function") {
    // Fail open (capture proceeds) — same behaviour as before this check existed.
    log("child session check: session.get unavailable", { sessionID });
    return false;
  }

  try {
    const hasParent =
      extractSessionParentID(await sessionClient.get({ path: { id: sessionID } })) !== undefined;
    if (CHILD_SESSION_LOOKUPS.size >= CHILD_SESSION_LOOKUP_CACHE_LIMIT) {
      // Insertion-order eviction keeps the map bounded without timers.
      const oldest = CHILD_SESSION_LOOKUPS.keys().next().value;
      if (oldest !== undefined) CHILD_SESSION_LOOKUPS.delete(oldest);
    }
    CHILD_SESSION_LOOKUPS.set(sessionID, hasParent);
    return hasParent;
  } catch (error) {
    // Fail open on lookup failure and do not cache: a transient host error
    // must not permanently misclassify the session.
    log("child session check via session.get failed", { sessionID, error: String(error) });
    return false;
  }
}
