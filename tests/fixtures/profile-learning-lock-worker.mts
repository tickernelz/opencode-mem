/**
 * Cross-process worker for tests/profile-learning-lock.test.ts.
 *
 * Runs in a real separate process with CONFIG.storagePath mocked to a temp
 * directory, so it never touches the real memory database. All coordination
 * with the test parent uses explicit barrier files under the storage dir —
 * never sleeps — and every wait is bounded so a broken handshake fails fast
 * instead of hanging the suite.
 *
 * Env contract:
 *   PLL_STORAGE  temp storage path (also hosts the coordination DB + barriers)
 *   PLL_MODE     one of the modes below
 *
 * Modes:
 *   hold          acquire; signal hs.acquired; wait hs.release; release;
 *                 report held-before/after-release
 *   try           wait hs.acquired (winner confirmed holding), attempt acquire,
 *                 release immediately if won, report outcome
 *   hold-forever  acquire; signal hs.acquired; wait until killed (SIGKILL test)
 *   probe         single acquire attempt (live/EPERM/backdated/reuse/malformed/
 *                 db-error scenarios); release if acquired
 *   proc-probe    plant owner with pid whose /proc is absent (2^22), then
 *                 force kill(0) outcome via PLL_FORCE_KILL env (EPERM|OK|ESRCH);
 *                 report acquire result. EPERM injected by stubbing
 *                 process.kill in-process — NOT by relying on PID 1 as root.
 *   boot-variants  plant owner rows one at a time (valid-null, invalid-string,
 *                 number, object, same-as-host) and report acquire result for
 *                 each, releasing between attempts.
 *   starttime-variants  plant owner rows one at a time exercising the stored
 *                 starttime identity: strict format validation (bare
 *                 `darwin:`, garbage, malformed lstart, non-numeric junk),
 *                 cross-kind rows (a Darwin-format starttime inspected on a
 *                 Linux host and vice versa), a live owner with its real
 *                 local starttime, a null-starttime live owner (signal-probe
 *                 fallback), and a genuine same-kind mismatch (PID reuse).
 *                 Reports per case whether the lock was acquired and the
 *                 owner_token observed after the attempt, proving non-steal
 *                 cases leave the planted row untouched.
 *   darwin-sim    run the whole identity stack with process.platform forced
 *                 to "darwin" and node:child_process mocked so `ps`/`sysctl`
 *                 return controlled lstart/boottime output. Plants same-kind
 *                 Darwin owner rows — impossible dates (Oct 99, Oct 00, Feb
 *                 30, Apr 31, Feb 29 non-leap, weekday mismatch) must fail
 *                 closed while real dates (incl. leap Feb 29) stay usable,
 *                 a live owner's exact lstart is not stolen, and a different
 *                 valid lstart on a live PID is reclaimed as PID reuse.
 *                 SQL/CAS run against a real temp coordination DB.
 *   cas-race      signal hs.ready.<label>; wait hs.go; attempt acquire
 *   stale-release acquire; flip owner_token to a simulated same-PID new owner;
 *                 call the OLD release; report whether the row survived
 *   release-twice acquire; release; release again; report idempotency
 */
import { mock } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as importedFs from "node:fs";
import * as importedChildProcess from "node:child_process";
import { connect } from "@tursodatabase/database";
import { TursoDb } from "../../src/storage/turso/turso-db.js";
import { tursoExperimentalFeatures } from "../../src/storage/turso/connection-manager.js";
import { runIdentityScenario } from "./profile-learning-lock-identity.mts";

const storage = process.env.PLL_STORAGE ?? "";
const mode = process.env.PLL_MODE;
const label = process.env.PLL_LABEL ?? "x";
if (!storage || !mode) {
  console.error("PLL_STORAGE and PLL_MODE are required");
  process.exit(2);
}

// Captured BEFORE any mock.module call: once "node:fs" is mocked,
// re-importing inside a factory would resolve the mock and recurse.
const realReadFileSync = importedFs.readFileSync;
const realSpawnSync = importedChildProcess.spawnSync;

const configUrl = new URL("../../src/config.js", import.meta.url).href;
const loggerUrl = new URL("../../src/shared/logger.js", import.meta.url).href;
const lockUrl = new URL("../../src/profile/user-profile/learning-lock.js", import.meta.url).href;

mock.module(configUrl, () => ({
  CONFIG: { storagePath: storage },
  initConfig: () => {},
  isConfigured: () => true,
}));
mock.module(loggerUrl, () => ({ log: () => {}, safeLog: () => {} }));

