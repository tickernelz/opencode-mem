import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import { LegacyDiskAnnError, tursoConnectionManager } from "./connection-manager.js";
import { tursoShardManager } from "./shard-manager.js";

import {
  withSqliteFileLockRetry,
  renameSqliteDatabase,
  removeSqliteDatabase,
} from "./sqlite-handle-release.js";
import { tursoVectorSearch } from "./vector-search.js";
import { blobToFloat32Array } from "./vector-utils.js";
import type { MemoryRecord } from "./types.js";
import type { TursoDb } from "./turso-db.js";

const SIDECAR_SUFFIX = ".turso-migrate.json";
export const BACKUP_SUFFIX = ".legacy.bak";

export interface ShardMigrationSidecar {
  sourceCount: number;
  expectedCount: number;
  importedCount: number;
  skippedCount: number;
  status: "pending" | "complete";
}

function sidecarPath(dbPath: string): string {
  return `${dbPath}${SIDECAR_SUFFIX}`;
}

function backupPath(dbPath: string): string {
  return `${dbPath}${BACKUP_SUFFIX}`;
}

function readSidecar(dbPath: string): ShardMigrationSidecar | null {
  const path = sidecarPath(dbPath);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as ShardMigrationSidecar;
  } catch {
    return null;
  }
}

function writeSidecar(dbPath: string, sidecar: ShardMigrationSidecar): void {
  writeFileSync(sidecarPath(dbPath), JSON.stringify(sidecar, null, 2), "utf-8");
}

export async function countMemories(db: TursoDb): Promise<number> {
  const row = await db.get(`SELECT COUNT(*) as count FROM memories`);
  return Number(row?.count ?? 0);
}

async function hasMemoriesTable(db: TursoDb): Promise<boolean> {
  const row = await db.get(`SELECT name FROM sqlite_master WHERE type='table' AND name='memories'`);
  return Boolean(row);
}

async function isTursoVectorShardReady(db: TursoDb): Promise<boolean> {
  // DiskANN indexes are not used on @tursodatabase/database; readiness is
  // F32_BLOB + vector_extract with matching embedding dimensions.
  try {
    const metaRow = await db.get(
      `SELECT value FROM shard_metadata WHERE key = 'embedding_dimensions'`
    );
    if (!metaRow?.value) {
      return false;
    }

    const storedDimensions = Number(metaRow.value);
    if (!Number.isInteger(storedDimensions) || storedDimensions <= 0) {
      return false;
    }

    const count = await countMemories(db);
    if (count === 0) {
      return true;
    }

    const probe = await db.get(`SELECT vector_extract(vector) AS extracted FROM memories LIMIT 1`);
    if (probe?.extracted == null) return false;
    const extracted = JSON.parse(String(probe.extracted)) as unknown;
    return Array.isArray(extracted) && extracted.length === storedDimensions;
  } catch {
    return false;
  }
}

export async function isShardMigrationComplete(dbPath: string): Promise<boolean> {
  const sidecar = readSidecar(dbPath);
  if (!sidecar || sidecar.status !== "complete") {
    return false;
  }

  if (!existsSync(dbPath)) {
    return false;
  }

  try {
    const db = await tursoConnectionManager.getConnection(dbPath);
    if (!(await hasMemoriesTable(db))) {
      return sidecar.expectedCount === 0;
    }
    // Counts are verified before publishing the complete sidecar. Normal
    // inserts and deletes must not invalidate that historical migration fact.
    // Sidecar alone is not enough — still require native, readable vectors.
    return isTursoVectorShardReady(db);
  } catch (error) {
    if (error instanceof LegacyDiskAnnError) throw error;
    return false;
  }
}

async function restoreFromBackup(dbPath: string): Promise<void> {
  const backup = backupPath(dbPath);
  if (!existsSync(backup)) return;

  await tursoConnectionManager.closeConnection(dbPath);

  if (existsSync(dbPath)) {
    await withSqliteFileLockRetry(() => removeSqliteDatabase(dbPath));
  }

  await withSqliteFileLockRetry(() => renameSqliteDatabase(backup, dbPath));

  const sidecarPathFile = sidecarPath(dbPath);
  if (existsSync(sidecarPathFile)) {
    unlinkSync(sidecarPathFile);
  }

  log("Legacy migration restored shard from backup", { dbPath, backup });
}

