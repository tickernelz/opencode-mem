import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "../../src/config.js";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";
import { tursoShardManager as shards } from "../../src/storage/turso/shard-manager.js";
import type { TursoDb } from "../../src/storage/turso/turso-db.js";
import { tursoVectorSearch as search } from "../../src/storage/turso/vector-search.js";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";

describe("Turso memory maintenance", () => {
  let previousPath: string;
  let baseDir: string;
  let db: TursoDb;
  let shardId: number;

  beforeEach(async () => {
    previousPath = CONFIG.storagePath;
    baseDir = mkdtempSync(join(tmpdir(), "turso-maintenance-"));
    CONFIG.storagePath = baseDir;
    const shard = await shards.createShard("project", "abcdef0123456789", 0);
    shardId = shard.id;
    db = await tursoConnectionManager.getConnection(shard.dbPath);
  });

  afterEach(async () => {
    CONFIG.storagePath = previousPath;
    await cleanupTursoTestDirectory(baseDir);
  });

  async function insert(...ids: string[]) {
    const vector = new Float32Array(CONFIG.embeddingDimensions).fill(1);
    for (const id of ids) {
      await search.insertVector(db, {
        id,
        content: id,
        vector,
        tagsVector: vector,
        containerTag: "project",
        sessionId: "session",
        createdAt: 1,
        updatedAt: 2,
      });
    }
  }

  it("lists all non-vector fields while retaining both blobs for full reads", async () => {
    await insert("a");
    const [full] = await search.getAllMemories(db);
    const { vector, tags_vector, ...fields } = full!;
    expect(vector).toBeTruthy();
    expect(tags_vector).toBeTruthy();
    expect(await search.listMemories(db, "project", 1)).toEqual([fields]);
  });

  it("reports only changed IDs when trash is restored or refreshed before a batch", async () => {
    await insert("a", "b", "c", "d");
    await db.run("UPDATE memories SET deleted_at = 10");
    const batch = db.batch.bind(db);
    let statements = 0;
    db.batch = async (entries, mode) => {
      statements += entries.length;
      await db.run("UPDATE memories SET deleted_at = NULL WHERE id = 'b'");
      await db.run("UPDATE memories SET deleted_at = 20 WHERE id = 'c'");
      return batch(entries, mode);
    };
    expect((await search.purgeDeletedBefore(db, 20)).sort()).toEqual(["a", "d"]);
    expect(statements).toBe(4);
    expect(await db.all("SELECT id FROM memories ORDER BY id")).toEqual([{ id: "b" }, { id: "c" }]);
  });

  it("retries failed batches entry by entry with the same cutoff guard", async () => {
    await insert("a", "b", "c");
    await db.run("UPDATE memories SET deleted_at = 10");
    const run = db.run.bind(db);
    db.batch = async () => {
      await run("UPDATE memories SET deleted_at = NULL WHERE id = 'b'");
      throw new Error("batch rolled back");
    };
    db.run = async (sql, args) => {
      if (Array.isArray(args) && args[0] === "a") throw new Error("broken index key");
      return run(sql, args);
    };
    expect(await search.purgeDeletedBefore(db, 20)).toEqual(["c"]);
    expect(await db.all("SELECT id FROM memories ORDER BY id")).toEqual([{ id: "a" }, { id: "b" }]);
  });

  it("decrements by the actual purge count without underflow", async () => {
    await shards.setVectorCount(shardId, 5);
    await shards.decrementVectorCountBy(shardId, 3);
    await shards.decrementVectorCountBy(shardId, 0);
    expect((await shards.getShardById(shardId))?.vectorCount).toBe(2);
    await shards.decrementVectorCount(shardId);
    expect((await shards.getShardById(shardId))?.vectorCount).toBe(1);
    await shards.decrementVectorCountBy(shardId, 9);
    expect((await shards.getShardById(shardId))?.vectorCount).toBe(0);
    for (const invalid of [-1, 0.5, NaN]) {
      await expect(shards.decrementVectorCountBy(shardId, invalid)).rejects.toThrow(
        /Invalid vector count/
      );
    }
  });
});
