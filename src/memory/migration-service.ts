import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import {
  computeEmbeddingConfigFingerprint,
  embeddingFingerprintsMatch,
  EMBEDDING_CONFIG_FINGERPRINT_KEY,
  resolveStoredEmbeddingFingerprint,
} from "../embedding/embedding-config-fingerprint.js";
import { embeddingService } from "../embedding/embedding.js";
import { CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import { formatTagsForEmbedding } from "../storage/turso/vector-utils.js";
import type { MemoryRecord, ShardInfo } from "../storage/turso/types.js";
import {
  acquireTursoOperationLock,
  isTursoLockOwnershipLostError,
} from "../storage/turso/operation-lock.js";
import {
  withSqliteFileLockRetry,
  renameSqliteDatabase,
  removeSqliteDatabase,
} from "../storage/turso/sqlite-handle-release.js";

const REEMBED_SWAP_SUFFIX = ".reembed-swap.json";

/** Recover shard files left mid-swap by a crashed re-embed migration. */
export async function recoverInterruptedReembedSwaps(): Promise<void> {
  if (!existsSync(CONFIG.storagePath)) {
    mkdirSync(CONFIG.storagePath, { recursive: true });
  }

  for (const dirName of ["users", "projects"] as const) {
    const dir = join(CONFIG.storagePath, dirName);
    if (!existsSync(dir)) continue;

    for (const file of readdirSync(dir)) {
      if (!file.endsWith(REEMBED_SWAP_SUFFIX)) continue;
      const statePath = join(dir, file);
      const expectedDbPath = statePath.slice(0, -REEMBED_SWAP_SUFFIX.length);
      try {
        const state = JSON.parse(readFileSync(statePath, "utf-8")) as {
          dbPath?: string;
          stagedPath?: string;
          backupPath?: string;
        };
        const stagedPath = state.stagedPath;
        const backupPath = state.backupPath;
        const valid =
          state.dbPath === expectedDbPath &&
          typeof stagedPath === "string" &&
          stagedPath.startsWith(`${expectedDbPath}.reembed-`) &&
          stagedPath.endsWith(".tmp") &&
          typeof backupPath === "string" &&
          backupPath.startsWith(`${expectedDbPath}.pre-reembed-`) &&
          backupPath.endsWith(".bak");
        if (!valid) {
          throw new Error("invalid re-embed swap state paths");
        }

        if (existsSync(expectedDbPath)) {
          if (existsSync(stagedPath)) {
            await withSqliteFileLockRetry(() => removeSqliteDatabase(stagedPath));
          }
        } else if (existsSync(stagedPath)) {
          await withSqliteFileLockRetry(() => {
            if (existsSync(expectedDbPath)) removeSqliteDatabase(expectedDbPath);
            renameSqliteDatabase(stagedPath, expectedDbPath);
          });
        } else if (existsSync(backupPath)) {
          await withSqliteFileLockRetry(() => {
            if (existsSync(expectedDbPath)) removeSqliteDatabase(expectedDbPath);
            renameSqliteDatabase(backupPath, expectedDbPath);
          });
        } else {
          throw new Error("neither staged replacement nor source backup exists");
        }
        unlinkSync(statePath);
        log("Recovered interrupted re-embed shard swap", { dbPath: expectedDbPath });
      } catch (error) {
        throw new Error(`Failed to recover re-embed swap ${statePath}: ${String(error)}`, {
          cause: error,
        });
      }
    }
  }
}

export type EmbeddingMismatchReason = "dimensions" | "embedding_config";

export interface DimensionMismatch {
  needsMigration: boolean;
  configDimensions: number;
  configModel: string;
  configFingerprint: string;
  shardMismatches: Array<{
    shardId: number;
    dbPath: string;
    storedDimensions: number;
    storedModel: string;
    storedFingerprint: string;
    reason: EmbeddingMismatchReason;
    vectorCount: number;
  }>;
}

export interface MigrateToNewModelOptions {
  force?: boolean;
}

export interface MigrationProgress {
  phase: "preparing" | "re-embedding" | "cleanup" | "complete";
  processed: number;
  total: number;
  currentShard?: string;
}

export interface MigrationResult {
  success: boolean;
  strategy: "fresh-start" | "re-embed";
  deletedShards: number;
  reEmbeddedMemories: number;
  duration: number;
  error?: string;
}

export class MigrationService {
  private isRunning: boolean = false;
  private progressCallback?: (progress: MigrationProgress) => void;

  async detectDimensionMismatch(): Promise<DimensionMismatch> {
    await ensureTursoReady();
    const allShards = await this.listAllShards();
    const configFingerprint = computeEmbeddingConfigFingerprint();
    const mismatches: DimensionMismatch["shardMismatches"] = [];

    for (const shard of allShards) {
      try {
        const entry = await this.readShardEmbeddingState(shard);
        if (!entry) continue;

        const dimsMismatch = entry.storedDimensions !== CONFIG.embeddingDimensions;
        const fingerprintMismatch = !embeddingFingerprintsMatch(
          entry.storedFingerprint,
          configFingerprint
        );
        if (!dimsMismatch && !fingerprintMismatch) continue;

        mismatches.push({
          shardId: shard.id,
          dbPath: shard.dbPath,
          storedDimensions: entry.storedDimensions,
          storedModel: entry.storedModel,
          storedFingerprint: entry.storedFingerprint,
          reason: dimsMismatch ? "dimensions" : "embedding_config",
          vectorCount: entry.vectorCount,
        });
      } catch (error) {
        log("Migration: error checking shard", {
          shardId: shard.id,
          error: String(error),
        });
      }
    }

    return {
      needsMigration: mismatches.length > 0,
      configDimensions: CONFIG.embeddingDimensions,
      configModel: CONFIG.embeddingModel,
      configFingerprint,
      shardMismatches: mismatches,
    };
  }

  async migrateToNewModel(
    strategy: "fresh-start" | "re-embed",
    progressCallback?: (progress: MigrationProgress) => void,
    options?: MigrateToNewModelOptions
  ): Promise<MigrationResult> {
    if (this.isRunning) {
      throw new Error("Migration already running");
    }

    this.isRunning = true;
    let releaseOperationLock: ReturnType<typeof acquireTursoOperationLock> | undefined;
    this.progressCallback = progressCallback;
    const startTime = Date.now();

    try {
      releaseOperationLock = acquireTursoOperationLock(`dimension-${strategy}`);
      const heartbeat = releaseOperationLock.heartbeat;
      let mismatch = await this.detectDimensionMismatch();
      heartbeat();

      if (!mismatch.needsMigration && options?.force) {
        mismatch = await this.collectAllShardsForMigration();
        heartbeat();
      }

      if (!mismatch.needsMigration) {
        return {
          success: true,
          strategy,
          deletedShards: 0,
          reEmbeddedMemories: 0,
          duration: Date.now() - startTime,
        };
      }

      if (strategy === "fresh-start") {
        return await this.freshStartMigration(mismatch, startTime, heartbeat);
      }

      return await this.reEmbedMigration(mismatch, startTime, heartbeat);
    } catch (error) {
      log("Migration: failed", { error: String(error) });
      return {
        success: false,
        strategy,
        deletedShards: 0,
        reEmbeddedMemories: 0,
        duration: Date.now() - startTime,
        error: String(error),
      };
    } finally {
      releaseOperationLock?.();
      this.isRunning = false;
      this.progressCallback = undefined;
    }
  }

  private async listAllShards(): Promise<ShardInfo[]> {
    const userShards = await tursoShardManager.getAllShards("user", "");
    const projectShards = await tursoShardManager.getAllShards("project", "");
    return [...userShards, ...projectShards];
  }

  private async readShardEmbeddingState(shard: ShardInfo): Promise<{
    storedDimensions: number;
    storedModel: string;
    storedFingerprint: string;
    vectorCount: number;
  } | null> {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const metadataResult = await db.all(
      `
          SELECT key, value FROM shard_metadata
          WHERE key IN ('embedding_dimensions', 'embedding_model', ?)
        `,
      [EMBEDDING_CONFIG_FINGERPRINT_KEY]
    );

    const metadata = Object.fromEntries(metadataResult.map((row) => [String(row.key), row.value]));
    const storedDimensions = parseInt(String(metadata.embedding_dimensions || "0"));
    const storedModel = String(metadata.embedding_model || "unknown");
    const storedFingerprint = resolveStoredEmbeddingFingerprint(
      metadata[EMBEDDING_CONFIG_FINGERPRINT_KEY] != null
        ? String(metadata[EMBEDDING_CONFIG_FINGERPRINT_KEY])
        : undefined,
      storedModel,
      storedDimensions
    );
    const vectorCount = await tursoVectorSearch.countAllVectors(db);
    return { storedDimensions, storedModel, storedFingerprint, vectorCount };
  }

  /** Force path: treat every readable shard as needing migration. */
  private async collectAllShardsForMigration(): Promise<DimensionMismatch> {
    const configFingerprint = computeEmbeddingConfigFingerprint();
    const mismatches: DimensionMismatch["shardMismatches"] = [];

    for (const shard of await this.listAllShards()) {
      try {
        const entry = await this.readShardEmbeddingState(shard);
        if (!entry) continue;
        const dimsMismatch = entry.storedDimensions !== CONFIG.embeddingDimensions;
        mismatches.push({
          shardId: shard.id,
          dbPath: shard.dbPath,
          storedDimensions: entry.storedDimensions,
          storedModel: entry.storedModel,
          storedFingerprint: entry.storedFingerprint,
          reason: dimsMismatch ? "dimensions" : "embedding_config",
          vectorCount: entry.vectorCount,
        });
      } catch (error) {
        log("Migration: error collecting shard for force migrate", {
          shardId: shard.id,
          error: String(error),
        });
      }
    }

    return {
      needsMigration: mismatches.length > 0,
      configDimensions: CONFIG.embeddingDimensions,
      configModel: CONFIG.embeddingModel,
      configFingerprint,
      shardMismatches: mismatches,
    };
  }

  private async freshStartMigration(
    mismatch: DimensionMismatch,
    startTime: number,
    heartbeat: () => void
  ): Promise<MigrationResult> {
    this.reportProgress({
      phase: "preparing",
      processed: 0,
      total: mismatch.shardMismatches.length,
    });

    let deletedShards = 0;

    for (const [index, shardInfo] of mismatch.shardMismatches.entries()) {
      heartbeat();
      this.reportProgress({
        phase: "cleanup",
        processed: index,
        total: mismatch.shardMismatches.length,
        currentShard: String(shardInfo.shardId),
      });

      const archivePath = await tursoShardManager.archiveShard(shardInfo.shardId, "fresh-start");
      if (!archivePath) {
        throw new Error(`Migration source shard ${shardInfo.shardId} no longer exists`);
      }
      log("Migration: archived shard for fresh start", {
        shardId: shardInfo.shardId,
        archivePath,
      });
      deletedShards++;
      heartbeat();
    }

    this.reportProgress({
      phase: "complete",
      processed: mismatch.shardMismatches.length,
      total: mismatch.shardMismatches.length,
    });

    return {
      success: true,
      strategy: "fresh-start",
      deletedShards,
      reEmbeddedMemories: 0,
      duration: Date.now() - startTime,
    };
  }

  private async reEmbedMigration(
    mismatch: DimensionMismatch,
    startTime: number,
    heartbeat: () => void
  ): Promise<MigrationResult> {
    // Warmup (ONNX load / remote probes) can outlast a single lease window.
    heartbeat();
    await embeddingService.warmup();
    heartbeat();
    embeddingService.clearCache();

    const totalMemories = mismatch.shardMismatches.reduce(
      (sum, shard) => sum + shard.vectorCount,
      0
    );

    this.reportProgress({
      phase: "preparing",
      processed: 0,
      total: totalMemories,
    });

    let reEmbeddedCount = 0;
    let processedCount = 0;

    for (const shardInfo of mismatch.shardMismatches) {
      heartbeat();
      this.reportProgress({
        phase: "re-embedding",
        processed: processedCount,
        total: totalMemories,
        currentShard: String(shardInfo.shardId),
      });

      const shard = await tursoShardManager.getShardById(shardInfo.shardId);
      if (!shard) {
        throw new Error(`Migration source shard ${shardInfo.shardId} no longer exists`);
      }

      const migrated = await tursoShardManager.withScopeWriteLock(
        shard.scope,
        shard.scopeHash,
        () =>
          this.rebuildShardSafely(shard, heartbeat, (processed) => {
            heartbeat();
            processedCount++;
            this.reportProgress({
              phase: "re-embedding",
              processed: processedCount,
              total: totalMemories,
              currentShard: String(shardInfo.shardId),
            });
            log("Migration: memory staged for re-embed", {
              shardId: shardInfo.shardId,
              memoryId: processed,
            });
          })
      );
      reEmbeddedCount += migrated;
      heartbeat();
    }

    this.reportProgress({
      phase: "complete",
      processed: totalMemories,
      total: totalMemories,
    });

    return {
      success: true,
      strategy: "re-embed",
      deletedShards: 0,
      reEmbeddedMemories: reEmbeddedCount,
      duration: Date.now() - startTime,
    };
  }

  private async rebuildShardSafely(
    shard: ShardInfo,
    heartbeat: () => void,
    onProcessed: (memoryId: string) => void
  ): Promise<number> {
    const sourceDb = await tursoConnectionManager.getConnection(shard.dbPath);
    await tursoShardManager.ensureShardSchema(sourceDb);
    // Keep session_id + soft-deleted trash rows. Omitting deleted_at resurrected
    // trash as active and dropped the indexed session column on rebuild.
    const memories = await sourceDb.all(`
      SELECT
        id, content, container_tag, tags, type, created_at, updated_at, metadata,
        session_id, deleted_at,
        display_name, user_name, user_email, project_path, project_name, git_repo_url, is_pinned
      FROM memories
      ORDER BY created_at DESC
    `);
    const nonce = `${process.pid}-${Date.now()}`;
    const stagedPath = `${shard.dbPath}.reembed-${nonce}.tmp`;
    const backupPath = `${shard.dbPath}.pre-reembed-${nonce}.bak`;
    const swapStatePath = `${shard.dbPath}.reembed-swap.json`;

    try {
      let stagedDb = await tursoConnectionManager.getConnection(stagedPath);
      // #546: embedding a large shard can exceed the 10-minute idle close.
      // Lease the staged handle for the whole rebuild so that timer cannot
      // evict it between batches, then re-acquire before each write.
      const releaseStagedLease = tursoConnectionManager.leaseConnection(stagedPath);
      try {
        await tursoShardManager.initShardDb(stagedDb);

        // Stage bounded batches. Model or database failures only discard this
        // temporary shard; the source is not touched until full verification.
        const batchSize = 50;
        for (let offset = 0; offset < memories.length; offset += batchSize) {
          const stagedBatch: Array<{
            record: MemoryRecord;
            isPinned: boolean;
            deletedAt: number | null;
          }> = [];
          for (const memory of memories.slice(offset, offset + batchSize)) {
            const content = String(memory.content);
            const tags = memory.tags
              ? String(memory.tags)
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean)
              : [];
            const embeddingInput =
              tags.length > 0 ? `${content}\nTags: ${tags.join(", ")}` : content;
            const vector = await embeddingService.embedWithTimeout(embeddingInput, {
              task: "document",
            });
            const tagsVector =
              tags.length > 0
                ? await embeddingService.embedWithTimeout(formatTagsForEmbedding(tags), {
                    task: "document",
                  })
                : undefined;

            stagedBatch.push({
              record: {
                id: String(memory.id),
                content,
                vector,
                tagsVector,
                containerTag: String(memory.container_tag),
                tags: memory.tags ? String(memory.tags) : undefined,
                type: memory.type ? String(memory.type) : undefined,
                createdAt: Number(memory.created_at),
                updatedAt: Number(memory.updated_at),
                metadata: memory.metadata ? String(memory.metadata) : undefined,
                sessionId: memory.session_id ? String(memory.session_id) : undefined,
                displayName: memory.display_name ? String(memory.display_name) : undefined,
                userName: memory.user_name ? String(memory.user_name) : undefined,
                userEmail: memory.user_email ? String(memory.user_email) : undefined,
                projectPath: memory.project_path ? String(memory.project_path) : undefined,
                projectName: memory.project_name ? String(memory.project_name) : undefined,
                gitRepoUrl: memory.git_repo_url ? String(memory.git_repo_url) : undefined,
              },
              isPinned: Number(memory.is_pinned ?? 0) === 1,
              deletedAt:
                memory.deleted_at == null || memory.deleted_at === ""
                  ? null
                  : Number(memory.deleted_at),
            });
            onProcessed(String(memory.id));
          }

          heartbeat();
          stagedDb = await tursoConnectionManager.getConnection(stagedPath);
          await stagedDb.transaction("write", async (tx) => {
            for (const item of stagedBatch) {
              await tursoVectorSearch.insertVectorInTransaction(tx, item.record);
              if (item.isPinned) {
                await tx.execute({
                  sql: `UPDATE memories SET is_pinned = 1 WHERE id = ?`,
                  args: [item.record.id],
                });
              }
              if (item.deletedAt != null) {
                await tx.execute({
                  sql: `UPDATE memories SET deleted_at = ? WHERE id = ?`,
                  args: [item.deletedAt, item.record.id],
                });
              }
            }
          });
          heartbeat();
        }

        stagedDb = await tursoConnectionManager.getConnection(stagedPath);
        const countRow = await stagedDb.get(`SELECT COUNT(*) AS count FROM memories`);
        const stagedCount = Number(countRow?.count ?? 0);
        if (stagedCount !== memories.length) {
          throw new Error(
            `Migration staged count mismatch for shard ${shard.id}: expected ${memories.length}, got ${stagedCount}`
          );
        }

        await tursoConnectionManager.closeConnection(stagedPath);
        heartbeat();
        writeFileSync(
          swapStatePath,
          JSON.stringify({ dbPath: shard.dbPath, stagedPath, backupPath }),
          "utf-8"
        );
        await tursoConnectionManager.closeConnection(shard.dbPath);
        heartbeat();
        await withSqliteFileLockRetry(() => renameSqliteDatabase(shard.dbPath, backupPath));
        try {
          await withSqliteFileLockRetry(() => renameSqliteDatabase(stagedPath, shard.dbPath));
        } catch (error) {
          await withSqliteFileLockRetry(() => renameSqliteDatabase(backupPath, shard.dbPath));
          throw error;
        }

        await tursoShardManager.setVectorCount(shard.id, stagedCount);
        unlinkSync(swapStatePath);
        log("Migration: safely replaced re-embedded shard", {
          shardId: shard.id,
          memories: stagedCount,
          backupPath,
        });
        return stagedCount;
      } finally {
        releaseStagedLease();
      }
    } catch (error) {
      await tursoConnectionManager.closeConnection(stagedPath);
      if (isTursoLockOwnershipLostError(error)) {
        // The journal path is shared per shard. A successor may already own it
        // (and the lock); never unlink it after ownership loss. Only discard our
        // nonce-scoped staged file when the source shard is still in place.
        log(
          "WARNING: Re-embed interrupted after lock ownership lost; leaving swap journal untouched",
          { error: String(error), swapStatePath, dbPath: shard.dbPath }
        );
        if (existsSync(shard.dbPath) && existsSync(stagedPath)) {
          await withSqliteFileLockRetry(() => removeSqliteDatabase(stagedPath));
        }
      } else {
        if (existsSync(stagedPath)) {
          await withSqliteFileLockRetry(() => removeSqliteDatabase(stagedPath));
        }
        if (existsSync(swapStatePath) && existsSync(shard.dbPath)) {
          unlinkSync(swapStatePath);
        }
      }
      throw error;
    }
  }

  private reportProgress(progress: MigrationProgress): void {
    if (this.progressCallback) {
      this.progressCallback(progress);
    }
  }

  getStatus() {
    return {
      isRunning: this.isRunning,
      configModel: CONFIG.embeddingModel,
      configDimensions: CONFIG.embeddingDimensions,
    };
  }
}

export const migrationService = new MigrationService();
