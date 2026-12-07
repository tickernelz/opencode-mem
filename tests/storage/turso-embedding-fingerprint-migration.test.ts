import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";

const SCOPE_HASH = "fedcba9876543210";

describe("embedding config fingerprint migration", () => {
  let baseDir: string;
  let restoreEmbedding: (() => void) | undefined;

  afterEach(async () => {
    restoreEmbedding?.();
    restoreEmbedding = undefined;
    await cleanupTursoTestDirectory(baseDir);
  });

  async function createShardWithoutFingerprint(options?: { useTaskPrefixes?: boolean }) {
    baseDir = mkdtempSync(join(tmpdir(), "turso-embed-fp-"));
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 4;
    CONFIG.embeddingUseTaskPrefixes = options?.useTaskPrefixes ?? false;
    CONFIG.databaseEncryptionEnabled = false;
    CONFIG.databaseEncryptionKey = undefined;

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
    const { EMBEDDING_CONFIG_FINGERPRINT_KEY } = await import("../../src/embedding/embedding.js");

    const shard = await tursoShardManager.createShard("project", SCOPE_HASH, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    await tursoVectorSearch.insertVector(db, {
      id: "mem_fp_1",
      content: "fingerprint probe",
      vector: new Float32Array([1, 0, 0, 0]),
      tagsVector: new Float32Array([0, 1, 0, 0]),
      containerTag: `opencode_project_${SCOPE_HASH}`,
      type: "project",
      createdAt: 1,
      updatedAt: 1,
    });
    await tursoShardManager.incrementVectorCount(shard.id);
    // Simulate a 2.x shard that only stored dims + model.
    await db.run(`DELETE FROM shard_metadata WHERE key = ?`, [EMBEDDING_CONFIG_FINGERPRINT_KEY]);
    return { shard, db, CONFIG };
  }

  async function stubEmbedding() {
    const { embeddingService } = await import("../../src/embedding/embedding.js");
    const service = embeddingService as any;
    const original = {
      warmup: service.warmup,
      clearCache: service.clearCache,
      embedWithTimeout: service.embedWithTimeout,
    };
    service.warmup = async () => {};
    service.clearCache = () => {};
    service.embedWithTimeout = async () => new Float32Array([1, 0, 0, 0]);
    restoreEmbedding = () => Object.assign(service, original);
  }

  it("detects legacy shards when task prefixes are enabled", async () => {
    const { CONFIG } = await createShardWithoutFingerprint({ useTaskPrefixes: false });
    CONFIG.embeddingUseTaskPrefixes = true;

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.detectDimensionMismatch();

    expect(result.needsMigration).toBe(true);
    expect(result.shardMismatches).toHaveLength(1);
    expect(result.shardMismatches[0]?.reason).toBe("embedding_config");
    expect(result.configFingerprint).toBeTruthy();
  });

  it("does not flag legacy shards when task prefixes stay disabled", async () => {
    await createShardWithoutFingerprint({ useTaskPrefixes: false });

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.detectDimensionMismatch();

    expect(result.needsMigration).toBe(false);
    expect(result.shardMismatches).toHaveLength(0);
  });

  it("detects an explicit stored fingerprint mismatch at the same dimensions", async () => {
    const { db, CONFIG } = await createShardWithoutFingerprint({ useTaskPrefixes: true });
    const { computeEmbeddingConfigFingerprint, EMBEDDING_CONFIG_FINGERPRINT_KEY } =
      await import("../../src/embedding/embedding.js");

    const stale = computeEmbeddingConfigFingerprint({
      useTaskPrefixes: false,
      dimensions: CONFIG.embeddingDimensions,
      model: CONFIG.embeddingModel,
    });
    await db.run(`INSERT OR REPLACE INTO shard_metadata (key, value) VALUES (?, ?)`, [
      EMBEDDING_CONFIG_FINGERPRINT_KEY,
      stale,
    ]);

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.detectDimensionMismatch();

    expect(result.needsMigration).toBe(true);
    expect(result.shardMismatches[0]?.reason).toBe("embedding_config");
    expect(result.shardMismatches[0]?.storedFingerprint).toBe(stale);
  });

  it("writes fingerprint during re-embed and clears the mismatch", async () => {
    const { shard, CONFIG } = await createShardWithoutFingerprint({
      useTaskPrefixes: false,
    });
    CONFIG.embeddingUseTaskPrefixes = true;
    await stubEmbedding();

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const { computeEmbeddingConfigFingerprint, EMBEDDING_CONFIG_FINGERPRINT_KEY } =
      await import("../../src/embedding/embedding.js");

    const before = await migrationService.detectDimensionMismatch();
    expect(before.needsMigration).toBe(true);

    const migrated = await migrationService.migrateToNewModel("re-embed");
    expect(migrated.success).toBe(true);
    expect(migrated.reEmbeddedMemories).toBe(1);

    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const row = await db.get(`SELECT value FROM shard_metadata WHERE key = ?`, [
      EMBEDDING_CONFIG_FINGERPRINT_KEY,
    ]);
    expect(String(row?.value)).toBe(computeEmbeddingConfigFingerprint());

    const after = await migrationService.detectDimensionMismatch();
    expect(after.needsMigration).toBe(false);
  });

  it("treats legacy baai/bge-m3 metadata as compatible with Xenova/bge-m3", async () => {
    const { shard, db, CONFIG } = await createShardWithoutFingerprint({
      useTaskPrefixes: false,
    });
    const previous = {
      model: CONFIG.embeddingModel,
      pooling: CONFIG.embeddingPooling,
      dtype: CONFIG.embeddingDtype,
      queryPrefix: CONFIG.embeddingQueryPrefix,
      documentPrefix: CONFIG.embeddingDocumentPrefix,
    };
    // Keep dims at the test vector size (4) so ensureTursoReady does not rewrite
    // the shard as a legacy dimension mismatch; only the model id differs.
    CONFIG.embeddingModel = "Xenova/bge-m3";
    CONFIG.embeddingPooling = "cls";
    CONFIG.embeddingDtype = "q8";
    CONFIG.embeddingQueryPrefix = "";
    CONFIG.embeddingDocumentPrefix = "";
    await db.run(`INSERT OR REPLACE INTO shard_metadata (key, value) VALUES (?, ?)`, [
      "embedding_model",
      "baai/bge-m3",
    ]);

    try {
      const { migrationService } = await import("../../src/memory/migration-service.js");
      const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
      const { computeEmbeddingConfigFingerprint, EMBEDDING_CONFIG_FINGERPRINT_KEY } =
        await import("../../src/embedding/embedding.js");
      const detect = await migrationService.detectDimensionMismatch();
      expect(detect.needsMigration).toBe(false);
      expect(detect.shardMismatches).toHaveLength(0);

      const writeShard = await tursoShardManager.getWriteShard("project", SCOPE_HASH);
      expect(writeShard.id).toBe(shard.id);

      const modelRow = await db.get(`SELECT value FROM shard_metadata WHERE key = ?`, [
        "embedding_model",
      ]);
      const fingerprintRow = await db.get(`SELECT value FROM shard_metadata WHERE key = ?`, [
        EMBEDDING_CONFIG_FINGERPRINT_KEY,
      ]);
      expect(String(modelRow?.value)).toBe("Xenova/bge-m3");
      expect(String(fingerprintRow?.value)).toBe(computeEmbeddingConfigFingerprint());
    } finally {
      Object.assign(CONFIG, previous);
    }
  });

  it("still flags a custom org basename as an embedding config mismatch", async () => {
    const { db, CONFIG } = await createShardWithoutFingerprint({
      useTaskPrefixes: false,
    });
    const previous = {
      model: CONFIG.embeddingModel,
      pooling: CONFIG.embeddingPooling,
      dtype: CONFIG.embeddingDtype,
      queryPrefix: CONFIG.embeddingQueryPrefix,
      documentPrefix: CONFIG.embeddingDocumentPrefix,
    };
    CONFIG.embeddingModel = "Xenova/bge-m3";
    CONFIG.embeddingPooling = "cls";
    CONFIG.embeddingDtype = "q8";
    CONFIG.embeddingQueryPrefix = "";
    CONFIG.embeddingDocumentPrefix = "";
    await db.run(`INSERT OR REPLACE INTO shard_metadata (key, value) VALUES (?, ?)`, [
      "embedding_model",
      "my-org/bge-m3",
    ]);

    try {
      const { migrationService } = await import("../../src/memory/migration-service.js");
      const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
      const detect = await migrationService.detectDimensionMismatch();
      expect(detect.needsMigration).toBe(true);
      expect(detect.shardMismatches[0]?.reason).toBe("embedding_config");

      await expect(tursoShardManager.getWriteShard("project", SCOPE_HASH)).rejects.toThrow(
        /embedding config mismatch/
      );
    } finally {
      Object.assign(CONFIG, previous);
    }
  });

  it("force re-embeds even when fingerprints already match", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-embed-fp-force-"));
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 4;
    CONFIG.embeddingUseTaskPrefixes = true;
    CONFIG.databaseEncryptionEnabled = false;
    CONFIG.databaseEncryptionKey = undefined;

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const shard = await tursoShardManager.createShard("project", SCOPE_HASH, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    await tursoVectorSearch.insertVector(db, {
      id: "mem_force_1",
      content: "force reembed",
      vector: new Float32Array([0, 1, 0, 0]),
      tagsVector: new Float32Array([0, 0, 1, 0]),
      containerTag: `opencode_project_${SCOPE_HASH}`,
      type: "project",
      createdAt: 1,
      updatedAt: 1,
    });
    await tursoShardManager.incrementVectorCount(shard.id);
    await stubEmbedding();

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const detect = await migrationService.detectDimensionMismatch();
    expect(detect.needsMigration).toBe(false);

    const noop = await migrationService.migrateToNewModel("re-embed");
    expect(noop.reEmbeddedMemories).toBe(0);

    const forced = await migrationService.migrateToNewModel("re-embed", undefined, {
      force: true,
    });
    expect(forced.success).toBe(true);
    expect(forced.reEmbeddedMemories).toBe(1);
  });
});
