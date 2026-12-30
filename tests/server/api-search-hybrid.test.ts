import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";

describe("handleSearch hybrid keyword and tag matching", () => {
  let baseDir: string;

  afterEach(async () => {
    await cleanupTursoTestDirectory(baseDir);
  });

  it("boosts exact keyword/tag matches and recalls keyword-only hits in filtered and global search", async () => {
    baseDir = mkdtempSync(join(tmpdir(), "turso-api-search-hybrid-"));

    const { CONFIG } = await import("../../src/config.js");
    const previousStoragePath = CONFIG.storagePath;
    const previousDimensions = CONFIG.embeddingDimensions;
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 8;

    const { closeTursoAndInvalidateCaches } = await import("../../src/storage/turso/lifecycle.js");
    await closeTursoAndInvalidateCaches();

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
    const { handleSearch } = await import("../../src/server/api-handlers.js");
    const { embeddingService } = await import("../../src/embedding/embedding.js");
    const { userPromptManager } =
      await import("../../src/profile/user-prompt/user-prompt-manager.js");

    const originalWarmup = embeddingService.warmup;
    const originalEmbedWithTimeout = embeddingService.embedWithTimeout;
    const originalSearchPrompts = userPromptManager.searchPrompts;

    try {
      const scopeHash = "d4e5f60718293a4b";
      const containerTag = `opencode_project_${scopeHash}`;
      const shard = await tursoShardManager.createShard("project", scopeHash, 0);
      const db = await tursoConnectionManager.getConnection(shard.dbPath);

      const queryVector = new Float32Array(8);
      queryVector[0] = 1;

      const semanticVec = new Float32Array(8);
      semanticVec[0] = 0.6;
      semanticVec[1] = 0.8;

      const keywordTagVec = new Float32Array(8);
      keywordTagVec[0] = 0.55;
      keywordTagVec[1] = Math.sqrt(1 - 0.55 * 0.55);

      const orthogonalVec = new Float32Array(8);
      orthogonalVec[1] = 1;

      const fillerVec = new Float32Array(8);
      fillerVec[0] = 0.3;
      fillerVec[1] = Math.sqrt(1 - 0.3 * 0.3);

      const now = Date.now();
      await tursoVectorSearch.insertVector(db, {
        id: "mem_semantic_only",
        content: "General database connection pooling notes.",
        tags: "postgres",
        vector: semanticVec,
        containerTag,
        createdAt: now,
        updatedAt: now,
      });
      await tursoVectorSearch.insertVector(db, {
        id: "mem_rate_limit",
        content: "Login requests share one rate limit per account, kept in Redis.",
        tags: "rate-limiting",
        vector: keywordTagVec,
        containerTag,
        createdAt: now - 1000,
        updatedAt: now - 1000,
      });
      await tursoVectorSearch.insertVector(db, {
        id: "mem_kw_only",
        content: "Retry policy for unique-keyword-alpha failures.",
        vector: orthogonalVec,
        containerTag,
        createdAt: now - 2000,
        updatedAt: now - 2000,
      });

      // Exceed the top-k vector scan (k = max(limit * 2, 32)) so orthogonal
      // keyword-only hits can only be recalled when queryText is forwarded.
      for (let i = 0; i < 40; i++) {
        await tursoVectorSearch.insertVector(db, {
          id: `mem_filler_${i}`,
          content: `Unrelated background note ${i}.`,
          vector: fillerVec,
          containerTag,
          createdAt: now - 3000 - i,
          updatedAt: now - 3000 - i,
        });
      }

      // Filtered search requests 20 results and scans the nearest 40 vectors.
      const nearest = await tursoVectorSearch.searchInShard(shard, queryVector, containerTag, 40);
      expect(nearest.some((item) => item.id === "mem_kw_only")).toBe(false);

      embeddingService.warmup = async () => {};
      embeddingService.embedWithTimeout = async () => queryVector;
      const promptQueries: string[] = [];
      userPromptManager.searchPrompts = async (text) => {
        promptQueries.push(text);
        return [];
      };

      for (const tagFilter of [containerTag, undefined]) {
        const ranked = await handleSearch("rate limit", tagFilter, 1, 10);
        expect(ranked.success).toBe(true);
        const items = ranked.data?.items ?? [];
        expect(items[0]?.id).toBe("mem_rate_limit");
        const semanticItem = items.find((item) => item.id === "mem_semantic_only");
        expect(semanticItem?.similarity).toBeCloseTo(0.36, 4);

        const recalled = await handleSearch("unique-keyword-alpha", tagFilter, 1, 10);
        expect(recalled.success).toBe(true);
        expect(recalled.data?.items.some((item) => item.id === "mem_kw_only")).toBe(true);
      }
      // The test shard has no project_path. Only unfiltered queries may search all prompts.
      expect(promptQueries).toEqual(["rate limit", "unique-keyword-alpha"]);
    } finally {
      embeddingService.warmup = originalWarmup;
      embeddingService.embedWithTimeout = originalEmbedWithTimeout;
      userPromptManager.searchPrompts = originalSearchPrompts;
      CONFIG.storagePath = previousStoragePath;
      CONFIG.embeddingDimensions = previousDimensions;
    }
  });
});
