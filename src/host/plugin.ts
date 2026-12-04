import type { Plugin } from "@opencode/plugin/promise/plugin";
import { startMemoryRuntime } from "../index.js";
import { CONFIG } from "../config.js";
import { loadOpencodeProvider } from "../ai/opencode-provider-loader.js";
import { registerMemoryPlugin } from "./adapter.js";
import { createMemHostClient } from "./mem-host-client.js";
import { MemToast } from "./toast-rpc.js";

const memoryPlugin: Plugin = {
  id: "opencode-mem",
  async setup(ctx) {
    // Server Context has no ui.toast; bridge toast intents to the ./tui companion.
    const toastRpc = await ctx.rpc.register(MemToast, {});
    const client = createMemHostClient(ctx, toastRpc);

    // Register the host client before startMemoryRuntime so early async work
    // (provider refresh, pending captures) never hits "v2 client not initialized".
    const { setV2Client, setStructuredOutputTimeoutConfig } = await loadOpencodeProvider();
    setV2Client(client);
    setStructuredOutputTimeoutConfig(CONFIG.opencodeTimeoutMs);

    const runtime = await startMemoryRuntime({
      client,
      directory: ctx.location.directory,
      worktree: ctx.location.project.directory,
      project: ctx.location.project,
      serverUrl: undefined,
      // The v2 client only exposes connected provider ids, so the web UI builds
      // its picker straight from the native provider/model directories.
      providerDirectory: async () => {
        const [providers, models] = await Promise.all([ctx.provider.list(), ctx.model.list()]);
        const connected = new Set(
          providers.data
            .filter(
              (provider) => provider.activation === "auto" || provider.activation === "enabled"
            )
            .map((provider) => provider.id)
        );
        return providers.data.map((provider) => ({
          id: provider.id,
          name: provider.name ?? provider.id,
          connected: connected.has(provider.id),
          models: models.data
            .filter((model) => model.providerID === provider.id)
            .map((model) => ({ id: model.modelID, name: model.name ?? model.modelID })),
        }));
      },
    });

    return registerMemoryPlugin(ctx, runtime);
  },
};

export default memoryPlugin;