// current-boot-invalid: the LOCAL machine's boot identity reads as garbage.
// The implementation must treat the local boot id as "unknown" and never use
// it as a dead signal, even against a well-formed foreign boot id. Mocks must
// be registered before learning-lock.js is imported (covers Linux /proc and
// Darwin sysctl).
if (mode === "current-boot-invalid") {
  mock.module("node:fs", () => ({
    ...importedFs,
    readFileSync: (path: any, options: any) =>
      path === "/proc/sys/kernel/random/boot_id"
        ? "not-a-boot-id"
        : realReadFileSync(path, options),
  }));
  mock.module("node:child_process", () => ({
    ...importedChildProcess,
    spawnSync: (command: any, args?: any, options?: any) => {
      if (
        command === "sysctl" &&
        Array.isArray(args) &&
        args[0] === "-n" &&
        args[1] === "kern.boottime"
      ) {
        return {
          status: 0,
          stdout: "garbage-boot-identity",
          stderr: "",
          pid: 0,
          output: [],
          signal: null,
        };
      }
      return realSpawnSync(command, args, options);
    },
  }));
}
// cas-race interleaving is driven by PLL_CAS_HOOKS=1 inside learning-lock
// (select writes token.<label>, update parks on go.update) — no client mock.
// darwin-sim: force the whole identity stack onto a simulated Darwin host.
// The platform flip and the child_process mock (controlled `ps` lstart /
// `sysctl` boottime) must be registered before learning-lock.js is imported.
// The REAL Turso DB binding was imported at module top (before any
// platform tampering), so the coordination DB stays fully real even with
// process.platform === "darwin" — only the process/child_process boundary is
// mocked, never the SQL/CAS path.
//
// PLL_LABEL selects the scenario:
//   self-lstart   PLL_STARTTIME controls the lstart returned for ANY pid
//                 (self and owner alike): the simulated host's ps answers a
//                 single controlled value, so same-kind comparisons are
//                 deterministic and weekday-consistent.
//   live-garbage  PLL_STARTTIME is returned only for THIS worker pid (self
//                 identity). Any other pid's `ps` answers a malformed lstart
//                 so the live-read path can be asserted fail-closed.
if (mode === "darwin-sim") {
  const forcedSelfLstart = process.env.PLL_STARTTIME ?? null;
  const liveGarbageForForeignPids = process.env.PLL_LABEL === "live-garbage";
  // Simulated host boot identity: sysctl kern.boottime → sec=1760000000.
  // The owner rows planted in this mode intentionally keep boot_id NULL so
  // boot comparison can never fire and the starttime paths are the only
  // ones under test.
  Object.defineProperty(process, "platform", { value: "darwin" });
  mock.module("node:child_process", () => ({
    ...importedChildProcess,
    spawnSync: (command: any, args?: any, options?: any) => {
      if (
        command === "ps" &&
        Array.isArray(args) &&
        args.includes("-o") &&
        args.includes("lstart=")
      ) {
        const pidIdx = args.indexOf("-p");
        const requestedPid = pidIdx >= 0 ? Number(args[pidIdx + 1]) : NaN;
        const stdout =
          liveGarbageForForeignPids && requestedPid !== process.pid
            ? "not-a-valid-lstart"
            : (forcedSelfLstart ?? "");
        return {
          status: 0,
          stdout,
          stderr: "",
          pid: 0,
          output: [],
          signal: null,
        };
      }
      if (
        command === "sysctl" &&
        Array.isArray(args) &&
        args[0] === "-n" &&
        args[1] === "kern.boottime"
      ) {
        return {
          status: 0,
          stdout: "{ sec = 1760000000, usec = 0 } Sat Oct  3 09:00:00 2026",
          stderr: "",
          pid: 0,
          identity: [],
          signal: null,
        };
      }
      return realSpawnSync(command, args, options);
    },
  }));
}
const lock = await import(lockUrl);

const barrier = (name: string) => join(storage, `hs.${name}`);
const WAIT_MS = 30_000;

