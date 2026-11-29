import { describe, expect, it, afterEach } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";
import {
  renameSqliteDatabase,
  withSqliteFileLockRetry,
} from "../../src/storage/turso/sqlite-handle-release.js";

describe("turso ready gate", () => {
  let baseDir: string;
  let restoreConfig: (() => void) | undefined;

  afterEach(async () => {
    await cleanupTursoTestDirectory(baseDir);
    restoreConfig?.();
    restoreConfig = undefined;
  });

  async function withStorage() {
    baseDir = mkdtempSync(join(tmpdir(), "turso-ready-"));
    const { CONFIG } = await import("../../src/config.js");
    const previous = {
      storagePath: CONFIG.storagePath,
      embeddingDimensions: CONFIG.embeddingDimensions,
      databaseEncryptionEnabled: CONFIG.databaseEncryptionEnabled,
      databaseEncryptionKey: CONFIG.databaseEncryptionKey,
    };
    restoreConfig = () => Object.assign(CONFIG, previous);
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 4;
    CONFIG.databaseEncryptionEnabled = false;
    CONFIG.databaseEncryptionKey = undefined;
  }

  const scopeHash = "0123456789abcdef";

  async function createTursoShard(): Promise<string> {
    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const shard = await tursoShardManager.createShard("project", scopeHash, 0);
    const vector = new Float32Array([1, 0, 0, 0]);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    await tursoVectorSearch.insertVector(db, {
      id: "tagged",
      content: "synthetic tagged memory",
      vector,
      containerTag: `opencode_project_${scopeHash}`,
      tags: '["migration"]',
      type: "project",
      createdAt: 123,
      updatedAt: 456,
      metadata: '{"synthetic":true}',
      displayName: "Test User",
      userName: "test-user",
      userEmail: "test@example.invalid",
      projectPath: "/synthetic/project",
      projectName: "fixture",
      gitRepoUrl: "https://example.invalid/repo",
    });
    await db.run(`UPDATE memories SET is_pinned = 1 WHERE id = ?`, ["tagged"]);
    await tursoShardManager.setVectorCount(shard.id, 1);
    await tursoConnectionManager.closeConnection(shard.dbPath);
    return shard.dbPath;
  }

  async function assertReadyShard(dbPath: string): Promise<void> {
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const db = await tursoConnectionManager.getConnection(dbPath);
    const row = await db.get(
      `SELECT content, vector_extract(vector) AS extracted FROM memories WHERE id = ?`,
      ["tagged"]
    );
    expect(row?.content).toBe("synthetic tagged memory");
    expect(JSON.parse(String(row?.extracted))).toEqual([1, 0, 0, 0]);

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const shards = await tursoShardManager.getAllShards("project", "");
    expect(shards).toHaveLength(1);
    expect(shards[0]?.scopeHash).toBe(scopeHash);
    expect(shards[0]?.vectorCount).toBe(1);
    expect(shards[0]?.isActive).toBe(true);
  }

  it("initializes metadata for a fresh store", async () => {
    await withStorage();
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = join(baseDir, "new-store");

    const { ensureTursoReady } = await import("../../src/storage/turso/ready.js");
    await ensureTursoReady();
    await ensureTursoReady();

    expect(existsSync(join(CONFIG.storagePath, "metadata.db"))).toBe(true);
  });

  it("initializes an existing Turso store", async () => {
    await withStorage();
    const dbPath = await createTursoShard();
    const { ensureTursoReady } = await import("../../src/storage/turso/ready.js");
    await ensureTursoReady();
    await assertReadyShard(dbPath);
    const { closeTursoAndInvalidateCaches } = await import("../../src/storage/turso/lifecycle.js");
    await closeTursoAndInvalidateCaches();
    const { resetTursoReady } = await import("../../src/storage/turso/ready.js");
    resetTursoReady();
    await ensureTursoReady();
    await assertReadyShard(dbPath);
  }, 15000);

  it("recovers an interrupted re-embed swap before ready", async () => {
    await withStorage();
    const dbPath = await createTursoShard();
    const stagedPath = `${dbPath}.reembed-fixture.tmp`;
    await withSqliteFileLockRetry(() => renameSqliteDatabase(dbPath, stagedPath));
    writeFileSync(
      `${dbPath}.reembed-swap.json`,
      JSON.stringify({
        dbPath,
        stagedPath,
        backupPath: `${dbPath}.pre-reembed-fixture.bak`,
      })
    );
    const { ensureTursoReady } = await import("../../src/storage/turso/ready.js");
    await ensureTursoReady();
    await assertReadyShard(dbPath);
    expect(existsSync(stagedPath)).toBe(false);
    expect(existsSync(`${dbPath}.reembed-swap.json`)).toBe(false);
  }, 15000);
});
