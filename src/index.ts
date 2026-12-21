import type { MemPart, MemPluginInput } from "./host/mem-host.js";
import { isSessionExecutionTerminal } from "./host/mem-host-client.js";

import { memoryClient } from "./memory/client.js";
import { formatContextForPrompt } from "./memory/context.js";
import { loadRecallMemoriesForSession } from "./memory/memory-recall.js";
import { buildRecallQuery } from "./memory/recall-query.js";
import { buildMemoryProvenanceSuffix } from "./memory/memory-provenance.js";
import { getTags } from "./memory/tags.js";
import { stripPrivateContent, isFullyPrivate, sanitizeMemoryContent } from "./memory/privacy.js";
import { awaitCaptureDrain, performAutoCapture } from "./capture/auto-capture.js";
import { isCaptureEvidenceEvent } from "./capture/capture-evidence-events.js";
import { CaptureEvidenceRecorder } from "./capture/capture-evidence.js";
import { performUserProfileLearning } from "./profile/user-memory-learning.js";
import { userPromptManager } from "./profile/user-prompt/user-prompt-manager.js";
import { startWebServer, WebServer } from "./server/web-server.js";
import type { ProviderDirectoryEntry } from "./server/api-handlers.js";
import { ensureTursoReady } from "./storage/turso/ready.js";
import { tursoConnectionManager } from "./storage/turso/connection-manager.js";
import { claimPluginTurso } from "./storage/turso/plugin-refs.js";
import { waitForExclusiveStorageAccess } from "./storage/turso/storage-handoff.js";
import { WebAuth } from "./server/web-auth.js";

import { isConfigured, CONFIG, initConfig } from "./config.js";
import { log } from "./shared/logger.js";
import type { MemoryType } from "./types/index.js";
import { getLanguageName } from "./shared/language-detector.js";
import { filterInjectedParts } from "./capture/injected-prompt-filter.js";
import type { MemoryScope } from "./memory/client.js";
import { getHostClientConfig } from "./ai/opencode-host-config.js";
import { loadOpencodeProvider } from "./ai/opencode-provider-loader.js";
import {
  isInternalStructuredSession,
  rememberSessionModel,
  STRUCTURED_OUTPUT_AGENT,
  STRUCTURED_OUTPUT_MAX_STEPS,
  STRUCTURED_OUTPUT_TOOLS,
} from "./ai/opencode-provider.js";

import {
  INTERNAL_CAPTURE_SESSION_TITLE,
  isInternalCaptureSessionTitle,
  isTrackedInternalCaptureSession,
} from "./ai/internal-capture-sessions.js";
import { notifyAutoCaptureProviderStatus } from "./capture/auto-capture-config-status.js";

export { INTERNAL_CAPTURE_SESSION_TITLE, isInternalCaptureSessionTitle };
export {
  buildAutoCaptureConfigReminderMessage,
  notifyAutoCaptureProviderStatus,
} from "./capture/auto-capture-config-status.js";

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