async function shouldRestoreFromBackup(dbPath: string): Promise<boolean> {
  const backup = backupPath(dbPath);
  if (!existsSync(backup)) return false;

  if (!existsSync(dbPath)) {
    return true;
  }

  try {
    const db = await tursoConnectionManager.getConnection(dbPath);
    const sidecar = readSidecar(dbPath);

    // A healthy Turso vector shard must not be overwritten by .legacy.bak,
    // except when a pending rewrite clearly did not finish importing all rows.
    if ((await hasMemoriesTable(db)) && (await isTursoVectorShardReady(db))) {
      if (sidecar?.status === "pending") {
        const count = await countMemories(db);
        if (count < sidecar.expectedCount) {
          return true;
        }
      }
      return false;
    }

    if (sidecar?.status === "complete") {
      return !(await isShardMigrationComplete(dbPath));
    }

    if (!(await hasMemoriesTable(db))) {
      return true;
    }

    const count = await countMemories(db);
    const expected = sidecar?.expectedCount ?? null;
    if (expected != null && count < expected) {
      return true;
    }
    if (sidecar?.status === "pending") {
      return true;
    }
  } catch (error) {
    // An unsupported index does not mean the active shard is corrupt.
    if (error instanceof LegacyDiskAnnError) throw error;
    return true;
  }

  return false;
}

function rowToRecord(row: Record<string, unknown>): MemoryRecord | null {
  const vector = blobToFloat32Array(row.vector);
  if (!vector) return null;

  const tagsVector = blobToFloat32Array(row.tags_vector) ?? undefined;
  return {
    id: String(row.id),
    content: String(row.content),
    vector,
    tagsVector,
    containerTag: String(row.container_tag),
    tags: row.tags ? String(row.tags) : undefined,
    type: row.type ? String(row.type) : undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    metadata: row.metadata ? String(row.metadata) : undefined,
    sessionId: row.session_id ? String(row.session_id) : undefined,
    displayName: row.display_name ? String(row.display_name) : undefined,
    userName: row.user_name ? String(row.user_name) : undefined,
    userEmail: row.user_email ? String(row.user_email) : undefined,
    projectPath: row.project_path ? String(row.project_path) : undefined,
    projectName: row.project_name ? String(row.project_name) : undefined,
    gitRepoUrl: row.git_repo_url ? String(row.git_repo_url) : undefined,
  };
}

