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
import { embeddingService } from "../embedding/embedding.js";
import { CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import { formatTagsForEmbedding } from "../storage/turso/vector-utils.js";
import type { MemoryRecord, ShardInfo } from "../storage/turso/types.js";
import { isTursoLockOwnershipLostError } from "../storage/turso/operation-lock.js";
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

export async function rebuildShardSafely(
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
          const embeddingInput = tags.length > 0 ? `${content}\nTags: ${tags.join(", ")}` : content;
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