async function isInternalCaptureSession(client: unknown, sessionID: string): Promise<boolean> {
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

async function isChildSession(client: unknown, sessionID: string): Promise<boolean> {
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

/** Least-privilege agent used only by internal structured-output sessions (issue #189). */
export function applyStructuredOutputAgentConfig(cfg: { agent?: Record<string, unknown> }): void {
  cfg.agent = {
    ...cfg.agent,
    [STRUCTURED_OUTPUT_AGENT]: {
      description: "Internal least-privilege agent for opencode-mem structured output",
      mode: "subagent",
      // OpenCode reads `steps` at runtime; SDK AgentConfig also documents maxSteps.
      steps: STRUCTURED_OUTPUT_MAX_STEPS,
      maxSteps: STRUCTURED_OUTPUT_MAX_STEPS,
      tools: STRUCTURED_OUTPUT_TOOLS,
      permission: {
        "*": "deny",
        StructuredOutput: "allow",
      },
      // OpenCode maps format:json_schema to tool_choice:"required". Thinking-enabled
      // models (e.g. DeepSeek V4) reject that combo — disable thinking for this
      // internal agent so auto-capture / profile learning can force StructuredOutput (#253).
      options: {
        thinking: { type: "disabled" },
      },
    },
  };
}

/**
 * Force-disable thinking on structured-output chat.params after OpenCode merges
 * model/agent/variant options. A user reasoning variant merges last and can
 * otherwise re-enable thinking (#253).
 */
export function applyStructuredOutputChatParams(
  input: { agent?: unknown },
  output: { options?: Record<string, unknown> } | undefined
): void {
  if (!output || input.agent !== STRUCTURED_OUTPUT_AGENT) return;
  // Mutate in place so host SessionContext.options stays the same object
  // reference the runtime already holds (#253).
  const options = (output.options ??= {});
  options.thinking = { type: "disabled" };
}

export async function configureOpencodeHostTransport(ctx: {
  readonly client: unknown;
  readonly serverUrl?: string | URL;
}): Promise<void> {
  const {
    createV2Client,
    resetHostFetch,
    setHostFetch,
    setV2Client,
    setStructuredOutputTimeoutConfig,
  } = await loadOpencodeProvider();
  resetHostFetch();
  // Configured structured-output timeout (opencodeTimeoutMs): injected here so
  // the lazily-bundled provider module never imports config.js (whose import
  // side effects would leak into subprocess gates and loader bundles).
  setStructuredOutputTimeoutConfig(CONFIG.opencodeTimeoutMs);
  const hostConfig = getHostClientConfig(ctx);
  if (hostConfig.fetch) {
    setHostFetch(hostConfig.fetch);
  } else {
    log("OpenCode host fetch unavailable; falling back to global fetch", {
      clientKeys: hostConfig.clientKeys,
      sdkConfigCount: hostConfig.sdkConfigCount,
    });
  }

  const serverUrl = hostConfig.baseUrl ?? ctx.serverUrl;
  if (serverUrl) {
    setV2Client(
      createV2Client(serverUrl, {
        fetch: hostConfig.fetch,
        headers: hostConfig.headers,
      })
    );
  }
}

/** Host handle passed to {@link startMemoryRuntime}. Same shape as the historical plugin input. */
export type MemoryRuntimeHost = MemPluginInput;

export interface MemoryRuntime {
  storageReady?: Promise<boolean>;
  dispose(): Promise<void>;
  memoryContext: {
    ownsPendingCaptureSession?(sessionID: string): Promise<boolean>;
    enabled(): boolean;
    refreshOnPrompt(): boolean;
    capturePrompt(
      input: { sessionID: string },
      output: { message: { id: string }; parts: MemPart[] }
    ): Promise<boolean>;
    load(sessionID: string): Promise<string>;
  };
  handleEvent(input: { event: { type: string; properties?: any } }): Promise<void>;
  executeMemoryTool(args: any, toolContext: any): Promise<any>;
  handleChatParams(input: any, output?: any): Promise<void>;
}

export function memoryToolDescription(): string {
  return `Manage and query project memory (MATCH USER LANGUAGE: ${getLanguageName(CONFIG.autoCaptureLanguage || "en")}). Use 'search' with technical keywords/tags, 'add' to store knowledge, 'profile' for preferences. Use migrate/list-shards/export/import when a project directory moves. Search/list scope: project or all-projects.`;
}

export async function startMemoryRuntime(ctx: MemoryRuntimeHost): Promise<MemoryRuntime> {
  const { directory } = ctx;
  initConfig(directory);
  notifyAutoCaptureProviderStatus(ctx.client);
  const { startAutoUpdate } = await import("./shared/auto-update.js");
  startAutoUpdate(ctx, CONFIG.autoUpdate);
  const tags = getTags(directory);
  let webServer: WebServer | null = null;
  // One idle debounce timer per session: a new idle for the same session resets
  // its own timer, but must never cancel another session's pending capture
  // (starving a finished session's summary forever once no further idle
  // events arrive).
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Idle delay is configurable ("autoCaptureIdleDelayMs"). The literal fallback
  // keeps a CONFIG object without the key (older config files, partially mocked
  // CONFIG in tests) on the historical 10 s debounce instead of firing at once.
  const AUTO_CAPTURE_IDLE_DELAY_FALLBACK_MS = 10_000;
  const autoCaptureIdleDelayMs = (): number => {
    const configured = CONFIG.autoCaptureIdleDelayMs;
    return typeof configured === "number" && Number.isFinite(configured)
      ? configured
      : AUTO_CAPTURE_IDLE_DELAY_FALLBACK_MS;
  };
  // A pending idle timer means "this session stopped producing work". When the
  // user returns to that session the summary is not urgent: drop the pending
  // run and let the next execution-terminal event re-arm the idle delay, so an
  // actively worked session never spends model time on a mid-work summary.
  // Nothing is lost — the prompts stay pending and the next capture (or the
  // startup recovery sweep) covers them. session.deleted uses the same helper
  // before capturing immediately.
  const cancelPendingIdleCapture = (sessionID: string | undefined, reason?: string): void => {
    if (!sessionID) return;
    const pendingIdle = idleTimers.get(sessionID);
    if (!pendingIdle) return;
    clearTimeout(pendingIdle);
    idleTimers.delete(sessionID);
    if (reason) log("Deferred pending auto-capture", { sessionID, reason });
  };
  // Aborted on plugin dispose: queued-but-not-started auto-capture jobs are
  // skipped; in-flight work keeps its original (uncancellable) semantics.
  const pluginLifetime = new AbortController();
  let cleanedUp = false;
  const captureEvidence = new CaptureEvidenceRecorder(directory);
  const resumePendingCaptures = async () => {
    if (cleanedUp || !isConfigured() || !CONFIG.autoCaptureEnabled) return;
    try {
      for (const sessionID of await userPromptManager.getPendingCaptureSessions(directory)) {
        if (cleanedUp) break;
        await performAutoCapture(ctx, sessionID, directory, {
          signal: pluginLifetime.signal,
          preferSavedEvidence: true,
        });
      }
    } catch (error) {
      log("Pending capture recovery deferred", { error: String(error) });
    }
  };

  // Lease this module's Turso pool. Several OpenCode sessions share one process
  // and one package evaluation; dispose must not closeAll while siblings live
  // (#443). claimPluginTurso waits for a previous 3.x package copy; the exclusive
  // storage probe also covers a 2.x→3.x hot-reload where the old copy never
  // registered the generation gate.
  await claimPluginTurso();
  await configureOpencodeHostTransport(ctx);

  // Re-reads the provider directory into the connectivity snapshot. On success
  // the snapshot is replaced; on failure the configured opencodeProvider is
  // seeded so structured-output is still attempted. The host registers
  // user-config providers after plugin setup (provider.updated/model.updated),
  // so this runs again on those events and on connectivity-gate misses.
  const refreshConnectedProviders = async (): Promise<void> => {
    try {
      const providerResult = await ctx.client.provider.list();
      if (providerResult.data?.connected) {
        const { setConnectedProviders, setProviderCatalog } = await loadOpencodeProvider();
        setConnectedProviders(providerResult.data.connected);
        setProviderCatalog(
          (providerResult.data.all ?? []).map((provider) => ({
            id: provider.id,
            name: provider.name ?? provider.id,
            models: Object.values(provider.models ?? {}).map((model) => ({
              id: model.id,
              name: model.name ?? model.id,
            })),
          }))
        );
        log("opencode providers connected", {
          list: providerResult.data.connected,
          configured: CONFIG.opencodeProvider || "(not set)",
        });
      } else {
        log("opencode provider list empty or failed", {
          data: JSON.stringify(providerResult.data).substring(0, 100),
        });
      }
    } catch (error) {
      log("Failed to refresh opencode provider state", { error: String(error) });
      // The host provider directory may be unavailable (e.g. a plugin context
      // without `ctx.provider`). Keep the explicitly configured provider
      // connected so structured-output calls are attempted instead of being
      // denied by the connectivity gate; a bad provider id still fails loudly
      // on the call itself and falls back to the external API.
      // Use the loader so we hit the same module instance as ensureProviderConnected.
      if (CONFIG.opencodeProvider) {
        const provider = await loadOpencodeProvider();
        provider.setConnectedProviders?.([CONFIG.opencodeProvider]);
      }
    }
  };

  // Fresh provider directory for the web UI: the module-level snapshot can be
  // empty when the host registers providers after the last event refresh. The
  // V2 host passes its native catalog, because its client only knows which
  // provider ids are connected.
  // Reload through this module's config instance: a dynamic import inside the
  // web handlers can resolve to a second copy of config.js under bundling.
  const reloadConfig = () => initConfig(directory);
  const loadProviderDirectory =
    (ctx as { providerDirectory?: () => Promise<ProviderDirectoryEntry[]> }).providerDirectory ??
    (async (): Promise<ProviderDirectoryEntry[]> => {
      const providerResult = await ctx.client.provider.list();
      const data = (providerResult.data ?? {}) as {
        all?: Array<{
          id: string;
          name?: string;
          models?: Record<string, { id: string; name?: string }>;
        }>;
        connected?: string[];
      };
      const connected = data.connected ?? [];
      return (data.all ?? []).map((provider) => ({
        id: provider.id,
        name: provider.name ?? provider.id,
        connected: connected.includes(provider.id),
        models: Object.values(provider.models ?? {}).map((model) => ({
          id: model.id,
          name: model.name ?? model.id,
        })),
      }));
    });

  // Coalesce refresh triggers into one in-flight pass plus trailing drain.
  // Event handlers and ensureProviderConnected (gate miss) share this path so
  // concurrent list() calls collapse; callers can await the same promise.
  let refreshInFlight: Promise<void> | undefined;
  let refreshQueued = false;
  const runCoalescedRefresh = (): Promise<void> => {
    refreshQueued = true;
    if (refreshInFlight) return refreshInFlight;

    refreshInFlight = (async () => {
      while (refreshQueued && !cleanedUp) {
        refreshQueued = false;
        await refreshConnectedProviders();
        void resumePendingCaptures();
      }
    })().finally(() => {
      refreshInFlight = undefined;
      if (refreshQueued && !cleanedUp) {
        void runCoalescedRefresh();
      }
    });
    return refreshInFlight;
  };

  void runCoalescedRefresh();

  // Gate miss awaits the same coalesced refresh; cleared on dispose so no
  // refresh fires afterwards. Only clear our own refresher identity.
  const { setConnectedProvidersRefresher, clearConnectedProvidersRefresher } =
    await loadOpencodeProvider();
  const providerRefresher = async () => {
    await runCoalescedRefresh();
  };
  setConnectedProvidersRefresher(providerRefresher);
  const clearProviderRefreshWiring = () => {
    clearConnectedProvidersRefresher(providerRefresher);
  };

  function startWebUI() {
    const webAuth = new WebAuth({
      password: CONFIG.webServerAuthPassword,
      username: CONFIG.webServerAuthUsername,
    });
    startWebServer({
      port: CONFIG.webServerPort,
      host: CONFIG.webServerHost,
      enabled: CONFIG.webServerEnabled,
      auth: webAuth,
      apiToken: CONFIG.webServerApiToken,
      projectDirectory: directory,
      loadProviderDirectory,
      reloadConfig,
    })
      .then(async (server) => {
        if (cleanedUp) {
          await server.stop();
          return;
        }
        webServer = server;
        const url = webServer.getUrl();

        webServer.setOnTakeoverCallback(async () => {
          if (ctx.client?.tui) {
            ctx.client.tui
              .showToast({
                body: {
                  title: "Memory Explorer",
                  message: "Took over web server ownership",
                  variant: "success",
                  duration: 3000,
                },
              })
              .catch(() => {});
          }
        });

        webServer.setOnPortsExhaustedCallback(() => {
          if (ctx.client?.tui) {
            ctx.client.tui
              .showToast({
                body: {
                  title: "Memory Explorer",
                  message: `Web UI unavailable: ports ${CONFIG.webServerPort}-${CONFIG.webServerPort + 10} are held by non-responsive processes`,
                  variant: "error",
                  duration: 5000,
                },
              })
              .catch(() => {});
          }
        });

        if (webServer.isServerOwner()) {
          if (ctx.client?.tui) {
            ctx.client.tui
              .showToast({
                body: {
                  title: "Memory Explorer",
                  message: webAuth.isEnabled()
                    ? `Web UI started at ${url} (auth required)`
                    : `Web UI started at ${url}`,
                  variant: "success",
                  duration: 5000,
                },
              })
              .catch(() => {});
          }
        } else {
          if (ctx.client?.tui) {
            ctx.client.tui
              .showToast({
                body: {
                  title: "Memory Explorer",
                  message: `Web UI available at ${url}`,
                  variant: "info",
                  duration: 3000,
                },
              })
              .catch(() => {});
          }
        }
      })
      .catch((error) => {
        log("Web server failed to start", { error: String(error) });

        if (ctx.client?.tui) {
          ctx.client.tui
            .showToast({
              body: {
                title: "Memory Explorer Error",
                message: `Failed to start: ${String(error)}`,
                variant: "error",
                duration: 5000,
              },
            })
            .catch(() => {});
        }
      });
  }

  // Only DB consumers wait for the probe. Provider discovery and host registration
  // must finish even while another process holds the store (#575).
  const initializeStorage = async (): Promise<boolean> => {
    if (isConfigured()) {
      await waitForExclusiveStorageAccess({ signal: pluginLifetime.signal });
      if (cleanedUp) return false;
      // LocalMemoryClient coalesces concurrent warmups and resets on last close.
      try {
        await memoryClient.ensureStorageReady();
      } catch (error) {
        log("Plugin memory warmup failed", { error: String(error) });
      }
      if (cleanedUp) return false;
    }
    let tursoReadyForWeb = !isConfigured();
    if (CONFIG.webServerEnabled && isConfigured()) {
      try {
        await ensureTursoReady();
        tursoReadyForWeb = true;
      } catch (error) {
        log("Turso ready gate failed before web server start", { error: String(error) });
        if (ctx.client?.tui) {
          const { isTursoMultiProcessLockError } =
            await import("./storage/turso/connection-manager.js");
          const lockHeld = isTursoMultiProcessLockError(error);
          const errorText = String(error);
          ctx.client.tui
            .showToast({
              body: {
                title: "Memory Explorer",
                message: lockHeld
                  ? process.platform === "win32"
                    ? "Memory DB locked by another OpenCode session (Windows is single-owner)"
                    : "Memory DB locked by another session — close it or restart all OpenCode windows"
                  : `Database startup failed; web UI not started (${errorText})`,
                variant: "error",
                duration: 10000,
              },
            })
            .catch(() => {});
        }
      }
    }

    if (cleanedUp) return false;
    if (isConfigured() && CONFIG.memoryBackend === "markdown") {
      try {
        if (!tursoReadyForWeb) {
          await ensureTursoReady();
          tursoReadyForWeb = true;
        }
        const { startMarkdownBackend } = await import("./storage/markdown/backend.js");
        if (!cleanedUp) await startMarkdownBackend();
      } catch (mdError) {
        log("Markdown backend failed to start", { error: String(mdError) });
      }
    }

    if (cleanedUp) return false;
    if (CONFIG.webServerEnabled && tursoReadyForWeb) startWebUI();
    void resumePendingCaptures();
    return true;
  };
  const storageReady = initializeStorage().catch((error) => {
    log("Plugin storage handoff failed", { error: String(error) });
    return false;
  });
  const canUseStorage = async () => (await storageReady) && !cleanedUp;

  const cleanupPlugin = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearProviderRefreshWiring();
    pluginLifetime.abort();
    for (const timer of idleTimers.values()) clearTimeout(timer);
    idleTimers.clear();
    // Drain in-flight (and already-queued-before-abort) captures before
    // closing storage: abort only skips not-yet-started jobs.
    try {
      await storageReady;
      await captureEvidence.drain();
      await awaitCaptureDrain();
      try {
        const { stopMarkdownBackend } = await import("./storage/markdown/backend.js");
        stopMarkdownBackend();
      } catch {
        /* ignore */
      }
      if (webServer) await webServer.stop();
    } finally {
      // Always release the Turso lease / generation handoff even if earlier
      // teardown threw — otherwise the next hot-reload waits forever.
      if (memoryClient) await memoryClient.close();
    }
  };

  const shutdownHandler = async (signal: NodeJS.Signals) => {
    try {
      await cleanupPlugin();
    } catch (error) {
      log("Shutdown error", { error: String(error) });
      process.exitCode = 1;
    }
    // Registering listeners disables the runtime's default termination.
    // After cleanup, remove ours and re-raise so the host can exit (#408).
    // Avoid forced process exit here — that crashes onnxruntime-node finalizers (#114).
    process.off("SIGINT", shutdownHandler);
    process.off("SIGTERM", shutdownHandler);
    process.kill(process.pid, signal);
  };

  const beforeExitHandler = () => {
    if (!cleanedUp) {
      void cleanupPlugin();
    }
  };
  const exitHandler = () => {
    // Best-effort sync close when the host exits without SIGINT/SIGTERM.
    if (!cleanedUp) {
      try {
        tursoConnectionManager.closeAllSync();
      } catch {
        // ignore — module may already be torn down
      }
    }
  };

  process.on("SIGINT", shutdownHandler);
  process.on("SIGTERM", shutdownHandler);
  process.on("beforeExit", beforeExitHandler);
  process.on("exit", exitHandler);

  const disposePlugin = async () => {
    process.off("SIGINT", shutdownHandler);
    process.off("SIGTERM", shutdownHandler);
    process.off("beforeExit", beforeExitHandler);
    process.off("exit", exitHandler);
    CHILD_SESSION_LOOKUPS.clear();
    latestAuthoredPrompts.clear();
    await cleanupPlugin();
  };

  // In-memory cache of the most recent authored prompt per session so relevance
  // recall always has the active prompt text even if user-prompts.db lookup
  // returns empty or is mocked independently (#524).
  const latestAuthoredPrompts = new Map<string, string>();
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

  const runtime: MemoryRuntime = {
    dispose: disposePlugin,
    storageReady,
    memoryContext: {
      ownsPendingCaptureSession: async (sessionID: string) =>
        !cleanedUp &&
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

    executeMemoryTool: async (
      args: {
        mode?:
          | "add"
          | "search"
          | "profile"
          | "list"
          | "forget"
          | "help"
          | "migrate"
          | "list-shards"
          | "export"
          | "import";
        content?: string;
        query?: string;
        tags?: string;
        type?: MemoryType;
        memoryId?: string;
        limit?: number;
        scope?: MemoryScope;
        fromPath?: string;
        fromHash?: string;
        outputPath?: string;
        inputPath?: string;
        dryRun?: boolean;
        allowLinkedSource?: boolean;
      },
      _toolContext: any
    ) => {
      if (!isConfigured()) {
        return JSON.stringify({
          success: false,
          error: "Memory system not configured properly.",
        });
      }

      const mode = args.mode || "help";
      const needsEmbedding = !["help", "list-shards", "migrate", "export"].includes(mode);

      if (needsEmbedding) {
        const embeddingInitError = memoryClient.getEmbeddingInitError?.();
        if (embeddingInitError) {
          return JSON.stringify({ success: false, error: embeddingInitError });
        }
      }

      try {
        if (mode !== "help" && !(await canUseStorage())) throw new Error("Storage unavailable");
        if (needsEmbedding) {
          await memoryClient.warmup();
        } else if (mode !== "help") {
          await memoryClient.ensureStorageReady();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return JSON.stringify({
          success: false,
          error: `Memory system failed to initialize: ${message}`,
        });
      }

      const langName = getLanguageName(CONFIG.autoCaptureLanguage || "en");

      try {
        switch (mode) {
          case "help":
            return JSON.stringify({
              success: true,
              message: "Memory System Usage Guide",
              commands: [
                {
                  command: "add",
                  description: `Store new memory (MATCH USER LANGUAGE: ${langName})`,
                  args: ["content", "type?", "tags?"],
                },
                {
                  command: "search",
                  description: `Search memories via keywords (MATCH USER LANGUAGE: ${langName})`,
                  args: ["query"],
                },
                {
                  command: "profile",
                  description:
                    "View user profile or save an explicit preference (provide content to write)",
                  args: ["content?"],
                },
                { command: "list", description: "List recent memories", args: ["limit?"] },
                { command: "forget", description: "Remove memory", args: ["memoryId"] },
                {
                  command: "list-shards",
                  description: "List project memory shards and orphaned path associations",
                  args: [],
                },
                {
                  command: "migrate",
                  description:
                    "Reassociate orphaned project shards after a directory move (target must be empty)",
                  args: ["fromPath?", "fromHash?", "dryRun?", "allowLinkedSource?"],
                },
                {
                  command: "export",
                  description: "Export current project memories to a portable JSON file",
                  args: ["outputPath"],
                },
                {
                  command: "import",
                  description:
                    "Import memories from a portable JSON file (re-embeds; aborts on duplicate ids)",
                  args: ["inputPath", "dryRun?"],
                },
              ],
              tagGuidance: "Use technical keywords for search. Tags rank highest.",
            });

          case "add": {
            if (!args.content) return JSON.stringify({ success: false, error: "content required" });
            const sanitizedContent = stripPrivateContent(args.content);
            if (isFullyPrivate(args.content))
              return JSON.stringify({ success: false, error: "Private content blocked" });
            const tagInfo = tags.project;
            const parsedTags = args.tags
              ? args.tags.split(",").map((t) => sanitizeMemoryContent(t).trim().toLowerCase())
              : undefined;
            const result = await memoryClient.addMemory(sanitizedContent, tagInfo.tag, {
              type: args.type,
              tags: parsedTags,
              displayName: tagInfo.displayName,
              userName: tagInfo.userName,
              userEmail: tagInfo.userEmail,
              projectPath: tagInfo.projectPath,
              projectName: tagInfo.projectName,
              gitRepoUrl: tagInfo.gitRepoUrl,
            });
            return JSON.stringify({
              success: result.success,
              message: result.success ? `Memory added` : result.error,
              id: result.success ? result.id : undefined,
              tags: parsedTags,
            });
          }

          case "search": {
            if (!args.query) return JSON.stringify({ success: false, error: "query required" });
            const searchRes = await memoryClient.searchMemories(
              args.query,
              tags.project.tag,
              args.scope ?? CONFIG.memory.defaultScope
            );
            if (!searchRes.success)
              return JSON.stringify({ success: false, error: searchRes.error });
            return formatSearchResults(args.query, searchRes, args.limit);
          }

          case "profile": {
            if (args.query) {
              return JSON.stringify({
                success: false,
                error:
                  "query is not valid for profile mode. Use content to write a preference or omit all args to read.",
              });
            }

            const { userProfileManager } =
              await import("./profile/user-profile/user-profile-manager.js");
            const { toPublicProfileData } = await import("./profile/user-profile/profile-utils.js");
            const { tryAcquireProfileLearningLock } =
              await import("./profile/user-profile/learning-lock.js");

            const userId = tags.user.userEmail || "unknown";

            // --- WRITE: explicit preference ---
            if (args.content !== undefined) {
              const trimmed = args.content.trim();
              if (!trimmed) {
                return JSON.stringify({ success: false, error: "content must not be blank" });
              }

              if (!tags.user.userEmail) {
                return JSON.stringify({
                  success: false,
                  error:
                    "Cannot save profile preference because no user email could be resolved. Configure userEmailOverride or git user.email.",
                });
              }

              const sanitizedContent = stripPrivateContent(trimmed);
              const hasNonPrivateContent =
                sanitizedContent.replace(/\[REDACTED\]/g, "").trim().length > 0;

              if (isFullyPrivate(trimmed) || !hasNonPrivateContent) {
                return JSON.stringify({ success: false, error: "Private content blocked" });
              }

              // Hold the same non-reentrant learning lock as performUserProfileLearning
              // so mergeProfileData's cold-buffer round cannot race learning. Do not
              // acquire inside mergeProfileData — learning already holds this lock.
              const releaseProfileWriteLock = await tryAcquireProfileLearningLock(directory);
              if (!releaseProfileWriteLock) {
                return JSON.stringify({
                  success: false,
                  error:
                    "Profile preference save is temporarily unavailable because profile learning holds the lock. Retry shortly.",
                });
              }

              try {
                const newPreference = {
                  category: "explicit",
                  description: sanitizedContent,
                  confidence: 1.0,
                  frequency: 1,
                  evidence: ["manual-write"],
                  lastSeen: Date.now(),
                };

                const existingProfile = await userProfileManager.getActiveProfile(userId);

                if (existingProfile) {
                  const existingData = JSON.parse(existingProfile.profileData);
                  const mergedData = await userProfileManager.mergeProfileData(
                    existingData,
                    {
                      preferences: [newPreference],
                    },
                    undefined,
                    existingProfile.id,
                    directory
                  );
                  await userProfileManager.updateProfile(
                    existingProfile.id,
                    mergedData,
                    0,
                    `Explicit preference added: ${sanitizedContent.slice(0, 80)}`
                  );
                  return JSON.stringify({
                    success: true,
                    message: "Preference saved to profile",
                  });
                }

                await userProfileManager.createProfile(
                  userId,
                  tags.user.displayName || userId,
                  tags.user.userName || userId,
                  tags.user.userEmail || userId,
                  { preferences: [newPreference], patterns: [], workflows: [] },
                  0
                );
                return JSON.stringify({
                  success: true,
                  message: "Profile created with preference",
                });
              } finally {
                await releaseProfileWriteLock();
              }
            }

            // --- READ: no content provided ---
            const profile = await userProfileManager.getActiveProfile(userId);
            if (!profile) return JSON.stringify({ success: true, profile: null });
            const pData = toPublicProfileData(JSON.parse(profile.profileData));
            return JSON.stringify({
              success: true,
              profile: {
                ...pData,
                version: profile.version,
                lastAnalyzed: profile.lastAnalyzedAt,
              },
            });
          }

          case "list": {
            const listRes = await memoryClient.listMemories(
              tags.project.tag,
              args.limit || 20,
              args.scope ?? CONFIG.memory.defaultScope
            );
            if (!listRes.success) return JSON.stringify({ success: false, error: listRes.error });
            return JSON.stringify({
              success: true,
              count: listRes.memories?.length,
              memories: listRes.memories?.map((m: any) => ({
                id: m.id,
                content: m.summary,
                createdAt: m.createdAt,
              })),
            });
          }

          case "forget": {
            if (!args.memoryId)
              return JSON.stringify({ success: false, error: "memoryId required" });
            const delRes = await memoryClient.deleteMemory(args.memoryId);
            return JSON.stringify({ success: delRes.success, message: `Memory removed` });
          }

          case "list-shards": {
            const listShardsRes = await memoryClient.listShards(directory);
            return JSON.stringify(listShardsRes);
          }

          case "migrate": {
            if (!args.fromPath && !args.fromHash) {
              return JSON.stringify({
                success: false,
                error:
                  "fromPath or fromHash required. Run memory list-shards to discover orphaned shards.",
              });
            }
            const migrateRes = await memoryClient.migrateProjectPath({
              currentDirectory: directory,
              fromPath: args.fromPath,
              fromHash: args.fromHash,
              dryRun: args.dryRun,
              allowLinkedSource: args.allowLinkedSource,
            });
            return JSON.stringify(migrateRes);
          }

          case "export": {
            if (!args.outputPath) {
              return JSON.stringify({ success: false, error: "outputPath required" });
            }
            const exportRes = await memoryClient.exportMemories(directory, args.outputPath);
            return JSON.stringify(exportRes);
          }

          case "import": {
            if (!args.inputPath) {
              return JSON.stringify({ success: false, error: "inputPath required" });
            }
            const importRes = await memoryClient.importMemories(
              directory,
              args.inputPath,
              args.dryRun
            );
            return JSON.stringify(importRes);
          }

          default:
            return JSON.stringify({ success: false, error: `Unknown mode: ${mode}` });
        }
      } catch (error) {
        return JSON.stringify({ success: false, error: String(error) });
      }
    },

    handleEvent: async (input: { event: { type: string; properties?: any } }) => {
      const event = input.event;
      if (
        (isCaptureEvidenceEvent(event.type) || event.type === "session.compaction.ended") &&
        !(await canUseStorage())
      )
        return;
      if (!cleanedUp && isConfigured() && CONFIG.autoCaptureEnabled) {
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
        if (!cleanedUp) runCoalescedRefresh();
        return;
      }

      // V2 execution-terminal events drive auto-capture and profile learning.
      if (isSessionExecutionTerminal(event.type)) {
        if (!isConfigured() || !CONFIG.autoCaptureEnabled) return;
        if (cleanedUp) return;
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
        if (cleanedUp) return;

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
            if (cleanedUp) return;
            await performUserProfileLearning(ctx, directory);

            // Retention cleanup stays owner-only: it is storage-wide maintenance
            // that has no reason to run once per active instance.
            if (webServer?.isServerOwner()) {
              const { cleanupService } = await import("./memory/cleanup-service.js");
              if (await cleanupService.shouldRunCleanup()) await cleanupService.runCleanup();

              const { dreamingService } = await import("./memory/dreaming-service.js");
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
        // Dispose may have cleared the map between the cleanedUp check above
        // and this set; never leave an orphan timer armed after cleanup.
        if (cleanedUp) {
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
            log(
              "Compaction: skipped memory injection because session agent could not be resolved",
              {
                sessionID,
              }
            );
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
    },
  };

  return runtime;
}

function formatSearchResults(query: string, results: any, limit?: number): string {
  const memoryResults = results.results || [];
  return JSON.stringify({
    success: true,
    query,
    count: memoryResults.length,
    results: memoryResults.slice(0, limit || 10).map((r: any) => ({
      id: r.id,
      content: r.memory || r.chunk,
      similarity: Math.round(r.similarity * 100),
    })),
  });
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
