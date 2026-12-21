import { it } from "bun:test";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";

// Shard path migration does real file swaps of live SQLite files; on a loaded
// Windows box the file-lock release can legitimately exceed the 5s default.
const MIGRATION_TEST_TIMEOUT = 15000;
export const migrationTest = (name: string, fn: () => void | Promise<void>) =>
  it(name, fn, MIGRATION_TEST_TIMEOUT);

let baseDir: string;

export async function cleanupProjects() {
  await cleanupTursoTestDirectory(baseDir);
}

export async function createProjects() {
  baseDir = mkdtempSync(join(tmpdir(), "shard-path-migrate-"));
  const oldProjectDir = join(baseDir, "old-project");
  const newProjectDir = join(baseDir, "new-project");
  mkdirSync(oldProjectDir, { recursive: true });
  mkdirSync(newProjectDir, { recursive: true });

  const { CONFIG } = await import("../../src/config.js");
  CONFIG.storagePath = join(baseDir, "storage");
  CONFIG.embeddingDimensions = 2;
  CONFIG.containerTagPrefix = "opencode";
  CONFIG.maxVectorsPerShard = 1000;

  const { getProjectTagInfo } = await import("../../src/memory/tags.js");
  return { oldProjectDir, newProjectDir, getProjectTagInfo };
}

export async function seedShard(
  projectDir: string,
  memories: Array<{ id: string; content: string; shardIndex?: number }>
) {
  const { getProjectTagInfo } = await import("../../src/memory/tags.js");
  const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
  const { tursoConnectionManager } = await import("../../src/storage/turso/connection-manager.js");
  const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

  const tag = getProjectTagInfo(projectDir);
  const hash = tag.tag.split("_").pop()!;
  const byIndex = new Map<number, typeof memories>();
  for (const memory of memories) {
    const index = memory.shardIndex ?? 0;
    const list = byIndex.get(index) ?? [];
    list.push(memory);
    byIndex.set(index, list);
  }

  const { CONFIG } = await import("../../src/config.js");

  for (const [shardIndex, list] of [...byIndex.entries()].sort((a, b) => a[0] - b[0])) {
    if (shardIndex > 0) {
      const previous = await tursoShardManager.getActiveShard("project", hash);
      if (previous) {
        const metadataDbPath = join(CONFIG.storagePath, "metadata.db");
        const meta = await tursoConnectionManager.getConnection(metadataDbPath);
        await meta.run(`UPDATE shards SET is_active = 0 WHERE id = ?`, [previous.id]);
      }
    }
    const shard = await tursoShardManager.createShard("project", hash, shardIndex);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    for (const [offset, memory] of list.entries()) {
      await tursoVectorSearch.insertVector(db, {
        id: memory.id,
        content: memory.content,
        vector: new Float32Array([1, offset]),
        containerTag: tag.tag,
        type: "project",
        createdAt: 100 + offset,
        updatedAt: 100 + offset,
        projectPath: projectDir,
        projectName: tag.projectName,
        displayName: tag.displayName,
        tags: "alpha",
      });
      await tursoShardManager.incrementVectorCount(shard.id);
    }
  }

  return { tag, hash };
}
