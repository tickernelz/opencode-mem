import { tursoConnectionManager } from "./connection-manager.js";
import { tursoShardManager } from "./shard-manager.js";
import { log } from "../../shared/logger.js";
import {
  RECALL_VECTOR_LIMIT,
  type MemoryListFilters,
  type MemorySearchOptions,
  type SearchResult,
  type ShardInfo,
} from "./types.js";
import {
  distanceToSimilarity,
  escapeLikePattern,
  parseExtractedVector,
  tokenizeChatQuery,
  tokenizeQueryText,
  vectorToJson,
} from "./vector-utils.js";
import type { TursoDb } from "./turso-db.js";
import { memoryFilter, parseMetadata } from "./memory-filter.js";

export class HybridSearch {
  protected async prepareShardDb(db: TursoDb): Promise<void> {
    await tursoShardManager.ensureShardSchema(db);
  }

  async searchInShard(
    shard: ShardInfo,
    queryVector: Float32Array,
    containerTag: string,
    limit: number,
    queryText?: string,
    options: MemorySearchOptions = {}
  ): Promise<SearchResult[]> {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    await this.prepareShardDb(db);
    const queryJson = vectorToJson(queryVector);
    // Exact cosine already returns the best-k rows; over-fetch a little so
    // content+tags+keyword candidates can merge before hybrid re-rank.
    const k = Math.max(limit * 2, 32);

    const filter = memoryFilter(containerTag, options);
    const queryWords = options.chatRecall
      ? tokenizeChatQuery(queryText)
      : tokenizeQueryText(queryText);
    const contentResults = await this.exactScanKind(
      db,
      queryJson,
      k,
      containerTag,
      "vector",
      options
    );
    const tagsResults = await this.exactScanKind(
      db,
      queryJson,
      k,
      containerTag,
      "tags_vector",
      options
    );
    const keywordScores = await this.keywordScores(db, queryWords, filter, k);

    const candidateIds = new Set<string>();
    for (const result of contentResults) candidateIds.add(result.id);
    for (const result of tagsResults) candidateIds.add(result.id);
    for (const id of keywordScores.keys()) candidateIds.add(id);

    const ids = Array.from(candidateIds);
    if (ids.length === 0) return [];

    const contentDist = new Map(contentResults.map((result) => [result.id, result.dist]));
    const tagsDist = new Map(tagsResults.map((result) => [result.id, result.dist]));
    const missingDistanceIds = ids.filter((id) => !contentDist.has(id) || !tagsDist.has(id));
    const extraDistances = await this.distancesForIds(db, queryJson, missingDistanceIds, filter);

    const placeholders = ids.map(() => "?").join(",");
    const rows = await db.all(
      `
      SELECT id, content, tags, type, created_at, updated_at, metadata, container_tag,
             display_name, user_name, user_email, project_path, project_name,
             git_repo_url, is_pinned, session_id
      FROM memories m
      WHERE id IN (${placeholders}) AND ${filter.sql}
    `,
      [...ids, ...filter.args]
    );

    const hasKeyword = queryWords.length > 0;

    const hydratedResults = rows.map((row: Record<string, unknown>) => {
      const id = String(row.id);
      const extra = extraDistances.get(id);
      const contentDistance = contentDist.has(id) ? contentDist.get(id) : extra?.contentDist;
      const tagsDistance = tagsDist.has(id) ? tagsDist.get(id) : extra?.tagsDist;
      const contentSim = distanceToSimilarity(Number(contentDistance));
      const tagsSim =
        tagsDistance == null || tagsDistance === undefined
          ? 0
          : distanceToSimilarity(Number(tagsDistance));
      const memoryTagsStr = String(row.tags || "");
      // filter(Boolean): "".split(",") → [""], and "query".includes("") is always true.
      const memoryTags = memoryTagsStr
        .split(",")
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean);

      let exactMatchBoost = 0;
      if (queryWords.length > 0 && memoryTags.length > 0) {
        const matches = queryWords.filter((word) =>
          memoryTags.some((tag) => tag.includes(word) || word.includes(tag))
        ).length;
        exactMatchBoost = matches / Math.max(queryWords.length, 1);
      }

      const keywordSim = keywordScores.get(String(row.id)) ?? 0;
      const finalTagsSim = Math.max(tagsSim, exactMatchBoost);
      // A missing tag vector is not evidence against a content match. A measured
      // zero, unlike a missing vector, still participates in the normal blend.
      const contentOnly = options.chatRecall && tagsDistance == null;
      const vectorSimilarity = contentOnly ? contentSim : contentSim * 0.6 + finalTagsSim * 0.4;
      // With query text: blend vector + keyword so keyword hits boost recall,
      // while never penalizing pure semantic matches when keywordSim is 0 (#524).
      const hybridSimilarity = contentOnly
        ? contentSim * 0.8 + Math.max(keywordSim, exactMatchBoost) * 0.2
        : contentSim * 0.5 + finalTagsSim * 0.3 + keywordSim * 0.2;
      const similarity = hasKeyword
        ? Math.max(vectorSimilarity, hybridSimilarity)
        : vectorSimilarity;

      return {
        id,
        memory: String(row.content),
        similarity,
        createdAt: Number(row.created_at),
        updatedAt: row.updated_at == null ? undefined : Number(row.updated_at),
        memoryType: row.type ? String(row.type) : undefined,
        tags: memoryTagsStr ? memoryTagsStr.split(",") : [],
        metadata: parseMetadata(row.metadata),
        containerTag: String(row.container_tag),
        sessionId: row.session_id ? String(row.session_id) : undefined,
        displayName: row.display_name ? String(row.display_name) : undefined,
        userName: row.user_name ? String(row.user_name) : undefined,
        userEmail: row.user_email ? String(row.user_email) : undefined,
        projectPath: row.project_path ? String(row.project_path) : undefined,
        projectName: row.project_name ? String(row.project_name) : undefined,
        gitRepoUrl: row.git_repo_url ? String(row.git_repo_url) : undefined,
        isPinned: row.is_pinned,
      };
    });

