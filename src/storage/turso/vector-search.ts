import { tursoConnectionManager } from "./connection-manager.js";
import { tursoShardManager } from "./shard-manager.js";
import { isIdxDeleteMismatchError } from "./error-classifiers.js";
import { log } from "../../shared/logger.js";
import {
  RECALL_VECTOR_LIMIT,
  type MemoryListFilters,
  type MemorySearchOptions,
  type MemoryRecord,
  type SearchResult,
  type ShardInfo,
} from "./types.js";
import {
  distanceToSimilarity,
  escapeLikePattern,
  parseExtractedVector,
  parseSessionIdFromMetadata,
  tokenizeChatQuery,
  tokenizeQueryText,
  vectorToJson,
} from "./vector-utils.js";
import type { TursoDb, TursoTx } from "./turso-db.js";

/** Active (non-trashed) rows. Legacy DBs without deleted_at treat NULL as active. */
export const ACTIVE_MEMORY_SQL = `(deleted_at IS NULL)`;
export const ACTIVE_MEMORY_ALIAS_SQL = `(m.deleted_at IS NULL)`;

function memoryFilter(containerTag: string, filters: MemoryListFilters = {}) {
  const conditions = [ACTIVE_MEMORY_ALIAS_SQL];
  const args: Array<string | number> = [];
  if (containerTag !== "") {
    conditions.push("m.container_tag = ?");
    args.push(containerTag);
  }
  if (filters.excludePinned) conditions.push("COALESCE(m.is_pinned, 0) = 0");
  if (filters.excludeSessionId !== undefined) {
    // Indexed session_id only (schema v2+ backfill). Null/empty stays eligible.
    conditions.push("NULLIF(m.session_id, '') IS NOT ?");
    args.push(filters.excludeSessionId);
  }
  if (filters.createdAfter !== undefined) {
    conditions.push("m.created_at > ?");
    args.push(filters.createdAfter);
  }
  return { sql: conditions.join(" AND "), args };
}

function parseMetadata(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "string") return undefined;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function resolveSessionId(record: MemoryRecord): string | null {
  if (record.sessionId && record.sessionId.length > 0) return record.sessionId;
  return parseSessionIdFromMetadata(record.metadata);
}

function insertArgs(record: MemoryRecord, contentVector: string, tagsVectorJson: string | null) {
  return [
    record.id,
    record.content,
    contentVector,
    ...(tagsVectorJson ? [tagsVectorJson] : []),
    record.containerTag,
    record.tags || null,
    record.type || null,
    record.createdAt,
    record.updatedAt,
    record.metadata || null,
    resolveSessionId(record),
    record.displayName || null,
    record.userName || null,
    record.userEmail || null,
    record.projectPath || null,
    record.projectName || null,
    record.gitRepoUrl || null,
  ];
}

