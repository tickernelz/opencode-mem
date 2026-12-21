import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { connect } from "@tursodatabase/database";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import { tursoExperimentalFeatures } from "../../storage/turso/connection-manager.js";
import { TursoDb } from "../../storage/turso/turso-db.js";
import {
  currentProcessIdentity,
  parseOwnerRow,
  ownerIsDefinitelyDead,
} from "./learning-lock-identity.js";

export { getProfileLearningBootId, getProfileLearningStarttime } from "./learning-lock-identity.js";

/**
 * Standalone coordination database (`@tursodatabase/database`) inside
 * CONFIG.storagePath. It is deliberately separate from the memory database:
 * every statement here is short and autonomous, and no transaction is ever
 * held across the LLM round trip, so lock traffic cannot block normal memory
 * database work. Left unencrypted even when memory shards use encryption —
 * it only stores ephemeral lock rows.
 */
export const PROFILE_LEARNING_COORDINATION_DB = ".profile-learning-coordination.db";

/** Single logical lock — the table only ever holds this one row. */
const LOCK_NAME = "profile-learning";

/** Bounded wait so a contended coordination DB cannot hang an idle handler. */
const BUSY_TIMEOUT_MS = 5_000;

function coordinationDbPath(): string {
  return resolve(CONFIG.storagePath || "", PROFILE_LEARNING_COORDINATION_DB);
}

/**
 * Opens the coordination database, guarantees the lock table exists, runs the
 * callback, and always closes the handle. One handle per operation; nothing is
 * cached across the LLM round trip.
 */
async function withCoordinationDb<T>(fn: (db: TursoDb) => Promise<T>): Promise<T> {
  const dbPath = coordinationDbPath();
  try {
    mkdirSync(dirname(dbPath), { recursive: true });
  } catch {
    // Already exists, or the statements below will fail loudly on their own.
  }
  // No at-rest encryption: lock rows are ephemeral and must stay openable even
  // when memory-shard encryption is enabled or the key rotates.
  const native = await connect(dbPath, {
    experimental: tursoExperimentalFeatures(),
  });
  const db = new TursoDb(native);
  try {
    await db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    await db.run(`CREATE TABLE IF NOT EXISTS profile_learning_lock (
      name TEXT PRIMARY KEY,
      owner_token TEXT NOT NULL,
      pid INTEGER NOT NULL,
      boot_id TEXT,
      starttime TEXT,
      acquired_at INTEGER NOT NULL
    )`);
    return await fn(db);
  } finally {
    await db.close();
  }
}

const LOCK_OPEN_ERROR_RE =
  /File is locked by another process|already open|Locking error|busy|SQLITE_BUSY/i;

function isCoordinationLockError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return LOCK_OPEN_ERROR_RE.test(message);
}

/** Retry briefly when another process still owns the coordination file. */
async function withCoordinationDbRetry<T>(fn: (db: TursoDb) => Promise<T>): Promise<T> {
  const attempts = 8;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await withCoordinationDb(fn);
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1 || !isCoordinationLockError(error)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 15 + attempt * 25));
    }
  }
  throw lastError;
}

function releaseFn(ownerToken: string): () => Promise<void> {
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      await withCoordinationDbRetry(async (db) => {
        await db.run(`DELETE FROM profile_learning_lock WHERE name = ? AND owner_token = ?`, [
          LOCK_NAME,
          ownerToken,
        ]);
      });
    } catch (error) {
      // The owner row survives; after this process exits another process can
      // reclaim it via the dead-owner CAS path. Never throw out of release.
      log("profile-learning lock: release failed; row will be reclaimed after exit", {
        error: String(error),
      });
    }
  };
}

/**
 * Test-only interleaving hooks for the CAS race fixture. Enabled only when
 * PLL_CAS_HOOKS=1 so production acquires never pay for this path.
 */
