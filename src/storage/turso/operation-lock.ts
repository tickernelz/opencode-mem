import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  type Stats,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";

const OPERATION_LOCK = ".turso-operation.lock";

// Thirty minutes of progress silence is far longer than a local 50-row insert
// batch, shard swap, or individual embedding request. Long migrations heartbeat
// at those boundaries, so total migration duration is not limited by this lease.
export const TURSO_LOCK_STALE_MS = 30 * 60 * 1000;

interface LockState {
  id?: string;
  pid: number;
  timestamp?: string;
  operation?: string;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function lockAgeMs(identity: Stats, state: LockState | null): number | null {
  let timestamp = typeof state?.timestamp === "string" ? Date.parse(state.timestamp) : NaN;
  if (!Number.isFinite(timestamp)) {
    timestamp = identity.mtimeMs;
  }
  return Number.isFinite(timestamp) ? Date.now() - timestamp : null;
}

// File numbers alone can collide on Windows. The lease ID and heartbeat
// are part of the snapshot, including for in-place updates of the same file.
function matchesLock(path: string, identity: Stats, contents: string): boolean {
  const current = statSync(path);
  return (
    current.isFile() &&
    current.dev === identity.dev &&
    current.ino === identity.ino &&
    current.size === identity.size &&
    current.mtimeMs === identity.mtimeMs &&
    readFileSync(path, "utf-8") === contents
  );
}

/** Remove only the file inspected by the caller; cleanup must never throw. */
export function unlinkTursoLockIfUnchanged(
  path: string,
  identity: Stats,
  contents: string
): boolean {
  try {
    if (!matchesLock(path, identity, contents)) return false;
    // The final comparison and unlink are not atomic across processes.
    // The true owner bounds it by aborting at its next progress heartbeat.
    unlinkSync(path);
    return true;
  } catch {
    // Missing or held open (Windows): preserve best-effort cleanup semantics.
    return false;
  }
}

/** Release by acquisition identity, never merely by PID. */
export function releaseTursoLock(path: string, expectedId: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const identity = fstatSync(fd);
    const contents = readFileSync(fd, "utf-8");
    const state = JSON.parse(contents) as LockState | null;
    if (state?.id === expectedId) unlinkTursoLockIfUnchanged(path, identity, contents);
  } catch {
    // Missing, replaced, corrupt, or held open: cleanup must not block writes.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export class TursoLockOwnershipLostError extends Error {
  override name = "TursoLockOwnershipLostError";
}

export function isTursoLockOwnershipLostError(
  error: unknown
): error is TursoLockOwnershipLostError {
  return error instanceof TursoLockOwnershipLostError;
}

/** Shared lease check for both write gating and atomic migration acquisition. */
export function readLiveTursoLock(path: string): LockState | null {
  for (let attempt = 0; attempt < 3; attempt++) {
    let identity: Stats;
    let contents: string;
    try {
      const fd = openSync(path, "r");
      try {
        identity = fstatSync(fd);
        contents = readFileSync(fd, "utf-8");
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("Cannot inspect Turso migration lock; writes are temporarily blocked", {
        cause: error,
      });
    }
    let state: LockState | null = null;
    let reason = "corrupt lock";
    try {
      state = JSON.parse(contents) as LockState | null;
    } catch {
      // Corrupt locks are stale and removed below.
    }
    if (state && Number.isInteger(state.pid) && state.pid > 0) {
      const age = lockAgeMs(identity, state);
      if (isProcessAlive(state.pid)) {
        if (age === null || age <= TURSO_LOCK_STALE_MS) return state;
        reason = "progress heartbeat expired";
      } else {
        reason = "dead PID";
      }
    }
    const ageMs = lockAgeMs(identity, state);
    const removed = unlinkTursoLockIfUnchanged(path, identity, contents);
    const details = {
      path,
      pid: state?.pid ?? null,
      ageMs,
      operation: state?.operation,
      reason,
      removed,
    };
    try {
      log("WARNING: Invalidating stale Turso migration lock", details);
    } catch {
      // Audit even when the log destination is unavailable; logging must not
      // turn an unowned lock into a permanent write outage.
      console.warn("WARNING: Invalidating stale Turso migration lock", details);
    }
    if (removed) return null;
    // Reopen a possible successor. Bound retries on churn or denied cleanup.
  }
  throw new Error("Cannot verify Turso migration lock; writes are temporarily blocked");
}

/** Refresh progress only while this process still owns the lease. */
export function heartbeatTursoLock(path: string, expectedId: string): void {
  let fd: number | undefined;
  try {
    // Open without creating, and update the same file we checked. If another
    // process replaces the path, we must not overwrite its new lease.
    fd = openSync(path, "r+");
    const identity = fstatSync(fd);
    const previous = readFileSync(fd, "utf-8");
    const state = JSON.parse(previous) as LockState | null;
    if (state?.id !== expectedId || !matchesLock(path, identity, previous))
      throw new Error("lock owner changed");
    const updated = JSON.stringify({ ...state, timestamp: new Date().toISOString() });
    // Keep any shortened tail as JSON whitespace rather than leaving a corrupt
    // window between a rewrite and truncate (older locks may be pretty-printed).
    const padding = Math.max(0, Buffer.byteLength(previous) - Buffer.byteLength(updated));
    const contents = Buffer.from(updated + " ".repeat(padding));
    writeSync(fd, contents, 0, contents.length, 0);
    if (!matchesLock(path, fstatSync(fd), contents.toString())) {
      throw new Error("lock file replaced");
    }
  } catch (error) {
    throw new TursoLockOwnershipLostError(
      `Turso migration lock ownership lost at ${path}; aborting migration`,
      {
        cause: error,
      }
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function assertNoTursoMigrationInProgress(): void {
  const path = join(CONFIG.storagePath, OPERATION_LOCK);
  const state = readLiveTursoLock(path);
  if (state) {
    throw new Error(
      `Database migration is in progress${state.operation ? ` (${state.operation})` : ""} ` +
        `in process ${state.pid}; writes are temporarily blocked`
    );
  }
}

export function acquireTursoOperationLock(
  operation: string
): (() => void) & { heartbeat: () => void } {
  assertNoTursoMigrationInProgress();
  const path = join(CONFIG.storagePath, OPERATION_LOCK);
  const id = randomUUID();
  const state: LockState = {
    id,
    pid: process.pid,
    timestamp: new Date().toISOString(),
    operation,
  };
  writeFileSync(path, JSON.stringify(state), { flag: "wx" });

  const release = () => releaseTursoLock(path, id);
  return Object.assign(release, { heartbeat: () => heartbeatTursoLock(path, id) });
}