const INSERT_WITH_TAGS = `
  INSERT INTO memories (
    id, content, vector, tags_vector, container_tag, tags, type, created_at, updated_at,
    metadata, session_id, display_name, user_name, user_email, project_path, project_name, git_repo_url
  ) VALUES (?, ?, vector32(?), vector32(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const INSERT_WITHOUT_TAGS = `
  INSERT INTO memories (
    id, content, vector, tags_vector, container_tag, tags, type, created_at, updated_at,
    metadata, session_id, display_name, user_name, user_email, project_path, project_name, git_repo_url
  ) VALUES (?, ?, vector32(?), NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

export class TursoVectorSearch {
  private async prepareShardDb(db: TursoDb): Promise<void> {
    await tursoShardManager.ensureShardSchema(db);
  }

  async insertVectorInTransaction(tx: TursoTx, record: MemoryRecord): Promise<void> {
    const contentVector = vectorToJson(record.vector);
    if (record.tagsVector) {
      await tx.execute({
        sql: INSERT_WITH_TAGS,
        args: insertArgs(record, contentVector, vectorToJson(record.tagsVector)),
      });
      return;
    }

    await tx.execute({
      sql: INSERT_WITHOUT_TAGS,
      args: insertArgs(record, contentVector, null),
    });
  }

  async insertVector(db: TursoDb, record: MemoryRecord): Promise<void> {
    await this.prepareShardDb(db);
    const contentVector = vectorToJson(record.vector);
    if (record.tagsVector) {
      await db.execute(
        INSERT_WITH_TAGS,
        insertArgs(record, contentVector, vectorToJson(record.tagsVector))
      );
      return;
    }

    await db.execute(INSERT_WITHOUT_TAGS, insertArgs(record, contentVector, null));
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

  /**
   * Hard-delete a memory row. Returns true when the row is gone (deleted now or
   * already missing). Returns false when IdxDelete leaves the row in place —
   * callers must not decrement vector counts. Active stuck rows are soft-deleted
   * once so age cleanup stops retrying the same broken index key.
   * With preservePinned, only an unpinned row deleted by this call returns true.
   */
  async deleteVector(
    db: TursoDb,
    memoryId: string,
    {
      preservePinned = false,
      updatedBefore,
      duplicateOf,
    }: { preservePinned?: boolean; updatedBefore?: number; duplicateOf?: string } = {}
  ): Promise<boolean> {
    // Re-check maintenance eligibility on the write, not just on the earlier scan.
    let where = "id = ?";
    const args: (string | number)[] = [memoryId];
    if (preservePinned) where += " AND COALESCE(is_pinned, 0) = 0 AND deleted_at IS NULL";
    if (updatedBefore !== undefined) {
      where += " AND updated_at < ? AND deleted_at IS NULL";
      args.push(updatedBefore);
    }
    if (duplicateOf !== undefined) {
      where += ` AND EXISTS (SELECT 1 FROM memories AS kept WHERE kept.id = ? AND kept.deleted_at IS NULL
        AND kept.content = memories.content AND kept.container_tag = memories.container_tag)`;
      args.push(duplicateOf);
    }
    const guarded = preservePinned || updatedBefore !== undefined || duplicateOf !== undefined;
    try {
      const deleted = await db.run(`DELETE FROM memories WHERE ${where}`, args);
      return !guarded || deleted > 0;
    } catch (error) {
      if (!isIdxDeleteMismatchError(error)) throw error;
      // IdxDelete with the row still present means the DELETE rolled back.
      const remaining = await db.get(`SELECT id, deleted_at FROM memories WHERE id = ?`, [
        memoryId,
      ]);
      if (!remaining) return !guarded;

      // Quarantine active rows so age-based cleanup stops re-hitting the same key.
      if (remaining.deleted_at == null) {
        const now = Date.now();
        try {
          const quarantined = await db.run(
            `UPDATE memories SET deleted_at = ?, updated_at = ?
             WHERE ${where} AND deleted_at IS NULL`,
            [now, now, ...args]
          );
          if (quarantined > 0) {
            log("deleteVector: IdxDelete quarantined active row via soft-delete", {
              memoryId,
              error: String(error),
            });
          }
        } catch (quarantineError) {
          log("deleteVector: IdxDelete quarantine failed", {
            memoryId,
            error: String(quarantineError),
          });
        }
      }
      // Soft-deleted / quarantined row that cannot be hard-purged without REINDEX.
      // Return false quietly so trash purge neither fake-counts nor log-spams.
      return false;
    }
  }

  async softDeleteVector(
    db: TursoDb,
    memoryId: string,
    metaPatch?: Record<string, unknown>,
    {
      preservePinned = false,
      expectedUpdatedAt,
      deletedAt = Date.now(),
    }: { preservePinned?: boolean; expectedUpdatedAt?: number; deletedAt?: number } = {}
  ): Promise<boolean> {
    await this.prepareShardDb(db);
    const existing = await this.getMemoryById(db, memoryId, { includeDeleted: false });
    if (!existing) return false;
    const meta = parseMetadata(existing.metadata) || {};
    if (metaPatch) Object.assign(meta, metaPatch);
    const changes = await db.run(
      `UPDATE memories SET deleted_at = ?, metadata = ?, updated_at = ? WHERE id = ? AND ${ACTIVE_MEMORY_SQL}
         AND updated_at = ? AND (? = 0 OR COALESCE(is_pinned, 0) = 0)`,
      [
        deletedAt,
        JSON.stringify(meta),
        deletedAt,
        memoryId,
        expectedUpdatedAt ?? Number(existing.updated_at),
        Number(preservePinned),
      ]
    );
    return changes > 0;
  }

  async patchMemoryMetadata(
    db: TursoDb,
    memoryId: string,
    metaPatch: Record<string, unknown>,
    { preservePinned = false }: { preservePinned?: boolean } = {}
  ): Promise<boolean> {
    await this.prepareShardDb(db);
    const existing = await this.getMemoryById(db, memoryId, { includeDeleted: false });
    if (!existing) return false;
    const meta = parseMetadata(existing.metadata) || {};
    Object.assign(meta, metaPatch);
    const changes = await db.run(
      `UPDATE memories SET metadata = ?, updated_at = ? WHERE id = ? AND ${ACTIVE_MEMORY_SQL}
         AND updated_at = ? AND (? = 0 OR COALESCE(is_pinned, 0) = 0)`,
      [
        JSON.stringify(meta),
        Math.max(Date.now(), Number(existing.updated_at) + 1),
        memoryId,
        Number(existing.updated_at),
        Number(preservePinned),
      ]
    );
    return changes > 0;
  }

  async restoreVector(db: TursoDb, memoryId: string): Promise<boolean> {
    await this.prepareShardDb(db);
    const changes = await db.run(
      `UPDATE memories SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL`,
      [Date.now(), memoryId]
    );
    return changes > 0;
  }

  async listDeletedMemories(db: TursoDb, limit = 200): Promise<Record<string, unknown>[]> {
    await this.prepareShardDb(db);
    return db.all(
      `
      SELECT * FROM memories
      WHERE deleted_at IS NOT NULL
      ORDER BY deleted_at DESC
      LIMIT ?
    `,
      [limit]
    );
  }

  async purgeDeletedBefore(db: TursoDb, cutoffMs: number): Promise<string[]> {
    await this.prepareShardDb(db);
    const rows = await db.all(
      `SELECT id FROM memories WHERE deleted_at IS NOT NULL AND deleted_at < ?`,
      [cutoffMs]
    );
    const purged: string[] = [];
    for (const row of rows) {
      const id = String(row.id);
      try {
        if (await db.run("DELETE FROM memories WHERE id = ? AND deleted_at < ?", [id, cutoffMs])) {
          purged.push(id);
        }
      } catch (error) {
        log("purgeDeletedBefore: delete error", { memoryId: id, error: String(error) });
      }
    }
    return purged;
  }

  async updateVector(
    db: TursoDb,
    memoryId: string,
    vector: Float32Array,
    tagsVector?: Float32Array
  ): Promise<void> {
    const contentVector = vectorToJson(vector);
    if (tagsVector) {
      await db.execute(
        `UPDATE memories SET vector = vector32(?), tags_vector = vector32(?) WHERE id = ?`,
        [contentVector, vectorToJson(tagsVector), memoryId]
      );
    } else {
      await db.execute(
        `UPDATE memories SET vector = vector32(?), tags_vector = NULL WHERE id = ?`,
        [contentVector, memoryId]
      );
    }
  }

  async listMemories(
    db: TursoDb,
    containerTag: string,
    limit: number,
    filters: MemoryListFilters = {}
  ): Promise<Record<string, unknown>[]> {
    await this.prepareShardDb(db);
    const filter = memoryFilter(containerTag, filters);
    return db.all(
      `
      SELECT * FROM memories m
      WHERE ${filter.sql}
      ORDER BY is_pinned DESC, created_at DESC
      LIMIT ?
    `,
      [...filter.args, limit]
    );
  }

  async getAllMemories(db: TursoDb): Promise<Record<string, unknown>[]> {
    await this.prepareShardDb(db);
    return db.all(`SELECT * FROM memories WHERE ${ACTIVE_MEMORY_SQL} ORDER BY created_at DESC`);
  }

  async getAllMemoriesWithExtractedVectors(
    db: TursoDb
  ): Promise<Array<Record<string, unknown> & { vector_json: string | null }>> {
    await this.prepareShardDb(db);
    return db.all(`
      SELECT
        id,
        content,
        container_tag,
        created_at,
        is_pinned,
        vector_extract(vector) AS vector_json
      FROM memories
      WHERE ${ACTIVE_MEMORY_SQL}
      ORDER BY created_at DESC
    `);
  }

  async getMemoryById(
    db: TursoDb,
    memoryId: string,
    options: { includeDeleted?: boolean } = {}
  ): Promise<Record<string, unknown> | null> {
    await this.prepareShardDb(db);
    if (options.includeDeleted) {
      return db.get(`SELECT * FROM memories WHERE id = ?`, [memoryId]);
    }
    return db.get(`SELECT * FROM memories WHERE id = ? AND ${ACTIVE_MEMORY_SQL}`, [memoryId]);
  }

  async getMemoriesBySessionID(
    db: TursoDb,
    sessionID: string,
    limit = -1
  ): Promise<Record<string, unknown>[]> {
    await this.prepareShardDb(db);
    const rows = await db.all(
      `
      SELECT id, content, tags, metadata, container_tag, display_name, user_name, user_email,
             project_path, project_name, git_repo_url, created_at FROM memories
      WHERE ${ACTIVE_MEMORY_SQL}
        AND session_id = ?
      ORDER BY created_at DESC, id ASC LIMIT ?
    `,
      [sessionID, limit]
    );

    return rows.map((row) => ({
      ...row,
      tags: row.tags ? String(row.tags).split(",") : [],
      metadata: row.metadata ? (parseMetadata(String(row.metadata)) ?? {}) : {},
    }));
  }

  async countVectors(db: TursoDb, containerTag: string): Promise<number> {
    const row = await db.get(
      `SELECT COUNT(*) as count FROM memories WHERE container_tag = ? AND ${ACTIVE_MEMORY_SQL}`,
      [containerTag]
    );
    return Number(row?.count ?? 0);
  }

  async countAllVectors(db: TursoDb): Promise<number> {
    const row = await db.get(`SELECT COUNT(*) as count FROM memories WHERE ${ACTIVE_MEMORY_SQL}`);
    return Number(row?.count ?? 0);
  }

  async getDistinctTags(db: TursoDb): Promise<Record<string, unknown>[]> {
    return db.all(`
      SELECT DISTINCT
        container_tag,
        display_name,
        user_name,
        user_email,
        project_path,
        project_name,
        git_repo_url
      FROM memories
      WHERE ${ACTIVE_MEMORY_SQL}
    `);
  }

  async getProjectPathCounts(
    db: TursoDb
  ): Promise<Array<{ projectPath: string; count: number; containerTag: string | null }>> {
    const rows = await db.all(`
      SELECT
        project_path AS project_path,
        container_tag AS container_tag,
        COUNT(*) AS cnt
      FROM memories
      WHERE project_path IS NOT NULL AND project_path != ''
        AND ${ACTIVE_MEMORY_SQL}
      GROUP BY project_path, container_tag
      ORDER BY cnt DESC, project_path ASC
    `);
    return rows.map((row) => ({
      projectPath: String(row.project_path),
      count: Number(row.cnt ?? 0),
      containerTag: row.container_tag ? String(row.container_tag) : null,
    }));
  }

  async updateProjectAssociation(
    db: TursoDb,
    oldContainerTag: string,
    update: {
      containerTag: string;
      projectPath?: string;
      projectName?: string;
      displayName?: string;
      gitRepoUrl?: string | null;
    }
  ): Promise<number> {
    return db.run(
      `
      UPDATE memories SET
        container_tag = ?,
        project_path = ?,
        project_name = ?,
        display_name = ?,
        git_repo_url = ?
      WHERE container_tag = ?
    `,
      [
        update.containerTag,
        update.projectPath ?? null,
        update.projectName ?? null,
        update.displayName ?? null,
        update.gitRepoUrl ?? null,
        oldContainerTag,
      ]
    );
  }

  async pinMemory(db: TursoDb, memoryId: string): Promise<void> {
    await db.run(`UPDATE memories SET is_pinned = 1 WHERE id = ?`, [memoryId]);
  }

  async unpinMemory(db: TursoDb, memoryId: string): Promise<void> {
    await db.run(`UPDATE memories SET is_pinned = 0 WHERE id = ?`, [memoryId]);
  }
}

export const tursoVectorSearch = new TursoVectorSearch();
