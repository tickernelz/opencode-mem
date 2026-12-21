import type { TursoDb } from "../../src/storage/turso/turso-db.js";

/** Plants an owner row for THIS live worker pid with boot_id NULL. */
async function dbExecutePlant(
  db: TursoDb,
  caseName: string,
  starttime: string | null
): Promise<void> {
  await db.run(
    `INSERT OR REPLACE INTO profile_learning_lock
            (name, owner_token, pid, boot_id, starttime, acquired_at)
          VALUES ('profile-learning', ?, ?, NULL, ?, ?)`,
    [`planted-${caseName}`, process.pid, starttime, Date.now()]
  );
}

export async function runIdentityScenario(
  mode: string,
  lock: typeof import("../../src/profile/user-profile/learning-lock.js"),
  openDb: () => Promise<TursoDb>,
  out: (payload: Record<string, unknown>) => void
) {
  async function readOwnerToken(): Promise<string | null> {
    const db = await openDb();
    try {
      const result = await db.execute(
        `SELECT owner_token FROM profile_learning_lock WHERE name = 'profile-learning'`
      );
      const row = result.rows[0] as Record<string, unknown> | undefined;
      return row ? String(row["owner_token"]) : null;
    } finally {
      await db.close();
    }
  }

  switch (mode) {
    case "boot-variants": {
      // For each variant: plant the owner row, attempt acquire, release if
      // won. Verifies malformed boot_id fails closed while valid-null and
      // same-as-host remain live (no reclaim), all with starttime set to
      // this process's real starttime (a live, identity-verifiable owner).
      const { getProfileLearningBootId, getProfileLearningStarttime } = lock;
      const ownStarttime = getProfileLearningStarttime(process.pid);
      const bootFile = getProfileLearningBootId();
      if (!ownStarttime || !bootFile) {
        console.error("boot-variants requires local boot + starttime identity");
        process.exit(1);
      }
      const variants: Array<{ name: string; bootId: unknown; useRawSql?: string }> = [
        { name: "validNull", bootId: null },
        { name: "invalidString", bootId: "not-a-boot-id" },
        { name: "number", bootId: 12345 },
        // A non-string, non-null value cannot arrive via bind parameters, so
        // plant it as a BLOB: it reads back as a byte array, exercising the
        // "object-like" non-string branch of the validator.
        {
          name: "object",
          bootId: null,
          useRawSql: 'CAST(\'{"v":"x"}\' AS BLOB)',
        },
        { name: "sameAsHost", bootId: bootFile },
      ];
      const results: Record<string, boolean> = {};
      for (const v of variants) {
        const db = await openDb();
        try {
          await db.run(`CREATE TABLE IF NOT EXISTS profile_learning_lock (
            name TEXT PRIMARY KEY,
            owner_token TEXT NOT NULL,
            pid INTEGER NOT NULL,
            boot_id TEXT,
            starttime TEXT,
            acquired_at INTEGER NOT NULL
          )`);
          // This worker process IS alive with a verifiable identity, so any
          // no-reclaim outcome proves the live check worked rather than a
          // parse refusal.
          if (v.useRawSql !== undefined) {
            await db.run(`INSERT OR REPLACE INTO profile_learning_lock
                    (name, owner_token, pid, boot_id, starttime, acquired_at)
                  VALUES ('profile-learning', 'planted-${v.name}', ${process.pid}, ${v.useRawSql}, '${ownStarttime}', ${Date.now()})`);
          } else {
            await db.run(
              `INSERT OR REPLACE INTO profile_learning_lock
                    (name, owner_token, pid, boot_id, starttime, acquired_at)
                  VALUES ('profile-learning', 'planted-${v.name}', ?, ?, ?, ?)`,
              [process.pid, v.bootId as string | number | null, ownStarttime, Date.now()]
            );
          }
        } finally {
          await db.close();
        }
        const release = await lock.tryAcquireProfileLearningLock("/project-boot");
        results[v.name] = release !== null;
        if (release) await release();
      }
      out({ variants: results });
      break;
    }

    case "starttime-variants": {
      // Each case plants one owner row and attempts one acquire. Cases whose
      // name ends in "-steal" assert the planted row is replaced; every other
      // case must leave the planted owner_token untouched (fail-closed).
      //
      // pid 4194304 is 2^22, above every default pid_max, so its /proc entry
      // is absent and kill(0) yields ESRCH — genuinely dead, making the
      // starttime checks the only thing standing between it and theft.
      //
      // Cases keyed to local identity use this live worker's pid. The worker
      // itself is the live holder, so a no-steal outcome proves the live
      // check engaged rather than a parse refusal.
      const cases: Array<{
        name: string;
        pid: number;
        starttime: string | null;
      }> = [
        { name: "bare-darwin-prefix", pid: 4194304, starttime: "darwin:" },
        { name: "darwin-garbage-suffix", pid: 4194304, starttime: "darwin:garbage" },
        {
          name: "darwin-malformed-lstart",
          pid: 4194304,
          starttime: "darwin:not-a-date-at-all",
        },
        {
          name: "darwin-partial-lstart",
          pid: 4194304,
          starttime: "darwin:Sat Oct 3",
        },
        {
          name: "darwin-24h-violation",
          pid: 4194304,
          starttime: "darwin:Sat Oct  3 25:61:61 2026",
        },
        { name: "empty-string", pid: 4194304, starttime: "" },
        { name: "prefix-numeric-junk", pid: 4194304, starttime: "darwin:12345" },
      ];
      // Platform-identity cases, appended only where the host provides a
      // starttime identity. "Foreign" = the OTHER platform's valid producer
      // format — well-formed, but not comparable with this host's kind, so
      // it must never generate a dead assertion on its own.
      const ownStarttime = lock.getProfileLearningStarttime(process.pid);
      if (ownStarttime) {
        const darwinHost = ownStarttime.startsWith("darwin:");
        const foreignLive = darwinHost ? "12345678" : "darwin:Sat Oct  3 09:00:00 2026";
        const foreignDead = darwinHost ? "87654321" : "darwin:Sun Nov 16 10:11:12 2025";
        const localDeadStarttime = darwinHost ? "darwin:Sun Nov 16 10:11:12 2025" : "12345678";
        cases.push(
          // The Gate 1 regression: a LIVE holder whose stored starttime is a
          // valid foreign-platform format. On upstream, the host's stat
          // comparison is always unequal across formats (numeric ticks vs
          // darwin lstart text) and the mismatch fired the PID-reuse steal.
          { name: "foreign-kind-live-owner", pid: process.pid, starttime: foreignLive },
          // Same on a provably dead PID (2^22, above every pid_max): an
          // incomparable identity still may not produce the dead assertion.
          { name: "foreign-kind-dead-pid", pid: 4194304, starttime: foreignDead },
          // Control: a LOCAL-kind starttime on a provably dead PID is the
          // normal recovery path (absent /proc → kill probe ESRCH) and must
          // still reclaim — the fix must not over-block real recovery.
          { name: "local-kind-dead-pid-steal", pid: 4194304, starttime: localDeadStarttime },
          // Live owner, its exact own starttime: never reclaimed.
          { name: "live-owner-real-starttime", pid: process.pid, starttime: ownStarttime },
          // Live owner, null starttime: the signal-probe fallback decides
          // (alive), exercising the nullable path.
          { name: "live-owner-null-starttime", pid: process.pid, starttime: null },
          // Live owner, valid local-kind starttime from a previous
          // inhabitant of this PID: legitimate PID-reuse reclaim.
          {
            name: "same-kind-mismatch-steal",
            pid: process.pid,
            starttime: darwinHost
              ? ownStarttime.replace(/\d{2}:\d{2}:\d{2}/, (t) =>
                  t === "23:59:59" ? "00:00:00" : "23:59:59"
                )
              : ownStarttime === "1"
                ? "2"
                : "1",
          }
        );
      }
      const results: Record<string, unknown> = {};
      const tokens: Record<string, string | null> = {};
      for (const c of cases) {
        const db = await openDb();
        try {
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
                  VALUES ('profile-learning', ?, ?, NULL, ?, ?)`,
            [`planted-${c.name}`, c.pid, c.starttime, Date.now()]
          );
        } finally {
          await db.close();
        }
        const release = await lock.tryAcquireProfileLearningLock("/project-starttime");
        results[c.name] = release !== null;
        tokens[c.name] = await readOwnerToken();
        if (release) await release();
      }
      out({ variants: results, tokens });
      break;
    }

    case "darwin-sim": {
      // Same-kind Darwin starttime validation on a simulated Darwin host
      // (platform forced, ps/sysctl mocked at the process boundary). Every
      // planted row is same-kind: the Linux foreign-kind guard cannot be the
      // reason any case here passes.
      //
      // Lstart calendar notes (weekday values are real, verified against the
      // UTC calendar so a rejection can only come from date validation):
      //   Sat Oct  3 09:00:00 2026   — real date, this sim's "self" value
      //   Sat Oct 99 09:00:00 2026   — day 99: impossible in October
      //   Sat Oct  0 09:00:00 2026   — day 0: impossible
      //   Sun Feb 29 09:00:00 2026   — 2026 is not a leap year
      //   Wed Feb 29 09:00:00 2028   — real leap date (Feb 29 2028 is Tue!)
      //   Tue Feb 29 09:00:00 2028   — real leap date, correct weekday
      //   Thu Apr 31 09:00:00 2027   — April has 30 days
      //   Mon Mar 32 09:00:00 2026   — day rolls into April
      //   Fri Oct  2 09:00:00 2026   — real date but Oct 2 2026 is a Friday
      //   Sun Nov 16 10:11:12 2025   — real date, different from self
      //
      // PLL_LABEL = self-lstart: the simulated ps returns PLL_STARTTIME for
      // every pid, so the "current" identity is that exact valid lstart and
      // same-kind comparisons are deterministic. Owner rows are planted on
      // THIS live worker pid with boot_id NULL.
      //
      // PLL_LABEL = live-garbage: self gets a valid lstart; foreign pids get
      // malformed ps output. A valid stored identity on an alive foreign pid
      // must NOT be stolen via the inequality path.
      if (process.env.PLL_LABEL === "live-garbage") {
        const ownStarttime = lock.getProfileLearningStarttime(process.pid);
        if (!ownStarttime) {
          console.error("live-garbage requires the simulated ps to yield a valid self lstart");
          process.exit(1);
        }
        // Prefer a definitely-alive foreign pid (init). Fall back to self+1
        // only if kill(0) on pid 1 is denied — still exercises the live-read
        // garbage path as long as the signal probe does not declare death.
        let foreignPid = 1;
        try {
          process.kill(1, 0);
        } catch {
          foreignPid = process.pid === 1 ? 2 : process.pid + 1;
          try {
            process.kill(foreignPid, 0);
          } catch {
            // Still plant: with garbage live-read the starttime path must
            // fail closed before the signal probe can reclaim.
          }
        }
        const storedValid = "darwin:Sun Nov 16 10:11:12 2025";
        const db = await openDb();
        try {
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
                  VALUES ('profile-learning', ?, ?, NULL, ?, ?)`,
            ["planted-live-ps-garbage", foreignPid, storedValid, Date.now()]
          );
        } finally {
          await db.close();
        }
        const release = await lock.tryAcquireProfileLearningLock("/project-darwin-live-garbage");
        const token = await readOwnerToken();
        if (release) await release();
        out({
          ownStarttime,
          foreignPid,
          stolen: release !== null,
          token,
        });
        break;
      }
      const ownStarttime = lock.getProfileLearningStarttime(process.pid);
      if (!ownStarttime) {
        console.error("darwin-sim requires the simulated ps to yield a valid lstart");
        process.exit(1);
      }
      const cases: Array<{ name: string; starttime: string | null; steal?: boolean }> = [
        // Impossible dates — same-kind rows that must fail closed.
        { name: "day-99", starttime: "darwin:Sat Oct 99 09:00:00 2026" },
        { name: "day-00", starttime: "darwin:Sat Oct  0 09:00:00 2026" },
        { name: "feb29-nonleap", starttime: "darwin:Sun Feb 29 09:00:00 2026" },
        { name: "apr31", starttime: "darwin:Thu Apr 31 09:00:00 2027" },
        { name: "mar32-rolls", starttime: "darwin:Mon Mar 32 09:00:00 2026" },
        { name: "weekday-mismatch", starttime: "darwin:Mon Oct  2 09:00:00 2026" },
        { name: "leap-dow-mismatch", starttime: "darwin:Wed Feb 29 09:00:00 2028" },
        { name: "empty", starttime: "" },
        { name: "garbage", starttime: "not-even-prefixed" },
        // Valid dates — must remain readable (no steal on the live owner's
        // exact identity; a different valid lstart on a live pid is the
        // simulated PID-reuse reclaim; leap Feb 29 2028 is a real date).
        { name: "exact-self", starttime: ownStarttime },
        {
          name: "valid-leap-feb29-steal",
          starttime: "darwin:Tue Feb 29 09:00:00 2028",
          steal: true,
        },
        {
          name: "valid-different-date-steal",
          starttime: "darwin:Sun Nov 16 10:11:12 2025",
          steal: true,
        },
      ];
      const results: Record<string, boolean> = {};
      const tokens: Record<string, string | null> = {};
      for (const c of cases) {
        const db = await openDb();
        try {
          await db.run(`CREATE TABLE IF NOT EXISTS profile_learning_lock (
            name TEXT PRIMARY KEY,
            owner_token TEXT NOT NULL,
            pid INTEGER NOT NULL,
            boot_id TEXT,
            starttime TEXT,
            acquired_at INTEGER NOT NULL
          )`);
          await dbExecutePlant(db, c.name, c.starttime);
        } finally {
          await db.close();
        }
        const release = await lock.tryAcquireProfileLearningLock("/project-darwin-sim");
        results[c.name] = release !== null;
        tokens[c.name] = await readOwnerToken();
        if (release) await release();
      }
      out({ ownStarttime, variants: results, tokens });
      break;
    }

    case "current-boot-invalid": {
      // node:fs was mocked at module top (mode === "current-boot-invalid")
      // so the LOCAL boot_id reads as garbage. The planted owner is THIS
      // live worker (signal-probe OK), with a well-formed FOREIGN boot id
      // and no starttime — boot comparison is the only possible dead
      // signal, and an untrusted local boot id must never fire it.
      const db = await openDb();
      try {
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
                VALUES ('profile-learning', 'planted-other-boot', ?, '11111111-2222-3333-4444-555555555555', NULL, ?)`,
          [process.pid, Date.now()]
        );
      } finally {
        await db.close();
      }
      const release = await lock.tryAcquireProfileLearningLock("/project-boot");
      out({ acquired: release !== null });
      if (release) await release();
      break;
    }
  }
}
