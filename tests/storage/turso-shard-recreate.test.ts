import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";

const TEST_SCOPE_HASH = "a1b2c3d4e5f67890";

describe("turso invalid shard protection", () => {
  let baseDir: string;

  afterEach(async () => {
    await cleanupTursoTestDirectory(baseDir);
  });

  it("rejects writes on dimension mismatch without moving or emptying the shard", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-shard-protect-dims-"));

    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 768;

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const shard = await tursoShardManager.createShard("project", TEST_SCOPE_HASH, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const vector = new Float32Array(768);
    vector[0] = 1;
    await tursoVectorSearch.insertVector(db, {
      id: "mem_protected_1",
      content: "must remain available for migration",
      vector,
      containerTag: `opencode_project_${TEST_SCOPE_HASH}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await db.run(
      `INSERT OR REPLACE INTO shard_metadata (key, value) VALUES ('embedding_dimensions', ?)`,
      ["384"]
    );

    await expect(tursoShardManager.getWriteShard("project", TEST_SCOPE_HASH)).rejects.toThrow(
      /left untouched/
    );

    expect(existsSync(shard.dbPath)).toBe(true);
    expect(existsSync(`${shard.dbPath}.invalid.bak`)).toBe(false);
    const count = await db.get(`SELECT COUNT(*) AS count FROM memories`);
    expect(Number(count?.count)).toBe(1);
  });

  it("rejects writes when dimension metadata is missing without deleting data", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-shard-protect-meta-"));

    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 768;

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const shard = await tursoShardManager.createShard("project", TEST_SCOPE_HASH, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const vector = new Float32Array(768);
    vector[0] = 1;
    await tursoVectorSearch.insertVector(db, {
      id: "mem_missing_meta_1",
      content: "must not be quarantined",
      vector,
      containerTag: `opencode_project_${TEST_SCOPE_HASH}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await db.run(`DELETE FROM shard_metadata WHERE key = 'embedding_dimensions'`);

    await expect(tursoShardManager.getWriteShard("project", TEST_SCOPE_HASH)).rejects.toThrow(
      /left untouched/
    );

    expect(existsSync(shard.dbPath)).toBe(true);
    const count = await db.get(`SELECT COUNT(*) AS count FROM memories`);
    expect(Number(count?.count)).toBe(1);
  });

  it("rejects writes on embedding fingerprint mismatch without moving data", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-shard-protect-fp-"));

    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 768;
    CONFIG.embeddingUseTaskPrefixes = true;

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
    const { computeEmbeddingConfigFingerprint, EMBEDDING_CONFIG_FINGERPRINT_KEY } =
      await import("../../src/embedding/embedding.js");

    const shard = await tursoShardManager.createShard("project", TEST_SCOPE_HASH, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const vector = new Float32Array(768);
    vector[0] = 1;
    await tursoVectorSearch.insertVector(db, {
      id: "mem_fp_protected_1",
      content: "must remain available for fingerprint migration",
      vector,
      containerTag: `opencode_project_${TEST_SCOPE_HASH}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const stale = computeEmbeddingConfigFingerprint({ useTaskPrefixes: false });
    await db.run(`INSERT OR REPLACE INTO shard_metadata (key, value) VALUES (?, ?)`, [
      EMBEDDING_CONFIG_FINGERPRINT_KEY,
      stale,
    ]);

    await expect(tursoShardManager.getWriteShard("project", TEST_SCOPE_HASH)).rejects.toThrow(
      /left untouched/
    );

    expect(existsSync(shard.dbPath)).toBe(true);
    const count = await db.get(`SELECT COUNT(*) AS count FROM memories`);
    expect(Number(count?.count)).toBe(1);
  });
});
