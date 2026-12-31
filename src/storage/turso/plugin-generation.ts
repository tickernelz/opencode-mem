/**
 * Process-wide handoff between package copies during an OpenCode hot-reload.
 *
 * Module-local Turso leases (#443) correctly isolate each install's connection
 * pool, but the host can activate the new copy before the old one has finished
 * dispose. Without this gate the new copy would open/migrate storage while the
 * previous generation still holds `-shm`/`-tshm`.
 *
 * Uses Symbol.for so every evaluated copy of this file shares one queue.
 */

const PLUGIN_GENERATION_KEY = Symbol.for("opencode-mem.plugin.generation");

type PluginGenerationGate = {
  /** Settles when the previous package copy released storage. */
  previous: Promise<void>;
  /** Resolves `previous` for the next waiter once this copy is done. */
  resolveCurrent: (() => void) | null;
};

function generationGate(): PluginGenerationGate {
  const g = globalThis as typeof globalThis & {
    [PLUGIN_GENERATION_KEY]?: PluginGenerationGate;
  };
  if (!g[PLUGIN_GENERATION_KEY]) {
    g[PLUGIN_GENERATION_KEY] = {
      previous: Promise.resolve(),
      resolveCurrent: null,
    };
  }
  return g[PLUGIN_GENERATION_KEY];
}

/**
 * Wait for any prior package copy to finish closing storage, then become the
 * active generation. Call once when this module's lease goes 0→1.
 */
export async function beginPluginGeneration(timeoutMs = 2_000): Promise<void> {
  const gate = generationGate();
  const waitFor = gate.previous;
  let release!: () => void;
  const slot = new Promise<void>((resolve) => {
    release = resolve;
  });
  gate.previous = slot;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      waitFor,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`Previous plugin generation still owns storage after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
    gate.resolveCurrent = release;
  } catch (error) {
    // Never unlock the current owner. Unlink a tail waiter, or let a queued
    // successor proceed only once our predecessor has actually released.
    if (gate.previous === slot) gate.previous = waitFor;
    else void waitFor.then(release, release);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Signal that this package copy has closed its Turso pool (and related storage). */
export function endPluginGeneration(): void {
  const gate = generationGate();
  const resolve = gate.resolveCurrent;
  gate.resolveCurrent = null;
  resolve?.();
}

/** Test helper: clear the process-wide handoff chain. */
export function resetPluginGenerationForTests(): void {
  const g = globalThis as typeof globalThis & {
    [PLUGIN_GENERATION_KEY]?: PluginGenerationGate;
  };
  g[PLUGIN_GENERATION_KEY] = {
    previous: Promise.resolve(),
    resolveCurrent: null,
  };
}
