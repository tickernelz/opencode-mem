import { retirePurgedMarkdown } from "../storage/markdown/purge.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import { cosineSimilarity } from "../shared/utils/math.js";
import { parseExtractedVector } from "../storage/turso/vector-utils.js";

interface DuplicateGroup {
  representative: {
    id: string;
    content: string;
    containerTag: string;
    createdAt: number;
  };
  duplicates: Array<{
    id: string;
    content: string;
    similarity: number;
  }>;
}

interface DeduplicationResult {
  exactDuplicatesDeleted: number;
  nearDuplicateGroups: DuplicateGroup[];
}

type PreparedMemory = {
  id: string;
  content: string;
  containerTag: string;
  createdAt: number;
  vector: Float32Array;
};

/** Yield periodically so a long O(n²) scan cannot starve the event loop. */
const COMPARISON_YIELD_EVERY = 250;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Prepare unique post-exact-dedupe memories once: parse each vector a single
 * time and group by container tag so near-dup scanning never re-parses JSON.
 */
export function prepareMemoriesForNearDuplicateScan(
  memories: ReadonlyArray<Record<string, unknown> & { vector_json?: unknown }>
): Map<string, PreparedMemory[]> {
  const byTag = new Map<string, PreparedMemory[]>();
  for (const memory of memories) {
    const vector = parseExtractedVector(memory.vector_json);
    if (!vector) continue;
    const containerTag = String(memory.container_tag ?? "");
    const entry: PreparedMemory = {
      id: String(memory.id ?? ""),
      content: String(memory.content ?? ""),
      containerTag,
      createdAt: Number(memory.created_at ?? 0),
      vector,
    };
    const list = byTag.get(containerTag);
    if (list) list.push(entry);
    else byTag.set(containerTag, [entry]);
  }
  return byTag;
}

export async function findNearDuplicateGroups(
  byTag: Map<string, PreparedMemory[]>,
  threshold: number,
  options?: { yieldEvery?: number }
): Promise<DuplicateGroup[]> {
  const yieldEvery = options?.yieldEvery ?? COMPARISON_YIELD_EVERY;
  const nearDuplicateGroups: DuplicateGroup[] = [];
  let comparisons = 0;

  for (const entries of byTag.values()) {
    const processedIds = new Set<string>();

    for (let i = 0; i < entries.length; i++) {
      const mem1 = entries[i]!;
      if (processedIds.has(mem1.id)) continue;

      const similarGroup: DuplicateGroup = {
        representative: {
          id: mem1.id,
          content: mem1.content,
          containerTag: mem1.containerTag,
          createdAt: mem1.createdAt,
        },
        duplicates: [],
      };

      for (let j = i + 1; j < entries.length; j++) {
        const mem2 = entries[j]!;
        if (processedIds.has(mem2.id)) continue;

        const similarity = cosineSimilarity(mem1.vector, mem2.vector);
        if (++comparisons % yieldEvery === 0) {
          await yieldEventLoop();
        }

        if (similarity >= threshold && similarity < 1.0) {
          similarGroup.duplicates.push({
            id: mem2.id,
            content: mem2.content,
            similarity,
          });
          processedIds.add(mem2.id);
        }
      }

      if (similarGroup.duplicates.length > 0) {
        nearDuplicateGroups.push(similarGroup);
      }
    }
  }

  return nearDuplicateGroups;
}

export class DeduplicationService {
  private isRunning: boolean = false;

  async detectAndRemoveDuplicates(): Promise<DeduplicationResult> {
    if (this.isRunning) {
      throw new Error("Deduplication already running");
    }

    if (!CONFIG.deduplicationEnabled) {
      throw new Error("Deduplication is disabled in config");
    }

    this.isRunning = true;

    try {
      await ensureTursoReady();
      const userShards = await tursoShardManager.getAllShards("user", "");
      const projectShards = await tursoShardManager.getAllShards("project", "");
      const allShards = [...userShards, ...projectShards];

      let exactDeleted = 0;
      const nearDuplicateGroups: DuplicateGroup[] = [];

      for (const shard of allShards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const memories = await tursoVectorSearch.getAllMemoriesWithExtractedVectors(db);

        const contentMap = new Map<string, (typeof memories)[number][]>();

        for (const memory of memories) {
          const key = JSON.stringify([memory.container_tag, memory.content]);
          if (!contentMap.has(key)) {
            contentMap.set(key, []);
          }
          contentMap.get(key)!.push(memory);
        }

        const newestFirst = (a: (typeof memories)[number], b: (typeof memories)[number]) =>
          Number(b.created_at) - Number(a.created_at) ||
          (a.id === b.id ? 0 : String(a.id) < String(b.id) ? -1 : 1);

        for (const duplicates of contentMap.values()) {
          if (duplicates.length > 1) {
            duplicates.sort(
              (a, b) => Number(b.is_pinned ?? 0) - Number(a.is_pinned ?? 0) || newestFirst(a, b)
            );
            for (const dup of duplicates.slice(1)) {
              if (Number(dup.is_pinned)) continue;
              try {
                const row =
                  CONFIG.memoryBackend === "markdown" && CONFIG.markdownPath
                    ? await tursoVectorSearch.getMemoryById(db, String(dup.id))
                    : null;
                const hardDeleted = await tursoVectorSearch.deleteVector(db, String(dup.id), {
                  preservePinned: true,
                  duplicateOf: String(duplicates[0]!.id),
                });
                if (!hardDeleted) continue;
                retirePurgedMarkdown(String(dup.id), row?.metadata);
                await tursoShardManager.decrementVectorCount(shard.id);
                exactDeleted++;
              } catch (error) {
                log("Deduplication: delete error", {
                  memoryId: dup.id,
                  error: String(error),
                });
              }
            }
          }
        }

        const uniqueMemories = Array.from(contentMap.values(), (arr) => arr[0]!).sort(newestFirst);
        const prepared = prepareMemoriesForNearDuplicateScan(uniqueMemories);
        const groups = await findNearDuplicateGroups(
          prepared,
          CONFIG.deduplicationSimilarityThreshold
        );
        nearDuplicateGroups.push(...groups);
      }

      return {
        exactDuplicatesDeleted: exactDeleted,
        nearDuplicateGroups,
      };
    } finally {
      this.isRunning = false;
    }
  }

  getStatus() {
    return {
      enabled: CONFIG.deduplicationEnabled,
      threshold: CONFIG.deduplicationSimilarityThreshold,
      isRunning: this.isRunning,
    };
  }
}

export const deduplicationService = new DeduplicationService();
