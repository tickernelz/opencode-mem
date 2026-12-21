import { existsSync } from "node:fs";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { TursoDb } from "../../src/storage/turso/turso-db.js";
import {
  PROFILE_LEARNING_COORDINATION_DB,
  getProfileLearningBootId,
  getProfileLearningStarttime,
} from "../../src/profile/user-profile/learning-lock.js";
import { tursoExperimentalFeatures } from "../../src/storage/turso/connection-manager.js";

const WORKER = join(import.meta.dir, "../fixtures", "profile-learning-lock-worker.mts");
const LOCAL_BOOT_ID = getProfileLearningBootId();
const LOCAL_START_TIME = getProfileLearningStarttime(process.pid);
const HAS_BOOT_IDENTITY = LOCAL_BOOT_ID !== null;
const HAS_START_IDENTITY = LOCAL_START_TIME !== null;

function barrierPath(dir: string, name: string): string {
  return join(dir, `hs.${name}`);
}

async function waitBarrier(dir: string, name: string, timeoutMs = 30_000): Promise<void> {
  const path = barrierPath(dir, name);
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`barrier timeout: ${path}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

interface WorkerResult {
  exitCode: number | null;
  stderr: string;
  parsed: Record<string, unknown> | null;
}

interface WorkerProc {
  result: Promise<WorkerResult>;
  kill: Bun.Subprocess["kill"];
  exited: Promise<number>;
}

function spawnWorker(
  dir: string,
  mode: string,
  label = "x",
  extraEnv: Record<string, string> = {}
): WorkerProc {
  const proc = Bun.spawn({
    cmd: [process.execPath, WORKER],
    env: {
      ...process.env,
      PLL_STORAGE: dir,
      PLL_MODE: mode,
      PLL_LABEL: label,
      ...(mode === "cas-race" ? { PLL_CAS_HOOKS: "1" } : {}),
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const result = (async (): Promise<WorkerResult> => {
    const stdout = (await new Response(proc.stdout).text()).trim();
    const stderr = (await new Response(proc.stderr).text()).trim();
    const exitCode = await proc.exited;
    let parsed: Record<string, unknown> | null = null;
    const lines = stdout.split("\n").filter((l) => l.trim().length > 0);
    const last = lines[lines.length - 1];
    if (last) {
      try {
        parsed = JSON.parse(last) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    return { exitCode, stderr, parsed };
  })();
  return {
    result,
    kill: (signal = "SIGKILL") => proc.kill(signal),
    exited: proc.exited,
  };
}

async function runProbe(dir: string): Promise<WorkerResult> {
  const worker = spawnWorker(dir, "probe");
  return worker.result;
}

/** Opens the coordination DB directly (fixture setup / assertions). */
async function withDb<T>(dir: string, fn: (db: TursoDb) => Promise<T>): Promise<T> {
  const native = await connect(join(dir, PROFILE_LEARNING_COORDINATION_DB), {
    experimental: tursoExperimentalFeatures(),
  });
  const db = new TursoDb(native);
  try {
    await db.run("PRAGMA busy_timeout = 5000");
    return await fn(db);
  } finally {
    await db.close();
  }
}

interface PlantedOwner {
  ownerToken?: string;
  pid: number;
  bootId?: string | null;
  starttime?: string | null;
  acquiredAt?: number;
}

async function plantOwner(dir: string, owner: PlantedOwner): Promise<void> {
  await withDb(dir, async (db) => {
    await db.run(`CREATE TABLE IF NOT EXISTS profile_learning_lock (
      name TEXT PRIMARY KEY,
      owner_token TEXT NOT NULL,
      pid INTEGER NOT NULL,
      boot_id TEXT,
      starttime TEXT,
      acquired_at INTEGER NOT NULL
    )`);
    await db.run(
      `INSERT OR REPLACE INTO profile_learning_lock
              (name, owner_token, pid, boot_id, starttime, acquired_at)
            VALUES ('profile-learning', ?, ?, ?, ?, ?)`,
      [
        owner.ownerToken ?? "planted-owner-token",
        owner.pid,
        owner.bootId ?? null,
        owner.starttime ?? null,
        owner.acquiredAt ?? Date.now(),
      ]
    );
    // Flush WAL so freshly spawned workers always see the planted row.
    await db.run(`PRAGMA wal_checkpoint(TRUNCATE)`);
  });
}

function readBootId(): string {
  if (!LOCAL_BOOT_ID) {
    throw new Error("no local boot identity on this platform");
  }
  return LOCAL_BOOT_ID;
}

function readStarttime(pid: number): string {
  const starttime = getProfileLearningStarttime(pid);
  if (!starttime) {
    throw new Error(`no starttime identity for pid ${pid} on this platform`);
  }
  return starttime;
}

/**
 * A VALID current-platform starttime that is simply not this process's:
 * numeric ticks on Linux ("1" — a real field-22 value no modern process
 * has), or a real calendar date behind the darwin prefix on Darwin. Kind is
 * always the local one so the same-kind mismatch path is exercised.
 */
function localKindMismatchStarttime(): string {
  if (LOCAL_START_TIME?.startsWith("darwin:")) {
    return "darwin:Sun Nov 16 10:11:12 2025";
  }
  return "1";
}

/**
 * A VALID current-platform starttime for a dead-pid row: same kind as the
 * host's, well-formed, but guaranteed to differ from anything the host
 * could read for a live process (used with pid 4194304, which is above
 * every default pid_max and therefore never alive).
 */
function localKindDeadPidStarttime(): string {
  if (LOCAL_START_TIME?.startsWith("darwin:")) {
    return "darwin:Sun Nov 16 10:11:12 2025";
  }
  return "12345678";
}

async function currentOwnerToken(dir: string): Promise<string | null> {
  return withDb(dir, async (db) => {
    const row = await db.get(
      `SELECT owner_token FROM profile_learning_lock WHERE name = 'profile-learning'`
    );
    return row ? String(row["owner_token"]) : null;
  });
}

export {
  HAS_BOOT_IDENTITY,
  HAS_START_IDENTITY,
  barrierPath,
  waitBarrier,
  spawnWorker,
  runProbe,
  plantOwner,
  readBootId,
  readStarttime,
  localKindMismatchStarttime,
  localKindDeadPidStarttime,
  currentOwnerToken,
};
