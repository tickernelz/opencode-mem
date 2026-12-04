import { describe, expect, it, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";

describe("turso store bootstrap (3.0)", () => {
  let baseDir: string;
  let restoreConfig: (() => void) | undefined;

  afterEach(async () => {
    await cleanupTursoTestDirectory(baseDir);
    restoreConfig?.();
    restoreConfig = undefined;
  });

  async function withStorage() {
    baseDir = mkdtempSync(join(tmpdir(), "turso-bootstrap-"));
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

  it("accepts an empty storage path", async () => {
    await withStorage();
    const { ensureModernTursoStore, LEGACY_STORE_UNSUPPORTED } =
      await import("../../src/storage/turso/legacy-migrator.js");
    await ensureModernTursoStore();
    expect(LEGACY_STORE_UNSUPPORTED).toContain("latest 2.x");
  });

  it("reconciles a modern Turso shard into the registry", async () => {
    await withStorage();
    const scopeHash = "0123456789abcdef";
    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const shard = await tursoShardManager.createShard("project", scopeHash, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    await tursoVectorSearch.insertVector(db, {
      id: "m1",
      content: "hello",
      vector: new Float32Array([1, 0, 0, 0]),
      containerTag: `opencode_project_${scopeHash}`,
      tags: "[]",
      type: "project",
      createdAt: 1,
      updatedAt: 1,
      metadata: "{}",
    });
    await tursoConnectionManager.closeConnection(shard.dbPath);

    const { ensureModernTursoStore } = await import("../../src/storage/turso/legacy-migrator.js");
    await ensureModernTursoStore();

    const shards = await tursoShardManager.getAllShards("project", "");
    expect(shards).toHaveLength(1);
    expect(shards[0]?.vectorCount).toBe(1);
  });

  it("fails fast when a pending legacy sidecar remains", async () => {
    await withStorage();
    const projects = join(baseDir, "projects");
    mkdirSync(projects, { recursive: true });
    const dbPath = join(projects, "project_0123456789abcdef_shard_0.db");
    writeFileSync(dbPath, "");
    writeFileSync(
      `${dbPath}.turso-migrate.json`,
      JSON.stringify({
        sourceCount: 1,
        expectedCount: 1,
        importedCount: 0,
        skippedCount: 0,
        status: "pending",
      })
    );

    const { ensureModernTursoStore, LEGACY_STORE_UNSUPPORTED } =
      await import("../../src/storage/turso/legacy-migrator.js");
    await expect(ensureModernTursoStore()).rejects.toThrow(LEGACY_STORE_UNSUPPORTED);
  });

  it("does not mask open failures as a legacy store", async () => {
    await withStorage();
    const projects = join(baseDir, "projects");
    mkdirSync(projects, { recursive: true });
    const dbPath = join(projects, "project_0123456789abcdef_shard_0.db");
    // Truncated/corrupt SQLite header — Turso cannot open it, but there is no
    // legacy sidecar, so bootstrap must report an open failure instead of 2.x.
    writeFileSync(dbPath, "not-a-sqlite-database");

    const { ensureModernTursoStore, STORE_OPEN_FAILED_PREFIX, LEGACY_STORE_UNSUPPORTED } =
      await import("../../src/storage/turso/legacy-migrator.js");
    let thrown: unknown;
    try {
      await ensureModernTursoStore();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeDefined();
    expect(String(thrown)).toContain(STORE_OPEN_FAILED_PREFIX);
    expect(String(thrown)).not.toContain(LEGACY_STORE_UNSUPPORTED);
  });
});
