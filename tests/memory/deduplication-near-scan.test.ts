import { describe, expect, it } from "bun:test";
import {
  DeduplicationService,
  findNearDuplicateGroups,
  prepareMemoriesForNearDuplicateScan,
} from "../../src/memory/deduplication-service.js";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "../../src/config.js";
import { tursoShardManager } from "../../src/storage/turso/shard-manager.js";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";
import { tursoVectorSearch } from "../../src/storage/turso/vector-search.js";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";

function vec(...values: number[]): string {
  return JSON.stringify(values);
}

describe("deduplication near-duplicate scan prep", () => {
  it("keeps distinct tag/content pairs and resolves exact and near ties by id", async () => {
    const { storagePath, embeddingDimensions, deduplicationEnabled } = CONFIG;
    const dir = mkdtempSync(join(tmpdir(), "dedup-ties-"));
    Object.assign(CONFIG, { storagePath: dir, embeddingDimensions: 8, deduplicationEnabled: true });
    try {
      const shard = await tursoShardManager.createShard("project", "f1f2f3f4f5f67890", 0);
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      for (const [id, containerTag, content] of [
        ["z", "p", "x:y"],
        ["b", "p", "other"],
        ["a", "p", "x:y"],
        ["c", "p:x", "y"],
      ] as const) {
        await tursoVectorSearch.insertVector(db, {
          id,
          containerTag,
          content,
          createdAt: 1,
          updatedAt: 1,
          vector: new Float32Array([1, id === "b" ? 0.1 : 0, 0, 0, 0, 0, 0, 0]),
        });
        await tursoShardManager.incrementVectorCount(shard.id);
      }
      const result = await new DeduplicationService().detectAndRemoveDuplicates();
      expect(result.exactDuplicatesDeleted).toBe(1);
      expect((await tursoVectorSearch.getAllMemories(db)).map((row) => row.id).sort()).toEqual([
        "a",
        "b",
        "c",
      ]);
      expect(result.nearDuplicateGroups[0]?.representative.id).toBe("a");
    } finally {
      Object.assign(CONFIG, { storagePath, embeddingDimensions, deduplicationEnabled });
      await cleanupTursoTestDirectory(dir);
    }
  });

  it("parses each vector once and groups by container tag", () => {
    const byTag = prepareMemoriesForNearDuplicateScan([
      {
        id: "a",
        content: "alpha",
        container_tag: "tag_a",
        created_at: 1,
        vector_json: vec(1, 0, 0),
      },
      {
        id: "b",
        content: "beta",
        container_tag: "tag_a",
        created_at: 2,
        vector_json: vec(0.99, 0.1, 0),
      },
      {
        id: "c",
        content: "gamma",
        container_tag: "tag_b",
        created_at: 3,
        vector_json: vec(0, 1, 0),
      },
      {
        id: "bad",
        content: "nope",
        container_tag: "tag_a",
        created_at: 4,
        vector_json: "not-json",
      },
    ]);

    expect([...byTag.keys()].sort()).toEqual(["tag_a", "tag_b"]);
    expect(byTag.get("tag_a")?.map((m) => m.id)).toEqual(["a", "b"]);
    expect(byTag.get("tag_b")?.map((m) => m.id)).toEqual(["c"]);
    expect(byTag.get("tag_a")?.[0]?.vector).toBeInstanceOf(Float32Array);
  });

  it("finds near-duplicates without re-parsing and yields during long scans", async () => {
    const byTag = prepareMemoriesForNearDuplicateScan([
      {
        id: "a",
        content: "alpha",
        container_tag: "tag_a",
        created_at: 1,
        vector_json: vec(1, 0, 0),
      },
      {
        id: "b",
        content: "beta",
        container_tag: "tag_a",
        created_at: 2,
        vector_json: vec(0.999, 0.01, 0),
      },
      {
        id: "c",
        content: "other-tag",
        container_tag: "tag_b",
        created_at: 3,
        vector_json: vec(0.999, 0.01, 0),
      },
    ]);

    const groups = await findNearDuplicateGroups(byTag, 0.9, { yieldEvery: 1 });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.representative.id).toBe("a");
    expect(groups[0]?.duplicates.map((d) => d.id)).toEqual(["b"]);
  });
});
