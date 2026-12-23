import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";

describe("turso keyword search", () => {
  let baseDir: string;

  afterEach(async () => {
    await cleanupTursoTestDirectory(baseDir);
  });

  it("scores a query with quotes, brackets or a question mark like the plain words", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-query-punctuation-"));

    const { CONFIG } = await import("../../src/config.js");
    const previousStoragePath = CONFIG.storagePath;
    const previousDimensions = CONFIG.embeddingDimensions;
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 8;

    try {
      const { tursoConnectionManager } =
        await import("../../src/storage/turso/connection-manager.js");
      const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
      const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

      const scopeHash = "c3d4e5f678901234";
      const containerTag = `opencode_project_${scopeHash}`;
      const shard = await tursoShardManager.createShard("project", scopeHash, 0);
      const db = await tursoConnectionManager.getConnection(shard.dbPath);

      const queryVector = new Float32Array(8);
      queryVector[0] = 1;
      const related = new Float32Array(8);
      related[0] = 0.6;
      related[1] = 0.8;

      await tursoVectorSearch.insertVector(db, {
        id: "mem_limit",
        content: "Login requests share one rate limit per account, kept in Redis.",
        tags: "rate-limiting",
        vector: related,
        containerTag,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      const search = async (query: string) => {
        const { results } = await tursoVectorSearch.searchAcrossShards(
          [shard],
          queryVector,
          containerTag,
          5,
          0.6,
          query
        );
        return results.map((hit) => [hit.id, hit.similarity]);
      };

      const plain = await search("rate limit");
      expect(plain.map(([id]) => id)).toEqual(["mem_limit"]);
      for (const query of ['"rate limit"', "`rate` (limit)", "rate: limit?"]) {
        expect(await search(query)).toEqual(plain);
      }
    } finally {
      CONFIG.storagePath = previousStoragePath;
      CONFIG.embeddingDimensions = previousDimensions;
    }
  });
});
