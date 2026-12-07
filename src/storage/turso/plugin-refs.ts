/**
 * Lease count for live plugin instances that share this module's Turso pool.
 *
 * OpenCode Desktop hosts several sessions in one process; each session may load
 * its own plugin instance from the same package evaluation. Disposing one must
 * not close the shared Turso pool while siblings from this copy are alive (#443).
 *
 * The counter is module-scoped on purpose. A host hot-reload of a newer package
 * install evaluates a second copy of this module with its own counter and pool.
 * A process-wide Symbol.for lease would let the new copy's retain keep the old
 * copy from closing, leaving stale -shm/-tshm handles mapped while the new
 * engine opens the same paths.
 *
 * Crossing package copies is handled separately by `plugin-generation.ts`: the
 * new copy waits for the previous copy to finish closing storage before the
 * first claim (0→1) proceeds.
 *
 * Kept free of manager imports so `index.ts` can retain without pulling the
 * full Turso lifecycle graph at module load.
 */
import { beginPluginGeneration, endPluginGeneration } from "./plugin-generation.js";

type PluginTursoRefs = { count: number };

const pluginTursoRefsState: PluginTursoRefs = { count: 0 };

/** True after this module copy took the process-wide generation slot. */
let generationHeld = false;

function pluginTursoRefs(): PluginTursoRefs {
  return pluginTursoRefsState;
}

/**
 * Claim a lease, waiting for any previous package copy to release storage when
 * this is the first live instance of the current module evaluation.
 */
export async function claimPluginTurso(): Promise<void> {
  const refs = pluginTursoRefs();
  if (refs.count === 0) {
    await beginPluginGeneration();
    generationHeld = true;
  }
  refs.count += 1;
}

/**
 * Synchronous retain for tests / callers that already waited on the generation
 * gate. Prefer {@link claimPluginTurso} at plugin startup.
 */
export function retainPluginTurso(): void {
  pluginTursoRefs().count += 1;
}

/**
 * Drop one plugin-instance lease.
 * @returns `true` when the caller should close this module's Turso pool
 *   (last live instance, or no retain was recorded — tests / direct close)
 */
export function releasePluginTursoLease(): boolean {
  const refs = pluginTursoRefs();
  if (refs.count > 0) {
    refs.count -= 1;
    return refs.count === 0;
  }
  // No retain recorded (tests calling memoryClient.close() directly) — close.
  return true;
}

/** After the pool is closed, release the process-wide generation handoff. */
export function releasePluginGenerationIfHeld(): void {
  if (!generationHeld) return;
  generationHeld = false;
  endPluginGeneration();
}

/** Current live plugin-instance lease count (test / diagnostics). */
export function pluginTursoRefCount(): number {
  return pluginTursoRefs().count;
}

/** Reset lease count without touching connections (tests). */
export function resetPluginTursoRefsForTests(): void {
  pluginTursoRefs().count = 0;
  generationHeld = false;
}