    hydratedResults.sort((a, b) => b.similarity - a.similarity);
    return hydratedResults.slice(0, Math.max(0, limit));
  }

  /**
   * Keyword recall for hybrid ranking.
   * `@tursodatabase/database` does not ship FTS5, so we use tokenized LIKE
   * over content/tags (bounded tokens, ESCAPE-safe).
   */
  private async keywordScores(
    db: TursoDb,
    tokens: string[],
    filter: ReturnType<typeof memoryFilter>,
    limit: number
  ): Promise<Map<string, number>> {
    if (tokens.length === 0) return new Map();

    const selects: string[] = [];
    const args: Array<string | number> = [];
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (!token) continue;
      const pattern = `%${escapeLikePattern(token)}%`;
      selects.push(`
        SELECT id, ${index} AS token_index FROM (
          SELECT id FROM memories m
          WHERE ${filter.sql}
            AND (content LIKE ? ESCAPE '\\' OR IFNULL(tags, '') LIKE ? ESCAPE '\\')
          LIMIT ?
        )
      `);
      args.push(...filter.args, pattern, pattern, limit);
    }

    if (selects.length === 0) return new Map();
    const rows = await db.all(selects.join(" UNION ALL "), args);
    const scores = new Map<string, number>();
    const seen = new Set<string>();
    for (const row of rows) {
      const id = String(row.id);
      const key = `${id}:${Number(row.token_index)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      scores.set(id, (scores.get(id) ?? 0) + 1 / tokens.length);
    }
    return scores;
  }

  /**
   * Distances for candidates the top-k scans did not already measure
   * (keyword-only hits, or a side missing from the other scan).
   */
  private async distancesForIds(
    db: TursoDb,
    queryJson: string,
    ids: string[],
    filter: ReturnType<typeof memoryFilter>
  ): Promise<Map<string, { contentDist: number | null; tagsDist: number | null }>> {
    const distances = new Map<string, { contentDist: number | null; tagsDist: number | null }>();
    if (ids.length === 0) return distances;

    const placeholders = ids.map(() => "?").join(",");
    const rows = await db.all(
      `
        SELECT id,
               vector_distance_cos(vector, vector32(?)) AS content_dist,
               CASE WHEN tags_vector IS NOT NULL
                 THEN vector_distance_cos(tags_vector, vector32(?))
                 ELSE NULL END AS tags_dist
        FROM memories m
        WHERE id IN (${placeholders}) AND ${filter.sql}
      `,
      [queryJson, queryJson, ...ids, ...filter.args]
    );

    for (const row of rows) {
      distances.set(String(row.id), {
        contentDist: row.content_dist == null ? null : Number(row.content_dist),
        tagsDist: row.tags_dist == null ? null : Number(row.tags_dist),
      });
    }
    return distances;
  }

  private async exactScanKind(
    db: TursoDb,
    queryJson: string,
    k: number,
    containerTag: string,
    columnName: "vector" | "tags_vector",
    options: MemoryListFilters = {}
  ): Promise<Array<{ id: string; dist: number }>> {
    const filter = memoryFilter(containerTag, options);
    const rows = await db.all(
      `
        SELECT m.id AS id, vector_distance_cos(m.${columnName}, vector32(?)) AS dist
        FROM memories m
        WHERE m.${columnName} IS NOT NULL AND ${filter.sql}
        ORDER BY dist ASC
        LIMIT ?
      `,
      [queryJson, ...filter.args, k]
    );

    return rows.map((row) => ({
      id: String(row.id),
      dist: Number(row.dist),
    }));
  }

  async searchAcrossShards(
    shards: ShardInfo[],
    queryVector: Float32Array,
    containerTag: string,
    limit: number,
    similarityThreshold: number,
    queryText?: string,
    options: MemorySearchOptions = {}
  ): Promise<{ results: SearchResult[]; warnings: string[] }> {
    const shardErrors: Array<{ shardId: number; error: string }> = [];

    const shardPromises = shards.map(async (shard) => {
      try {
        return await this.searchInShard(
          shard,
          queryVector,
          containerTag,
          limit,
          queryText,
          options
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log("Shard search error", { shardId: shard.id, error: message });
        shardErrors.push({ shardId: shard.id, error: message });
        return [];
      }
    });

    const resultsArray = await Promise.all(shardPromises);

    if (shardErrors.length > 0 && shardErrors.length === shards.length) {
      throw new Error(
        `Vector search failed on all shards: ${shardErrors.map((entry) => `${entry.shardId}: ${entry.error}`).join("; ")}`
      );
    }

    const warnings =
      shardErrors.length > 0
        ? [
            `Vector search completed with partial shard failures (${shardErrors.length}/${shards.length}): ${shardErrors
              .map((entry) => `${entry.shardId}: ${entry.error}`)
              .join("; ")}`,
          ]
        : [];

    if (warnings.length > 0) {
      log("Vector search completed with partial shard failures", {
        failedShards: shardErrors,
        totalShards: shards.length,
      });
    }

    const allResults = resultsArray.flat();
    allResults.sort((a, b) => b.similarity - a.similarity);
    const results = allResults
      .filter((result) => result.similarity >= similarityThreshold)
      .slice(0, limit);
    // Fetch vectors only for global finalists, never the full keyword candidate pool.
    if (options.chatRecall && results.length > 1) {
      const finalists = new Set(results.slice(0, RECALL_VECTOR_LIMIT));
      const filter = memoryFilter(containerTag, options);
      await Promise.all(
        resultsArray.map(async (rows, index) => {
          const selected = rows.filter((row) => finalists.has(row));
          if (!selected.length) return;
          try {
            const db = await tursoConnectionManager.getConnection(shards[index]!.dbPath);
            const ids = selected.map((row) => row.id);
            const vectors = await db.all(
              `SELECT id, vector_extract(vector) AS embedding FROM memories m
             WHERE id IN (${ids.map(() => "?").join(",")}) AND ${filter.sql}`,
              [...ids, ...filter.args]
            );
            for (const row of vectors) {
              const hit = selected.find((result) => result.id === row.id);
              const vector = parseExtractedVector(row.embedding);
              if (hit && vector) hit.recallVector = vector;
            }
          } catch {
            // Diversity is optional: keep successful search hits if a shard closes meanwhile.
            log("memory recall: vector reranking unavailable", { shardId: shards[index]!.id });
          }
        })
      );
    }
    return { results, warnings };
  }
}