async function waitFile(path: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`barrier timeout: ${path}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function signal(path: string): void {
  writeFileSync(path, "ready");
}

function out(payload: Record<string, unknown>): void {
  console.log(JSON.stringify(payload));
}

async function openDb() {
  const native = await connect(join(storage, ".profile-learning-coordination.db"), {
    experimental: tursoExperimentalFeatures(),
  });
  const db = new TursoDb(native);
  await db.run("PRAGMA busy_timeout = 5000");
  return db;
}

try {
  switch (mode) {
    case "hold": {
      const release = await lock.tryAcquireProfileLearningLock("/project-hold");
      if (!release) {
        out({ acquired: false });
        break;
      }
      const heldBefore = await lock.isProfileLearningLockHeld();
      signal(barrier("acquired"));
      await waitFile(barrier("release"));
      await release();
      const heldAfter = await lock.isProfileLearningLockHeld();
      out({ acquired: true, heldBefore, heldAfter });
      break;
    }

    case "try": {
      // Do not attempt until the winner has confirmed it is holding; the
      // parent only writes hs.release after this process exits, so the
      // attempts provably overlap the winner's hold.
      await waitFile(barrier("acquired"));
      const release = await lock.tryAcquireProfileLearningLock("/project-try");
      out({ acquired: release !== null });
      if (release) await release();
      break;
    }

    case "hold-forever": {
      const release = await lock.tryAcquireProfileLearningLock("/project-forever");
      if (!release) {
        out({ acquired: false });
        break;
      }
      signal(barrier("acquired"));
      // Hold until the parent SIGKILLs this process; never release.
      await waitFile(barrier("never"));
      await release();
      break;
    }

    case "probe": {
      const release = await lock.tryAcquireProfileLearningLock("/project-probe");
      out({ acquired: release !== null });
      if (release) await release();
      break;
    }

    case "cas-race": {
      signal(barrier(`ready.${label}`));
      await waitFile(barrier("go"));
      // Inside acquire (PLL_CAS_HOOKS): INSERT fails → SELECT records
      // token.<label> → UPDATE parks on go.update, so both CAS attempts are
      // provably against the same observed stale token before either fires.
      const release = await lock.tryAcquireProfileLearningLock("/project-race");
      signal(barrier(`attempted.${label}`));
      out({ acquired: release !== null });
      if (release) {
        const peer = label === "a" ? "b" : "a";
        await waitFile(barrier(`attempted.${peer}`));
        await release();
      }
      break;
    }

    case "proc-probe": {
      // Owner pid is 2^22 (above every default pid_max → /proc absent). The
      // kill(0) outcome is forced via PLL_LABEL (EPERM | OK | ESRCH),
      // stubbed in-process — never by relying on PID 1 as root.
      const forced = label;
      if (forced === "EPERM" || forced === "OK" || forced === "ESRCH") {
        const realKill = process.kill.bind(process);
        process.kill = ((pid: number, signal?: number | string) => {
          if (pid === 4194304) {
            if (forced === "EPERM") {
              const e = new Error(`kill EPERM`) as NodeJS.ErrnoException;
              e.code = "EPERM";
              throw e;
            }
            if (forced === "ESRCH") {
              const e = new Error(`kill ESRCH`) as NodeJS.ErrnoException;
              e.code = "ESRCH";
              throw e;
            }
            return;
          }
          return realKill(pid, signal);
        }) as typeof process.kill;
      }
      const release = await lock.tryAcquireProfileLearningLock("/project-probe");
      out({ forced, acquired: release !== null });
      if (release) await release();
      break;
    }

    case "boot-variants":
    case "starttime-variants":
    case "darwin-sim":
    case "current-boot-invalid":
      await runIdentityScenario(mode, lock, openDb, out);
      break;
    case "stale-release": {
      const release = await lock.tryAcquireProfileLearningLock("/project-stale");
      if (!release) {
        out({ acquired: false, stillHeld: null });
        break;
      }
      // Simulate ownership having moved on with the SAME pid but a fresh
      // token (e.g. re-claim after our death followed by pid reuse, or a
      // supervisor respawning us). The old release must not drop that row.
      const db = await openDb();
      try {
        await db.run(
          `UPDATE profile_learning_lock SET owner_token = 'simulated-new-owner-token'
                WHERE name = 'profile-learning'`
        );
      } finally {
        await db.close();
      }
      await release();
      const stillHeld = await lock.isProfileLearningLockHeld();
      out({ acquired: true, stillHeld });
      break;
    }

    case "release-twice": {
      const release = await lock.tryAcquireProfileLearningLock("/project-twice");
      if (!release) {
        out({ acquired: false });
        break;
      }
      await release();
      await release(); // Must be a no-op, not an error.
      out({ acquired: true, heldAfter: await lock.isProfileLearningLockHeld() });
      break;
    }

    default: {
      console.error(`unknown PLL_MODE: ${mode}`);
      process.exit(2);
    }
  }
} catch (error) {
  out({ error: String(error) });
  process.exit(1);
}
