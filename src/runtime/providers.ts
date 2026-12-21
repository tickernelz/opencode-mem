import type { MemPluginInput } from "../host/mem-host.js";
import type { ProviderDirectoryEntry } from "../server/api-handlers.js";
import { CONFIG, initConfig } from "../config.js";
import { log } from "../shared/logger.js";
import { getHostClientConfig } from "../ai/opencode-host-config.js";
import { loadOpencodeProvider } from "../ai/opencode-provider-loader.js";
import {
  STRUCTURED_OUTPUT_AGENT,
  STRUCTURED_OUTPUT_MAX_STEPS,
  STRUCTURED_OUTPUT_TOOLS,
} from "../ai/opencode-provider.js";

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

export async function connectProviders(
  ctx: MemPluginInput,
  isDisposed: () => boolean,
  resumePendingCaptures: () => Promise<void>
) {
  const { directory } = ctx;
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
      try {
        while (refreshQueued && !isDisposed()) {
          refreshQueued = false;
          await refreshConnectedProviders();
          void resumePendingCaptures();
        }
      } finally {
        // Clear in the same turn as the last queue check. A separate .finally()
        // lets a new miss join an already completed refresh.
        refreshInFlight = undefined;
      }
    })();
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

  return { reloadConfig, loadProviderDirectory, runCoalescedRefresh, clearProviderRefreshWiring };
}