export async function migrateMemoryShard(
  dbPath: string,
  heartbeatMigrationLock: () => void
): Promise<ShardMigrationSidecar | null> {
  if (await isShardMigrationComplete(dbPath)) {
    const sidecar = readSidecar(dbPath);
    return sidecar;
  }

  if (await shouldRestoreFromBackup(dbPath)) {
    await restoreFromBackup(dbPath);
  }

  if (await isShardMigrationComplete(dbPath)) {
    return readSidecar(dbPath);
  }

  const db = await tursoConnectionManager.getConnection(dbPath);
  const hasTable = await hasMemoriesTable(db);

  if (!hasTable) {
    await tursoShardManager.initShardDb(db);
    const sidecar: ShardMigrationSidecar = {
      sourceCount: 0,
      expectedCount: 0,
      importedCount: 0,
      skippedCount: 0,
      status: "complete",
    };
    writeSidecar(dbPath, sidecar);
    return sidecar;
  }

  if (await isTursoVectorShardReady(db)) {
    const count = await countMemories(db);
    const sidecar: ShardMigrationSidecar = {
      sourceCount: count,
      expectedCount: count,
      importedCount: count,
      skippedCount: 0,
      status: "complete",
    };
    writeSidecar(dbPath, sidecar);
    return sidecar;
  }

  const rows = await db.all(`SELECT * FROM memories`);
  const records: MemoryRecord[] = [];
  const pinnedIds: string[] = [];
  /** Soft-deleted rows — insert then restore deleted_at (same pattern as re-embed). */
  const deletedAtById = new Map<string, number>();
  const skippedIds: string[] = [];

  for (const row of rows) {
    const record = rowToRecord(row);
    if (!record) {
      skippedIds.push(String(row.id));
      log("Legacy migration skipped memory without vector", { memoryId: row.id, dbPath });
      continue;
    }
    records.push(record);
    if (Number(row.is_pinned) === 1) {
      pinnedIds.push(record.id);
    }
    if (row.deleted_at != null && row.deleted_at !== "") {
      const deletedAt = Number(row.deleted_at);
      if (Number.isFinite(deletedAt)) {
        deletedAtById.set(record.id, deletedAt);
      }
    }
  }

  const sourceCount = rows.length;
  const skippedCount = skippedIds.length;

  if (skippedCount > 0) {
    throw new Error(
      `Legacy migration aborted for ${dbPath}: ${skippedCount} of ${sourceCount} memories have unreadable vectors (${skippedIds.join(", ")})`
    );
  }

  const sourceDimensions = records[0]?.vector.length ?? CONFIG.embeddingDimensions;
  if (!Number.isInteger(sourceDimensions) || sourceDimensions <= 0 || sourceDimensions > 65536) {
    throw new Error(
      `Legacy migration aborted for ${dbPath}: invalid source vector dimensions ${sourceDimensions}`
    );
  }
  const dimensionMismatches = records.filter(
    (record) =>
      record.vector.length !== sourceDimensions ||
      (record.tagsVector != null && record.tagsVector.length !== sourceDimensions)
  );
  if (dimensionMismatches.length > 0) {
    const sample = dimensionMismatches
      .slice(0, 5)
      .map(
        (record) =>
          `${record.id}(vector=${record.vector.length}` +
          (record.tagsVector ? `,tags=${record.tagsVector.length}` : "") +
          ")"
      )
      .join(", ");
    throw new Error(
      `Legacy migration aborted for ${dbPath}: ${dimensionMismatches.length} memories have inconsistent vector dimensions; expected ${sourceDimensions} (${sample})`
    );
  }

  const expectedCount = records.length;
  heartbeatMigrationLock();
  writeSidecar(dbPath, {
    sourceCount,
    expectedCount,
    importedCount: 0,
    skippedCount,
    status: "pending",
  });

  const backup = backupPath(dbPath);
  await tursoConnectionManager.closeConnection(dbPath);
  heartbeatMigrationLock();
  if (existsSync(dbPath)) {
    await withSqliteFileLockRetry(() => renameSqliteDatabase(dbPath, backup));
  }

  const freshDb = await tursoConnectionManager.getConnection(dbPath);
  const sourceModel =
    sourceDimensions === CONFIG.embeddingDimensions ? CONFIG.embeddingModel : "legacy-unknown";
  await tursoShardManager.initShardDb(freshDb, sourceDimensions, sourceModel);

  const BATCH_SIZE = 50;
  await freshDb.transaction("write", async (tx) => {
    for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
      const batch = records.slice(offset, offset + BATCH_SIZE);
      for (const record of batch) {
        await tursoVectorSearch.insertVectorInTransaction(tx, record);
      }
      heartbeatMigrationLock();
    }
    for (const memoryId of pinnedIds) {
      await tx.execute({
        sql: `UPDATE memories SET is_pinned = 1 WHERE id = ?`,
        args: [memoryId],
      });
    }
    for (const [memoryId, deletedAt] of deletedAtById) {
      await tx.execute({
        sql: `UPDATE memories SET deleted_at = ? WHERE id = ?`,
        args: [deletedAt, memoryId],
      });
    }
  });

  const importedCount = await countMemories(freshDb);
  if (importedCount !== expectedCount) {
    throw new Error(
      `Legacy migration count mismatch for ${dbPath}: expected ${expectedCount}, got ${importedCount}`
    );
  }

  const completedSidecar: ShardMigrationSidecar = {
    sourceCount,
    expectedCount,
    importedCount,
    skippedCount,
    status: "complete",
  };
  heartbeatMigrationLock();
  writeSidecar(dbPath, completedSidecar);

  log("Legacy memory shard migrated to Turso vectors", {
    dbPath,
    memories: expectedCount,
    backupPath: backup,
  });

  return completedSidecar;
}
