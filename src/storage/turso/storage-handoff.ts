import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import {
  isTursoMultiProcessLockError,
  resolveDatabaseEncryption,
  TURSO_BASE_EXPERIMENTAL_FEATURES,
} from "./connection-manager.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_INTERVAL_MS = 50;

/**
 * Pick a real on-disk DB under storagePath to probe for a live foreign owner.
 * Prefer small auxiliary DBs so the exclusive open is cheap.
 */
function pickProbeDb(storagePath: string): string | undefined {
  for (const name of ["metadata.db", "user-prompts.db", "user-profiles.db", "ai-sessions.db"]) {
    const path = join(storagePath, name);
    if (existsSync(path)) return path;
  }
  for (const dir of ["projects", "users"]) {
    const root = join(storagePath, dir);
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      if (!name.endsWith(".db") || name.includes(".bak") || name.includes(".tmp")) continue;
      return join(root, name);
    }
  }
  return undefined;
}

/**
 * Yield so OpenCode can run the previous plugin's dispose finalizer before this
 * copy opens storage. Same-process file locks do not see the prior generation
 * (v2 and v3 share one process), so the generation gate + this turn is what
 * serialises a hot-reload. Then probe with a non-multiprocess open to wait out
 * a *cross-process* holder (another OpenCode window).
 */
export async function waitForExclusiveStorageAccess(
  options: {
    timeoutMs?: number;
    intervalMs?: number;
    yieldTurns?: number;
    signal?: AbortSignal;
  } = {}
): Promise<void> {
  const yieldTurns = Math.max(0, options.yieldTurns ?? 2);
  for (let i = 0; i < yieldTurns; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  if (options.signal?.aborted) return;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  // Tests often mock CONFIG with isConfigured() true but no storagePath.
  const storagePath = CONFIG.storagePath;
  if (typeof storagePath !== "string" || !storagePath) return;
  const probe = pickProbeDb(storagePath);
  if (!probe) return;

  const encryption = resolveDatabaseEncryption();
  // Intentionally omit multiprocess_wal: a foreign *process* then fails with a
  // lock error. Same-process overlapping opens are not detected this way.
  const opts = {
    experimental: [...TURSO_BASE_EXPERIMENTAL_FEATURES],
    ...(encryption ? { encryption } : {}),
  };

  const deadline = Date.now() + timeoutMs;
  let attempts = 0;
  while (Date.now() <= deadline) {
    if (options.signal?.aborted) return;
    attempts += 1;
    try {
      const db = await connect(probe, opts);
      try {
        await db.all("SELECT 1");
      } finally {
        await db.close();
      }
      if (attempts > 1) {
        log("Prior storage owner released; continuing plugin startup", {
          probe,
          attempts,
        });
      }
      return;
    } catch (error) {
      if (!isTursoMultiProcessLockError(error)) {
        // Corrupt / encryption / missing-driver: do not stall startup on those.
        return;
      }
      if (Date.now() + intervalMs > deadline) break;
      await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  log("Timed out waiting for exclusive storage access; continuing anyway", {
    probe,
    timeoutMs,
    attempts,
  });
}
