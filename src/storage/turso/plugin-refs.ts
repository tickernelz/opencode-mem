/**
 * Lease count for live plugin instances that share this install's Turso pool.
 *
 * OpenCode 2.5 hosts every directory as its own location in one process. Each
 * location evaluates this package again (plugin `setup` runs per location), so a
 * module-scoped counter starts at 0 in every copy and every location believes it
 * is the first one. `claimPluginTurso` would then wait on the previous copy's
 * generation gate, which only resolves when that other location disposes — for
 * an open window, never.
 *
 * The lease therefore lives on `globalThis`, keyed by this package's entry URL:
 * locations of the same install share one counter, while a hot-reloaded or newly
 * installed copy (different path) still gets its own lease and waits for the old
 * generation through `plugin-generation.ts`.
 *
 * Kept free of manager imports so `index.ts` can retain without pulling the full
 * Turso lifecycle graph at module load.
 */
import { beginPluginGeneration, endPluginGeneration } from "./plugin-generation.js";

type PluginTursoLease = { count: number; generationHeld: boolean; pending?: Promise<void> };

const LEASES_KEY = Symbol.for("opencode-mem.plugin.leases");

function leaseMap(): Map<string, PluginTursoLease> {
  const host = globalThis as typeof globalThis & {
    [LEASES_KEY]?: Map<string, PluginTursoLease>;
  };
  if (!host[LEASES_KEY]) host[LEASES_KEY] = new Map();
  return host[LEASES_KEY];
}

/** This package copy's identity: one install shares one lease. */
function leaseKey(): string {
  return import.meta.url;
}

function lease(): PluginTursoLease {
  const map = leaseMap();
  const key = leaseKey();
  const existing = map.get(key);
  if (existing) return existing;
  const created: PluginTursoLease = { count: 0, generationHeld: false };
  map.set(key, created);
  return created;
}

/**
 * Claim a lease, waiting for any previous package copy to release storage when
 * this is the first live instance of this install.
 */
export async function claimPluginTurso(timeoutMs?: number): Promise<void> {
  const current = lease();
  if (current.count === 0) {
    // A second location must join the first wait, not queue behind its own install.
    current.pending ??= beginPluginGeneration(timeoutMs);
    try {
      await current.pending;
      current.generationHeld = true;
    } finally {
      delete current.pending;
    }
  }
  current.count += 1;
}

/** Synchronous retain for tests / callers that already waited on the generation gate. */
export function retainPluginTurso(): void {
  lease().count += 1;
}

/**
 * Drop one plugin-instance lease.
 * @returns `true` when the caller should close this install's Turso pool
 *   (last live instance, or no retain was recorded — tests / direct close)
 */
export function releasePluginTursoLease(): boolean {
  const current = lease();
  if (current.count > 0) {
    current.count -= 1;
    return current.count === 0;
  }
  // No retain recorded (tests calling memoryClient.close() directly) — close.
  return true;
}

/** After the pool is closed, release the process-wide generation handoff. */
export function releasePluginGenerationIfHeld(): void {
  const current = lease();
  if (!current.generationHeld) return;
  current.generationHeld = false;
  endPluginGeneration();
}

/** Current live plugin-instance lease count (test / diagnostics). */
export function pluginTursoRefCount(): number {
  return lease().count;
}

/** Reset lease count without touching connections (tests). */
export function resetPluginTursoRefsForTests(): void {
  leaseMap().delete(leaseKey());
}
