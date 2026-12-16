import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";

const SCOPE_HASH = "0123456789abcdef";

// Windows CI can spend more than 5s on shard I/O. A timed-out migration
// keeps running and blocks the next test on the shared migration service.
function reembedTest(name: string, run: () => Promise<void>) {
  it(name, run, process.platform === "win32" ? 20_000 : undefined);
}

describe("turso re-embed migration safety", () => {
  let baseDir: string;
  let restoreEmbedding: (() => void) | undefined;

  afterEach(async () => {
    restoreEmbedding?.();
    restoreEmbedding = undefined;
    await cleanupTursoTestDirectory(baseDir);
  });

  async function createSourceShard() {
    baseDir = mkdtempSync(join(tmpdir(), "turso-reembed-"));
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 2;
    CONFIG.databaseEncryptionEnabled = false;
    CONFIG.databaseEncryptionKey = undefined;

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const shard = await tursoShardManager.createShard("project", SCOPE_HASH, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    for (const [index, id] of ["mem_one", "mem_two"].entries()) {
      await tursoVectorSearch.insertVector(db, {
        id,
        content: `content ${index}`,
        vector: new Float32Array([1, index]),
        tagsVector: new Float32Array([0, 1]),
        containerTag: `opencode_project_${SCOPE_HASH}`,
        tags: "alpha,beta",
        type: "project",
        createdAt: 100 + index,
        updatedAt: 200 + index,
        metadata: JSON.stringify({ source: "test", index }),
        displayName: `Memory ${index}`,
        projectPath: `/project/${index}`,
      });
      await tursoShardManager.incrementVectorCount(shard.id);
    }
    await tursoVectorSearch.pinMemory(db, "mem_one");
    return shard;
  }

  async function stubEmbedding(failOn?: string) {
    const { embeddingService } = await import("../../src/embedding/embedding.js");
    const service = embeddingService as any;
    const original = {
      warmup: service.warmup,
      clearCache: service.clearCache,
      embedWithTimeout: service.embedWithTimeout,
    };
    service.warmup = async () => {};
    service.clearCache = () => {};
    service.embedWithTimeout = async (text: string) => {
      if (failOn && text.includes(failOn)) throw new Error("synthetic embedding failure");
      return new Float32Array([1, 0, 0, 0]);
    };
    restoreEmbedding = () => Object.assign(service, original);
  }

  reembedTest("stages a complete replacement and preserves metadata, tags, and pins", async () => {
    const shard = await createSourceShard();
    await stubEmbedding();
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.embeddingDimensions = 4;

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.migrateToNewModel("re-embed");

    expect(result.success).toBe(true);
    expect(result.deletedShards).toBe(0);
    expect(result.reEmbeddedMemories).toBe(2);
    expect(
      readdirSync(join(baseDir, "projects")).some((name) => name.includes(".pre-reembed-"))
    ).toBe(true);

    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const rows = await db.all(
      `SELECT *, vector_extract(vector) AS vector_json FROM memories ORDER BY id`
    );
    expect(rows).toHaveLength(2);
    expect(String(rows[0]?.tags)).toBe("alpha,beta");
    expect(String(rows[0]?.display_name)).toBe("Memory 0");
    expect(Number(rows[0]?.is_pinned)).toBe(1);
    expect(JSON.parse(String(rows[0]?.vector_json))).toHaveLength(4);
    const metadata = await db.get(
      `SELECT value FROM shard_metadata WHERE key = 'embedding_dimensions'`
    );
    expect(Number(metadata?.value)).toBe(4);
    const { computeEmbeddingConfigFingerprint, EMBEDDING_CONFIG_FINGERPRINT_KEY } =
      await import("../../src/embedding/embedding.js");
    const fingerprint = await db.get(`SELECT value FROM shard_metadata WHERE key = ?`, [
      EMBEDDING_CONFIG_FINGERPRINT_KEY,
    ]);
    expect(String(fingerprint?.value)).toBe(computeEmbeddingConfigFingerprint());
  });

  reembedTest("preserves session_id and soft-deleted trash across re-embed", async () => {
    const shard = await createSourceShard();
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
    const source = await tursoConnectionManager.getConnection(shard.dbPath);
    await source.run(`UPDATE memories SET session_id = ? WHERE id = ?`, ["ses_keep", "mem_one"]);
    await source.run(`UPDATE memories SET session_id = ? WHERE id = ?`, ["ses_trash", "mem_two"]);
    await tursoVectorSearch.softDeleteVector(source, "mem_two");
    const trashBefore = await source.get(`SELECT deleted_at FROM memories WHERE id = ?`, [
      "mem_two",
    ]);
    expect(trashBefore?.deleted_at).not.toBeNull();

    await stubEmbedding();
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.embeddingDimensions = 4;

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.migrateToNewModel("re-embed");
    expect(result.success).toBe(true);
    expect(result.reEmbeddedMemories).toBe(2);

    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const active = await db.get(`SELECT session_id, deleted_at FROM memories WHERE id = ?`, [
      "mem_one",
    ]);
    expect(active?.session_id).toBe("ses_keep");
    expect(active?.deleted_at).toBeNull();
    const trash = await db.get(`SELECT session_id, deleted_at FROM memories WHERE id = ?`, [
      "mem_two",
    ]);
    expect(trash?.session_id).toBe("ses_trash");
    expect(trash?.deleted_at).not.toBeNull();
  });

  reembedTest("leaves the source shard untouched when any embedding fails", async () => {
    const shard = await createSourceShard();
    await stubEmbedding("content 1");
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.embeddingDimensions = 4;

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.migrateToNewModel("re-embed");

    expect(result.success).toBe(false);
    expect(result.error).toContain("synthetic embedding failure");
    expect(
      readdirSync(join(baseDir, "projects")).some((name) => name.includes(".pre-reembed-"))
    ).toBe(false);

    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const count = await db.get(`SELECT COUNT(*) AS count FROM memories`);
    expect(Number(count?.count)).toBe(2);
    const metadata = await db.get(
      `SELECT value FROM shard_metadata WHERE key = 'embedding_dimensions'`
    );
    expect(Number(metadata?.value)).toBe(2);
  });

  for (const loseLock of [false, true]) {
    reembedTest(`heartbeats re-embed progress (ownership lost: ${loseLock})`, async () => {
      const shard = await createSourceShard();
      await stubEmbedding();
      const { CONFIG } = await import("../../src/config.js");
      CONFIG.embeddingDimensions = 4;
      const { TURSO_LOCK_STALE_MS } = await import("../../src/storage/turso/operation-lock.js");
      const oldTimestamp = new Date(Date.now() - TURSO_LOCK_STALE_MS - 60_000).toISOString();
      const lockPath = join(baseDir, ".turso-operation.lock");
      const { migrationService } = await import("../../src/memory/migration-service.js");
      const result = await migrationService.migrateToNewModel("re-embed", (progress) => {
        if (progress.phase !== "re-embedding") return;
        if (progress.processed === 1) {
          const lock = JSON.parse(readFileSync(lockPath, "utf-8"));
          writeFileSync(
            lockPath,
            JSON.stringify({
              ...lock,
              id: loseLock ? "foreign-acquisition" : lock.id,
              pid: loseLock ? 2147483647 : process.pid,
              timestamp: oldTimestamp,
            })
          );
        } else if (progress.processed === 2) {
          const lock = JSON.parse(readFileSync(lockPath, "utf-8"));
          expect(Date.parse(lock.timestamp)).toBeGreaterThan(Date.parse(oldTimestamp));
        }
      });
      expect(result.success).toBe(!loseLock);
      if (loseLock) {
        expect(result.error).toContain("ownership lost");
        expect(JSON.parse(readFileSync(lockPath, "utf-8")).pid).toBe(2147483647);
        const { tursoConnectionManager } =
          await import("../../src/storage/turso/connection-manager.js");
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const row = await db.get("SELECT vector_extract(vector) AS vector FROM memories LIMIT 1");
        expect(JSON.parse(String(row?.vector))).toHaveLength(2);
      }
    });
  }

  reembedTest("preserves a successor re-embed journal after ownership loss", async () => {
    const shard = await createSourceShard();
    await stubEmbedding();
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.embeddingDimensions = 4;
    const { TURSO_LOCK_STALE_MS } = await import("../../src/storage/turso/operation-lock.js");
    const lockPath = join(baseDir, ".turso-operation.lock");
    const statePath = `${shard.dbPath}.reembed-swap.json`;
    const successorJournal = {
      dbPath: shard.dbPath,
      stagedPath: `${shard.dbPath}.reembed-successor.tmp`,
      backupPath: `${shard.dbPath}.pre-reembed-successor.bak`,
      owner: "successor",
    };
    const originalWrite = fs.writeFileSync;
    const write = spyOn(fs, "writeFileSync").mockImplementation(((
      ...args: Parameters<typeof originalWrite>
    ) => {
      originalWrite(...args);
      const target = String(args[0]);
      if (!target.endsWith(".reembed-swap.json")) return;
      originalWrite(statePath, JSON.stringify(successorJournal), "utf-8");
      const lock = JSON.parse(readFileSync(lockPath, "utf-8"));
      originalWrite(
        lockPath,
        JSON.stringify({
          ...lock,
          id: "foreign-acquisition",
          pid: 2147483647,
          timestamp: new Date(Date.now() - TURSO_LOCK_STALE_MS - 60_000).toISOString(),
        })
      );
    }) as typeof originalWrite);

    try {
      const { migrationService } = await import("../../src/memory/migration-service.js");
      const result = await migrationService.migrateToNewModel("re-embed");
      expect(result.success).toBe(false);
      expect(result.error).toContain("ownership lost");
      expect(JSON.parse(readFileSync(statePath, "utf-8"))).toEqual(successorJournal);
    } finally {
      write.mockRestore();
    }
  });

  it("archives source shards instead of deleting them during fresh start", async () => {
    const shard = await createSourceShard();
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.embeddingDimensions = 4;

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.migrateToNewModel("fresh-start");

    expect(result.success).toBe(true);
    expect(result.deletedShards).toBe(1);
    const files = readdirSync(join(baseDir, "projects"));
    expect(files.some((name) => name.includes(".fresh-start-") && name.endsWith(".bak"))).toBe(
      true
    );
    expect(files).not.toContain(shard.dbPath.split("/").at(-1));

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    expect(await tursoShardManager.getAllShards("project", SCOPE_HASH)).toHaveLength(0);
  });

  it("recovers a crash between source backup and replacement rename", async () => {
    const shard = await createSourceShard();
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    await tursoConnectionManager.closeConnection(shard.dbPath);

    const stagedPath = `${shard.dbPath}.reembed-crash.tmp`;
    const backupPath = `${shard.dbPath}.pre-reembed-crash.bak`;
    const statePath = `${shard.dbPath}.reembed-swap.json`;
    const { renameSqliteDatabase } =
      await import("../../src/storage/turso/sqlite-handle-release.js");
    // Duplicate current DB as staged replacement, then move original to backup.
    copyFileSync(shard.dbPath, stagedPath);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${shard.dbPath}${suffix}`)) {
        copyFileSync(`${shard.dbPath}${suffix}`, `${stagedPath}${suffix}`);
      }
    }
    renameSqliteDatabase(shard.dbPath, backupPath);
    writeFileSync(
      statePath,
      JSON.stringify({ dbPath: shard.dbPath, stagedPath, backupPath }),
      "utf-8"
    );

    const { recoverInterruptedReembedSwaps } =
      await import("../../src/memory/migration-service.js");
    await recoverInterruptedReembedSwaps();

    expect(existsSync(shard.dbPath)).toBe(true);
    expect(existsSync(statePath)).toBe(false);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const count = await db.get(`SELECT COUNT(*) AS count FROM memories`);
    expect(Number(count?.count)).toBe(2);
  });

  it("keeps the staged connection leased across several idle timeouts (#546)", async () => {
    const shard = await createSourceShard();
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.embeddingDimensions = 4;
    tursoConnectionManager.setShardIdleMs(30);

    const { embeddingService } = await import("../../src/embedding/embedding.js");
    const service = embeddingService as any;
    const original = {
      warmup: service.warmup,
      clearCache: service.clearCache,
      embedWithTimeout: service.embedWithTimeout,
    };
    service.warmup = async () => {};
    service.clearCache = () => {};
    service.embedWithTimeout = async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return new Float32Array([1, 0, 0, 0]);
    };
    restoreEmbedding = () => {
      Object.assign(service, original);
      tursoConnectionManager.setShardIdleMs(600_000);
    };

    const { migrationService } = await import("../../src/memory/migration-service.js");
    const result = await migrationService.migrateToNewModel("re-embed");

    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.reEmbeddedMemories).toBe(2);

    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const count = await db.get(`SELECT COUNT(*) AS count FROM memories`);
    expect(Number(count?.count)).toBe(2);
  }, 15000);
});
