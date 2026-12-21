import { isIdxDeleteMismatchError } from "./error-classifiers.js";
import { log } from "../../shared/logger.js";
import type { MemoryListFilters, MemoryRecord } from "./types.js";
import { parseSessionIdFromMetadata, vectorToJson } from "./vector-utils.js";
import { HybridSearch } from "./hybrid-search.js";
import { ACTIVE_MEMORY_SQL, memoryFilter, parseMetadata } from "./memory-filter.js";
export { ACTIVE_MEMORY_SQL, ACTIVE_MEMORY_ALIAS_SQL } from "./memory-filter.js";
import type { TursoDb, TursoTx } from "./turso-db.js";

const PURGE_BATCH_SIZE = 100;
const PURGE_SQL = "DELETE FROM memories WHERE id = ? AND deleted_at < ?";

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

export class TursoVectorSearch extends HybridSearch {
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
    for (let start = 0; start < rows.length; start += PURGE_BATCH_SIZE) {
      const ids = rows.slice(start, start + PURGE_BATCH_SIZE).map((row) => String(row.id));
      try {
        const results = await db.batch(ids.map((id) => ({ sql: PURGE_SQL, args: [id, cutoffMs] })));
        results.forEach((result, index) => {
          if (result.rowsAffected > 0) purged.push(ids[index]!);
        });
      } catch {
        // A failed write batch rolls back. Retry independently so a broken index key
        // cannot block the rest, retaining the cutoff guard against concurrent restores.
        for (const id of ids) {
          try {
            if ((await db.run(PURGE_SQL, [id, cutoffMs])) > 0) purged.push(id);
          } catch (error) {
            log("purgeDeletedBefore: delete error", { memoryId: id, error: String(error) });
          }
        }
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
      SELECT id, content, container_tag, tags, type, created_at, updated_at, metadata,
             display_name, user_name, user_email, project_path, project_name, git_repo_url,
             is_pinned, session_id, deleted_at
      FROM memories m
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
