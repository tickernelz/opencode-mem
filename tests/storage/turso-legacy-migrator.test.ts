import { describe, expect, afterEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";
import { Database } from "bun:sqlite";
import { createLegacyShard, migrationTest } from "./turso-legacy-fixtures.js";

describe("turso legacy migrator", () => {
  let baseDir: string;

  afterEach(async () => {
    await cleanupTursoTestDirectory(baseDir);
  });

  migrationTest("rejects DiskANN shards without replacing them from an older backup", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-diskann-"));
    const dir = join(baseDir, "projects");
    mkdirSync(dir);
    const path = await createLegacyShard(dir, "project_a1b2c3d4e5f67890_shard_0.db", []);
    // Reproduce the legacy schema parser error without shipping a second database engine.
    // Replace an equal-length padded column reference in the empty index's stored SQL.
    const expression = "libsql_vector_idx(vector)";
    const column = "vector".padEnd(expression.length);
    const db = new Database(path);
    db.exec(`CREATE INDEX memories_vector_idx ON memories(${column})`);
    db.close();
    const original = readFileSync(path);
    const offset = original.indexOf(column);
    expect(offset).toBeGreaterThan(0);
    original.write(expression, offset);
    writeFileSync(path, original);
    const backup = `${path}.legacy.bak`;
    writeFileSync(backup, "older backup");

    const { CONFIG } = await import("../../src/config.js");
    const previous = {
      storagePath: CONFIG.storagePath,
      databaseEncryptionEnabled: CONFIG.databaseEncryptionEnabled,
      databaseEncryptionKey: CONFIG.databaseEncryptionKey,
    };
    try {
      CONFIG.storagePath = baseDir;
      CONFIG.databaseEncryptionEnabled = false;
      CONFIG.databaseEncryptionKey = undefined;
      const { runLegacyTursoMigration } =
        await import("../../src/storage/turso/legacy-migrator.js");
      await expect(runLegacyTursoMigration()).rejects.toThrow(/opencode-mem@3\.1\.1/);
      expect(readFileSync(path)).toEqual(original);
      expect(readFileSync(backup, "utf8")).toBe("older backup");
      expect(existsSync(join(baseDir, ".turso-migrated"))).toBe(false);
    } finally {
      Object.assign(CONFIG, previous);
    }
  });

  migrationTest("migrates legacy shard and writes sidecar plus global marker", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-migrate-"));
    const projectsDir = join(baseDir, "projects");
    mkdirSync(projectsDir, { recursive: true });

    const vector = new Float32Array(768);
    vector[0] = 1;
    const scopeHash = "a1b2c3d4e5f67890";
    await createLegacyShard(projectsDir, `project_${scopeHash}_shard_0.db`, [
      {
        id: "mem_legacy_1",
        vector,
        content: "legacy memory",
        containerTag: `opencode_project_${scopeHash}`,
      },
    ]);

    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 768;
    CONFIG.databaseEncryptionEnabled = false;
    CONFIG.databaseEncryptionKey = undefined;

    const { runLegacyTursoMigration } = await import("../../src/storage/turso/legacy-migrator.js");
    await runLegacyTursoMigration();

    const sidecarPath = join(projectsDir, `project_${scopeHash}_shard_0.db.turso-migrate.json`);
    expect(existsSync(sidecarPath)).toBe(true);
    const sidecar = JSON.parse(readFileSync(sidecarPath, "utf-8"));
    expect(sidecar.status).toBe("complete");
    expect(sidecar.expectedCount).toBe(1);
    expect(sidecar.sourceCount).toBe(1);
    expect(sidecar.skippedCount).toBe(0);

    const markerPath = join(baseDir, ".turso-migrated");
    expect(existsSync(markerPath)).toBe(true);
    const marker = JSON.parse(readFileSync(markerPath, "utf-8"));
    expect(marker.shards?.length).toBe(1);

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const registered = await tursoShardManager.getAllShards("project", "");
    expect(registered).toHaveLength(1);
    expect(registered[0]?.scopeHash).toBe(scopeHash);
    expect(registered[0]?.vectorCount).toBe(1);
  });

  migrationTest("preserves soft-deleted trash (deleted_at) across legacy→Turso", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-migrate-trash-"));
    const projectsDir = join(baseDir, "projects");
    mkdirSync(projectsDir, { recursive: true });

    const scopeHash = "b2c3d4e5f6789012";
    const dbPath = join(projectsDir, `project_${scopeHash}_shard_0.db`);
    const db = new Database(dbPath);
    db.exec(`CREATE TABLE memories (
          id TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          vector BLOB NOT NULL,
          tags_vector BLOB,
          container_tag TEXT NOT NULL,
          tags TEXT,
          type TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          metadata TEXT,
          session_id TEXT,
          display_name TEXT,
          user_name TEXT,
          user_email TEXT,
          project_path TEXT,
          project_name TEXT,
          git_repo_url TEXT,
          is_pinned INTEGER DEFAULT 0,
          deleted_at INTEGER
        )`);
    const insert = db.prepare(
      `INSERT INTO memories (id, content, vector, container_tag, created_at, updated_at, session_id, is_pinned, deleted_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const active = new Float32Array(4);
    active[0] = 1;
    const trashed = new Float32Array(4);
    trashed[1] = 1;
    const deletedAt = 1_700_000_000_000;
    insert.run(
      "mem_active",
      "still active",
      new Uint8Array(active.buffer),
      `opencode_project_${scopeHash}`,
      100,
      100,
      "ses_keep",
      0,
      null
    );
    insert.run(
      "mem_trash",
      "in the bin",
      new Uint8Array(trashed.buffer),
      `opencode_project_${scopeHash}`,
      200,
      200,
      "ses_trash",
      1,
      deletedAt
    );
    insert.finalize();
    db.close();

    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 4;
    CONFIG.databaseEncryptionEnabled = false;
    CONFIG.databaseEncryptionKey = undefined;

    const { runLegacyTursoMigration } = await import("../../src/storage/turso/legacy-migrator.js");
    await runLegacyTursoMigration();

    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const migrated = await tursoConnectionManager.getConnection(dbPath);
    const rows = await migrated.all(
      `SELECT id, session_id, is_pinned, deleted_at FROM memories ORDER BY id`
    );
    expect(rows).toHaveLength(2);

    const activeRow = rows.find((row) => String(row.id) === "mem_active");
    const trashRow = rows.find((row) => String(row.id) === "mem_trash");
    expect(activeRow?.deleted_at == null).toBe(true);
    expect(String(activeRow?.session_id)).toBe("ses_keep");
    expect(Number(trashRow?.deleted_at)).toBe(deletedAt);
    expect(Number(trashRow?.is_pinned)).toBe(1);
    expect(String(trashRow?.session_id)).toBe("ses_trash");

    const activeCount = await migrated.get(
      `SELECT COUNT(*) AS count FROM memories WHERE deleted_at IS NULL`
    );
    expect(Number(activeCount?.count)).toBe(1);
  });

  for (const change of ["insert", "delete"] as const) {
    migrationTest(`keeps migration complete after a normal ${change}`, async () => {
      baseDir = mkdtempSync(join(tmpdir(), "turso-migrate-completed-"));
      const projectsDir = join(baseDir, "projects");
      mkdirSync(projectsDir);
      const scopeHash = "abcdef0123456789";
      const dbPath = await createLegacyShard(projectsDir, `project_${scopeHash}_shard_0.db`, [
        {
          id: "original",
          vector: new Float32Array([1, 0, 0, 0]),
          content: "original memory",
          containerTag: `opencode_project_${scopeHash}`,
        },
      ]);
      const { CONFIG } = await import("../../src/config.js");
      CONFIG.storagePath = baseDir;
      CONFIG.embeddingDimensions = 4;
      CONFIG.databaseEncryptionEnabled = false;
      CONFIG.databaseEncryptionKey = undefined;
      const { runLegacyTursoMigration } =
        await import("../../src/storage/turso/legacy-migrator.js");
      const { tursoConnectionManager } =
        await import("../../src/storage/turso/connection-manager.js");
      await runLegacyTursoMigration();
      const sidecarPath = `${dbPath}.turso-migrate.json`;
      const sidecar = readFileSync(sidecarPath, "utf-8");
      const markerPath = join(baseDir, ".turso-migrated");
      const marker = readFileSync(markerPath, "utf-8");
      const db = await tursoConnectionManager.getConnection(dbPath);
      if (change === "insert") {
        await db.run(`INSERT INTO memories (id, content, vector, container_tag, created_at, updated_at)
          SELECT 'added', content, vector, container_tag, created_at, updated_at FROM memories`);
      } else {
        await db.run("DELETE FROM memories");
      }

      // A live lock makes any erroneous re-entry fail rather than silently
      // rewriting the historical counts. A completed shard needs no migration.
      writeFileSync(
        join(baseDir, ".turso-migrate.lock"),
        JSON.stringify({ pid: process.pid, timestamp: new Date().toISOString() })
      );
      const { closeTursoAndInvalidateCaches } =
        await import("../../src/storage/turso/lifecycle.js");
      await closeTursoAndInvalidateCaches();
      await runLegacyTursoMigration();
      expect(readFileSync(sidecarPath, "utf-8")).toBe(sidecar);
      expect(readFileSync(markerPath, "utf-8")).toBe(marker);
      const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
      const shards = await tursoShardManager.getAllShards("project", scopeHash);
      expect(shards[0]?.vectorCount).toBe(change === "insert" ? 2 : 0);
    });
  }

  for (const loseLock of [false, true, "same-process"] as const) {
    migrationTest(`heartbeats insert batches (ownership lost: ${loseLock})`, async () => {
      baseDir = mkdtempSync(join(tmpdir(), "turso-migrate-heartbeat-"));
      const projectsDir = join(baseDir, "projects");
      mkdirSync(projectsDir);
      const dbPath = await createLegacyShard(
        projectsDir,
        "project_abcdef0123456789_shard_0.db",
        Array.from({ length: 51 }, (_, i) => ({
          id: `batch-${i}`,
          vector: new Float32Array([1, 0, 0, 0]),
          content: "batch memory",
          containerTag: "opencode_project_abcdef0123456789",
        }))
      );
      const { CONFIG } = await import("../../src/config.js");
      CONFIG.storagePath = baseDir;
      CONFIG.embeddingDimensions = 4;
      CONFIG.databaseEncryptionEnabled = false;
      CONFIG.databaseEncryptionKey = undefined;
      const { TURSO_LOCK_STALE_MS, readLiveTursoLock } =
        await import("../../src/storage/turso/operation-lock.js");
      const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
      const insert = tursoVectorSearch.insertVectorInTransaction;
      const lockPath = join(baseDir, ".turso-migrate.lock");
      const oldTimestamp = new Date(Date.now() - TURSO_LOCK_STALE_MS - 60_000).toISOString();
      let inserted = 0;
      tursoVectorSearch.insertVectorInTransaction = async function (tx, record) {
        if (inserted === 0) {
          const lock = JSON.parse(readFileSync(lockPath, "utf-8"));
          writeFileSync(
            lockPath,
            JSON.stringify({
              ...lock,
              id: loseLock === true ? "foreign-acquisition" : lock.id,
              pid: loseLock === true ? 2147483647 : process.pid,
              timestamp: oldTimestamp,
            })
          );
          if (loseLock === "same-process") {
            expect(readLiveTursoLock(lockPath)).toBeNull();
            writeFileSync(
              lockPath,
              JSON.stringify({
                id: "successor",
                pid: process.pid,
                timestamp: new Date().toISOString(),
              }),
              { flag: "wx" }
            );
          }
        }
        if (inserted === 50) {
          const lock = JSON.parse(readFileSync(lockPath, "utf-8"));
          expect(Date.parse(lock.timestamp)).toBeGreaterThan(Date.parse(oldTimestamp));
        }
        inserted++;
        return insert.call(this, tx, record);
      };
      try {
        const { runLegacyTursoMigration } =
          await import("../../src/storage/turso/legacy-migrator.js");
        if (loseLock) {
          await expect(runLegacyTursoMigration()).rejects.toThrow(
            /ownership lost.*aborting migration/
          );
          expect(existsSync(join(baseDir, ".turso-migrated"))).toBe(false);
          const replacement = JSON.parse(readFileSync(lockPath, "utf-8"));
          expect(replacement.pid).toBe(loseLock === true ? 2147483647 : process.pid);
          if (loseLock === "same-process") expect(replacement.id).toBe("successor");
        } else {
          await runLegacyTursoMigration();
          expect(inserted).toBe(51);
        }
        const { tursoConnectionManager } =
          await import("../../src/storage/turso/connection-manager.js");
        const db = await tursoConnectionManager.getConnection(dbPath);
        const row = await db.get("SELECT COUNT(*) AS count FROM memories");
        expect(Number(row?.count)).toBe(loseLock ? 0 : 51);
      } finally {
        tursoVectorSearch.insertVectorInTransaction = insert;
      }
    });
  }
});