async function casTestHooks(
  phase: "select" | "update",
  row?: Record<string, unknown> | null
): Promise<void> {
  if (process.env.PLL_CAS_HOOKS !== "1") return;
  const storage = process.env.PLL_STORAGE;
  const label = process.env.PLL_LABEL ?? "x";
  if (!storage) return;

  const { existsSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const barrier = (name: string) => join(storage, `hs.${name}`);
  const waitFile = async (path: string) => {
    const deadline = Date.now() + 30_000;
    while (!existsSync(path)) {
      if (Date.now() > deadline) throw new Error(`barrier timeout: ${path}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  if (phase === "select") {
    const token = row ? String(row["owner_token"] ?? "none") : "none";
    writeFileSync(barrier(`token.${label}`), token);
    return;
  }

  writeFileSync(barrier(`seen.${label}`), "ready");
  await waitFile(barrier("go.update"));
}

/**
 * Serializes profile learning across every process sharing this storage path.
 *
 * Ownership is a single row in a standalone SQLite coordination database:
 *  - acquiring is one `INSERT ... ON CONFLICT DO NOTHING` (rowsAffected 1 wins);
 *  - a conflicting row is only taken over with a conditional
 *    `UPDATE ... WHERE owner_token = <old token>` (CAS) when the recorded
 *    owner is provably dead or its original process identity is gone;
 *  - release is `DELETE ... WHERE owner_token = <token>`, so a stale release
 *    from a previous owner (even with a reused PID) can never drop someone
 *    else's lock.
 *
 * Returns a release function, or null when another process holds the lock or
 * the coordination state cannot be trusted (fail-closed) — in both cases the
 * caller must skip this round rather than wait, because the next idle event
 * retries.
 *
 * Service wiring note: this function is async and must be `await`ed by the
 * caller, with the in-process `isLearningRunning` guard set before the first
 * `await`.
 */
export async function tryAcquireProfileLearningLock(
  directory: string
): Promise<(() => Promise<void>) | null> {
  const identity = currentProcessIdentity();
  const ownerToken = randomUUID();

  try {
    type AcquireDecision =
      | { kind: "acquired" }
      | { kind: "skip" }
      | { kind: "cas"; oldToken: string; previousPid: number };

    const decision = await withCoordinationDbRetry(async (db): Promise<AcquireDecision> => {
      const inserted = await db.run(
        `INSERT INTO profile_learning_lock
                (name, owner_token, pid, boot_id, starttime, acquired_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (name) DO NOTHING`,
        [LOCK_NAME, ownerToken, identity.pid, identity.bootId, identity.starttime, Date.now()]
      );
      if (inserted === 1) {
        return { kind: "acquired" };
      }

      const row = await db.get(
        `SELECT owner_token, pid, boot_id, starttime, acquired_at
              FROM profile_learning_lock WHERE name = ?`,
        [LOCK_NAME]
      );
      if (!row) {
        // Released between our failed INSERT and the SELECT. Treat as
        // contention: skip this round, the next idle event retries.
        return { kind: "skip" };
      }

      await casTestHooks("select", row);

      const parsed = parseOwnerRow(row);
      if (!parsed.ok) {
        log("profile-learning lock: malformed coordination record, refusing to acquire", {
          directory,
          reason: parsed.reason,
        });
        return { kind: "skip" };
      }

      if (!ownerIsDefinitelyDead(parsed.owner, identity)) {
        // Live holder, EPERM, or uncertain identity: never reclaim, never
        // guess, and no TTL is allowed to override this.
        return { kind: "skip" };
      }

      return {
        kind: "cas",
        oldToken: parsed.owner.ownerToken,
        previousPid: parsed.owner.pid,
      };
    });

    if (decision.kind === "acquired") {
      return releaseFn(ownerToken);
    }
    if (decision.kind === "skip") {
      return null;
    }

    // Park outside the DB session so cas-race competitors (and Windows
    // single-owner opens) are not blocked by a held coordination handle.
    await casTestHooks("update");

    const claimed = await withCoordinationDbRetry(async (db) =>
      db.run(
        `UPDATE profile_learning_lock
              SET owner_token = ?, pid = ?, boot_id = ?, starttime = ?, acquired_at = ?
              WHERE name = ? AND owner_token = ?`,
        [
          ownerToken,
          identity.pid,
          identity.bootId,
          identity.starttime,
          Date.now(),
          LOCK_NAME,
          decision.oldToken,
        ]
      )
    );
    if (claimed === 1) {
      log("profile-learning lock: reclaimed lock from dead owner", {
        directory,
        previousPid: decision.previousPid,
      });
      return releaseFn(ownerToken);
    }
    // Lost the CAS race to another reclaimer.
    return null;
  } catch (error) {
    log("profile-learning lock: coordination database unavailable, refusing to acquire", {
      directory,
      error: String(error),
    });
    return null;
  }
}

/**
 * Whether a coordination record currently exists. Test/inspection helper; a
 * database error is reported as "not held" but logged.
 */
export async function isProfileLearningLockHeld(): Promise<boolean> {
  try {
    return await withCoordinationDbRetry(async (db) => {
      const row = await db.get(`SELECT 1 AS ok FROM profile_learning_lock WHERE name = ? LIMIT 1`, [
        LOCK_NAME,
      ]);
      return row != null;
    });
  } catch (error) {
    log("profile-learning lock: coordination database unavailable in isProfileLearningLockHeld", {
      error: String(error),
    });
    return false;
  }
}
