import type { Plugin } from "@opencode/plugin/promise/plugin";
import { log } from "../shared/logger.js";

/**
 * OpenCode 2.5 hosts every directory as its own location in one process, and it
 * loads this plugin once per location.
 *
 * The memory runtime opens process-wide resources (Turso pools, the embedding
 * model, the web server) while it starts. Importing it at module scope therefore
 * makes a second location block inside its import, before `setup` is reached, and
 * the location ends up with no plugins at all: configured providers never
 * register and every model shows as unavailable. Keep the entrypoint light and
 * load the runtime inside `setup`, where a slow step can be bounded.
 *
 * A bounded setup also keeps the rest of the location usable when the runtime
 * cannot start (another location still holds storage, a lock is stuck, ...).
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  disposeLate?: (value: T) => Promise<void>
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`opencode-mem: ${label} timed out after ${ms}ms`));
      // A timeout does not cancel startup. The host won't receive its finalizer.
      if (disposeLate) {
        void promise
          .then(disposeLate, () => {})
          .catch((error) => {
            log("Late plugin cleanup failed", { label, error: String(error) });
          });
      }
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const memoryPlugin: Plugin = {
  id: "opencode-mem",
  async setup(ctx) {
    try {
      const [
        { startMemoryRuntime },
        { CONFIG },
        { loadOpencodeProvider },
        { registerMemoryPlugin },
        { attachBackupScheduler },
        { createMemHostClient },
        { MemToast },
      ] = await withTimeout(
        Promise.all([
          import("../index.js"),
          import("../config.js"),
          import("../ai/opencode-provider-loader.js"),
          import("./adapter.js"),
          import("./backup.js"),
          import("./mem-host-client.js"),
          import("./toast-rpc.js"),
        ]),
        20_000,
        "runtime imports"
      );

      // Server Context has no ui.toast; bridge toast intents to the ./tui companion.
      const toastRpc = await withTimeout(ctx.rpc.register(MemToast, {}), 20_000, "rpc.register");
      const client = createMemHostClient(ctx, toastRpc);

      // Register the host client before startMemoryRuntime so early async work
      // (provider refresh, pending captures) never hits "v2 client not initialized".
      const { setV2Client, setStructuredOutputTimeoutConfig } = await withTimeout(
        loadOpencodeProvider(),
        20_000,
        "loadOpencodeProvider"
      );
      setV2Client(client);
      setStructuredOutputTimeoutConfig(CONFIG.opencodeTimeoutMs);

      const runtime = await withTimeout(
        startMemoryRuntime({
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
        }),
        60_000,
        "startMemoryRuntime",
        (lateRuntime) => lateRuntime.dispose()
      );

      const registration = registerMemoryPlugin(ctx, runtime).catch(async (error) => {
        await runtime.dispose();
        throw error;
      });
      const dispose = await withTimeout(registration, 30_000, "registerMemoryPlugin", (dispose) =>
        dispose()
      );
      const detachBackup = attachBackupScheduler(runtime.storageReady);
      return async () => {
        detachBackup();
        // dispose() waits for in-flight captures, but the host can exit before they finish.
        try {
          await client.session.deleteGenerated();
        } finally {
          await dispose();
        }
      };
    } catch (error) {
      // Memory is optional: keep the rest of the location's plugins (and its
      // configured providers) loading even when this location cannot host it.
      log("opencode-mem setup skipped for this location", {
        directory: ctx.location.directory,
        error: String(error),
      });
      return;
    }
  },
};

export default memoryPlugin;
