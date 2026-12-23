import { extractScopeFromContainerTag } from "../../memory/memory-scope.js";
import { tursoConnectionManager } from "../turso/connection-manager.js";
import { tursoShardManager } from "../turso/shard-manager.js";
import type { TursoTx } from "../turso/turso-db.js";
import type { MemoryRecord, ShardInfo } from "../turso/types.js";
import { tursoVectorSearch } from "../turso/vector-search.js";

interface IndexedMemory {
  shard: ShardInfo;
  row: Record<string, unknown>;
}
export type MarkdownIndex = Map<string, IndexedMemory>;

/** Include trash, but never load vector blobs. Watcher edits need only one ID. */
export async function collectMarkdownIndex(id?: string): Promise<MarkdownIndex> {
  const index: MarkdownIndex = new Map();
  const shards = [
    ...(await tursoShardManager.getAllShards("project", "")),
    ...(await tursoShardManager.getAllShards("user", "")),
  ];
  for (const shard of shards) {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    await tursoShardManager.ensureShardSchema(db);
    const rows = await db.all(
      `SELECT id, content, metadata, session_id, user_name, user_email,
      project_path, project_name, git_repo_url, updated_at, is_pinned, deleted_at, tags
      FROM memories ${id === undefined ? "" : "WHERE id = ?"}`,
      id === undefined ? [] : [id]
    );
    for (const row of rows) {
      const key = String(row.id);
      if (index.has(key)) throw new Error(`Ambiguous Markdown memory ID across shards: ${key}`);
      index.set(key, { shard, row });
    }
  }
  return index;
}

// A reindex can spend seconds embedding. Never retire a newer edit, pin or trash entry.
async function deleteSnapshot(db: Pick<TursoTx, "run">, row: Record<string, unknown>) {
  const changed = await db.run(
    `DELETE FROM memories WHERE id = ? AND deleted_at IS NULL
    AND updated_at = ? AND content = ? AND metadata IS ? AND COALESCE(is_pinned, 0) = ?`,
    [
      String(row.id),
      Number(row.updated_at),
      String(row.content),
      row.metadata == null ? null : String(row.metadata),
      Number(row.is_pinned ?? 0),
    ]
  );
  if (changed !== 1) throw new Error(`Markdown memory changed during reindex: ${row.id}`);
}

export async function removeMissingMemory({ shard, row }: IndexedMemory) {
  const db = await tursoConnectionManager.getConnection(shard.dbPath);
  await deleteSnapshot(db, row);
  await tursoShardManager.decrementVectorCount(shard.id);
}

export async function storeMarkdownRecord(index: MarkdownIndex, record: MemoryRecord) {
  const existing = index.get(record.id);
  const { scope, hash } = extractScopeFromContainerTag(record.containerTag);
  const pinned = Number(existing?.row.is_pinned ?? 0);
  const write = async () => {
    const sameScope = existing?.shard.scope === scope && existing.shard.scopeHash === hash;
    // Replacing a row does not require capacity, even on a rotated shard.
    const shard = sameScope ? existing.shard : await tursoShardManager.getWriteShard(scope, hash);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const row = {
      id: record.id,
      content: record.content,
      updated_at: record.updatedAt,
      metadata: record.metadata,
      is_pinned: pinned,
      session_id: record.sessionId,
      user_name: record.userName,
      user_email: record.userEmail,
      project_path: record.projectPath,
      project_name: record.projectName,
      git_repo_url: record.gitRepoUrl,
      tags: record.tags,
    };
    if (!existing) {
      await tursoVectorSearch.insertVector(db, record);
    } else {
      await tursoShardManager.ensureShardSchema(db);
      await db.transaction("write", async (tx) => {
        if (sameScope) await deleteSnapshot(tx, existing.row);
        await tursoVectorSearch.insertVectorInTransaction(tx, record);
        if (
          pinned &&
          (await tx.run("UPDATE memories SET is_pinned = 1 WHERE id = ?", [record.id])) !== 1
        ) {
          throw new Error("Failed to preserve Markdown pin");
        }
      });
      if (!sameScope) {
        // Independent databases cannot commit atomically. Commit the destination
        // first and compensate only our own insert if the source cannot retire.
        try {
          const source = await tursoConnectionManager.getConnection(existing.shard.dbPath);
          await deleteSnapshot(source, existing.row);
        } catch (error) {
          try {
            await deleteSnapshot(db, row);
          } catch (rollback) {
            await tursoShardManager.incrementVectorCount(shard.id);
            throw new AggregateError([error, rollback], "Markdown move and rollback failed", {
              cause: rollback,
            });
          }
          throw error;
        }
      }
    }
    index.set(record.id, { shard, row });
    if (!sameScope) {
      await tursoShardManager.incrementVectorCount(shard.id);
      if (existing) await tursoShardManager.decrementVectorCount(existing.shard.id);
    }
  };
  // Acquire both scope locks in a stable order for opposite-direction moves.
  const target = () => tursoShardManager.withScopeWriteLock(scope, hash, write);
  if (!existing) return target();
  const source = existing.shard;
  const a = `${source.scope}:${source.scopeHash}`,
    b = `${scope}:${hash}`;
  if (a === b) return target();
  if (a < b) return tursoShardManager.withScopeWriteLock(source.scope, source.scopeHash, target);
  return tursoShardManager.withScopeWriteLock(scope, hash, () =>
    tursoShardManager.withScopeWriteLock(source.scope, source.scopeHash, write)
  );
}
