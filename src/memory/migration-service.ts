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
import type { ShardInfo } from "../storage/turso/types.js";
import { acquireTursoOperationLock } from "../storage/turso/operation-lock.js";

import { rebuildShardSafely } from "./reembed-shard.js";
export { recoverInterruptedReembedSwaps } from "./reembed-shard.js";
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
          rebuildShardSafely(shard, heartbeat, (processed) => {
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
