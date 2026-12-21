import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { CONFIG } from "../config.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import {
  withSqliteFileLockRetry,
  renameSqliteDatabase,
  removeSqliteDatabase,
} from "../storage/turso/sqlite-handle-release.js";
import { log } from "../shared/logger.js";
export interface ShardMove {
  shardId: number;
  shardIndex: number;
  oldPath: string;
  newPath: string;
  stagedPath: string;
  backupPath: string;
  isActive: boolean;
  vectorCount: number;
  oldContainerTag: string;
}

export interface ArchivedTarget {
  shardId: number;
  shardIndex: number;
  originalPath: string;
  archivePath: string | null;
  isActive: boolean;
  vectorCount: number;
}

export interface PathMigrateSwapState {
  operation: "path-migrate";
  oldHash: string;
  newHash: string;
  moves: ShardMove[];
  archivedTargets: ArchivedTarget[];
}

export function swapStatePath(): string {
  return join(CONFIG.storagePath, ".path-migrate-swap.json");
}

export function writeSwapState(path: string, state: PathMigrateSwapState): void {
  writeFileSync(path, JSON.stringify(state), "utf-8");
}

export function assertRecoveryPathInsideStorage(path: string): void {
  const rel = relative(resolve(CONFIG.storagePath), resolve(path));
  if (rel === "" || rel.startsWith("..") || rel.includes("\0")) {
    throw new Error(`Path-migrate recovery path escapes storage: ${path}`);
  }
}

export async function removeFile(path: string): Promise<void> {
  await tursoConnectionManager.closeConnection(path);
  if (existsSync(path)) {
    await withSqliteFileLockRetry(() => removeSqliteDatabase(path));
  }
}

export async function rollbackSwap(state: PathMigrateSwapState, statePath: string): Promise<void> {
  let rollbackFailed = false;

  for (const move of [...state.moves].reverse()) {
    try {
      await tursoConnectionManager.closeConnection(move.newPath);
      await tursoConnectionManager.closeConnection(move.stagedPath);
      if (existsSync(move.backupPath)) {
        await removeFile(move.newPath);
        await removeFile(move.oldPath);
        await withSqliteFileLockRetry(() => renameSqliteDatabase(move.backupPath, move.oldPath));
      }
      await removeFile(move.stagedPath);
      if (existsSync(move.oldPath)) {
        await tursoShardManager.reassignShardScope(
          move.shardId,
          state.oldHash,
          move.oldPath,
          move.vectorCount,
          move.isActive
        );
      }
    } catch (error) {
      rollbackFailed = true;
      log("Path migration source rollback failed", { move, error: String(error) });
    }
  }

  for (const archived of state.archivedTargets) {
    try {
      if (archived.archivePath && existsSync(archived.archivePath)) {
        await removeFile(archived.originalPath);
        await withSqliteFileLockRetry(() =>
          renameSqliteDatabase(archived.archivePath!, archived.originalPath)
        );
        await tursoShardManager.registerExistingShard(
          "project",
          state.newHash,
          archived.shardIndex,
          archived.originalPath,
          archived.vectorCount,
          archived.isActive
        );
      }
    } catch (error) {
      rollbackFailed = true;
      log("Path migration target rollback failed", { archived, error: String(error) });
    }
  }

  // Startup reconciliation may have registered a newly renamed shard before
  // recovery ran. Remove only registry rows whose files no longer exist.
  try {
    const staleTargets = await tursoShardManager.getAllShards("project", state.newHash);
    for (const shard of staleTargets) {
      if (!existsSync(shard.dbPath)) {
        await tursoShardManager.deleteShard(shard.id);
      }
    }
  } catch (error) {
    rollbackFailed = true;
    log("Path migration stale target cleanup failed", { error: String(error) });
  }

  if (!rollbackFailed && existsSync(statePath)) {
    unlinkSync(statePath);
  } else if (rollbackFailed && !existsSync(statePath)) {
    writeSwapState(statePath, state);
  }
}
