import { CONFIG } from "../config.js";
import { cosineSimilarity } from "../shared/utils/math.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { parseExtractedVector } from "../storage/turso/vector-utils.js";
export const DREAMING_MAX_GROUP_SIZE = 5;

export interface DreamingNearDupGroup {
  representative: {
    id: string;
    content: string;
    containerTag: string;
    createdAt: number;
    isPinned: boolean;
    scope: "user" | "project";
  };
  duplicates: Array<{
    id: string;
    content: string;
    similarity: number;
    isPinned: boolean;
    containerTag: string;
    createdAt: number;
  }>;
}

export type DreamingMemoryEntry = {
  id: string;
  content: string;
  containerTag: string;
  createdAt: number;
  vector: Float32Array;
};

/**
 * Pure grouping used by dreaming (and unit tests). Pinned rows must be
 * excluded by the caller before invoking this.
 */
export function groupRelatedMemoryEntries(
  entries: DreamingMemoryEntry[],
  options: {
    threshold: number;
    allowCrossTag: boolean;
    scope: "user" | "project";
    maxGroupSize?: number;
  }
): DreamingNearDupGroup[] {
  const threshold = options.threshold;
  const allowCrossTag = options.allowCrossTag;
  const maxGroupSize = options.maxGroupSize ?? DREAMING_MAX_GROUP_SIZE;
  if (maxGroupSize < 2) return [];
  const groups: DreamingNearDupGroup[] = [];
  const processedIds = new Set<string>();
  const ordered = [...entries].sort(
    (a, b) => b.createdAt - a.createdAt || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1)
  );
  const pools = new Map<string, DreamingMemoryEntry[]>();
  for (const entry of ordered) {
    const key = allowCrossTag ? "" : entry.containerTag;
    const pool = pools.get(key);
    if (pool) pool.push(entry);
    else pools.set(key, [entry]);
  }

  // Visit representatives globally in batch order, but scan only their own pool.
  const offsets = new Map<string, number>();
  for (const mem1 of ordered) {
    const key = allowCrossTag ? "" : mem1.containerTag;
    const pool = pools.get(key)!;
    const start = (offsets.get(key) ?? 0) + 1;
    offsets.set(key, start);
    if (start >= pool.length || processedIds.has(mem1.id)) continue;

    const similarGroup: DreamingNearDupGroup = {
      representative: {
        id: mem1.id,
        content: mem1.content,
        containerTag: mem1.containerTag,
        createdAt: mem1.createdAt,
        isPinned: false,
        scope: options.scope,
      },
      duplicates: [],
    };

    for (let j = start; j < pool.length; j++) {
      const mem2 = pool[j]!;
      if (processedIds.has(mem2.id)) continue;

      const similarity = cosineSimilarity(mem1.vector, mem2.vector);
      if (similarity >= threshold && similarity < 1.0) {
        similarGroup.duplicates.push({
          id: mem2.id,
          content: mem2.content,
          similarity,
          isPinned: false,
          containerTag: mem2.containerTag,
          createdAt: mem2.createdAt,
        });
        processedIds.add(mem2.id);
        if (similarGroup.duplicates.length >= maxGroupSize - 1) break;
      }
    }

    if (similarGroup.duplicates.length > 0) {
      processedIds.add(mem1.id);
      groups.push(similarGroup);
    }
  }

  return groups;
}

export function isDreamingCrossProjectEnabled(): boolean {
  return Boolean(CONFIG.dreaming.crossProject) || CONFIG.memory.defaultScope === "all-projects";
}

type MemoryRow = {
  id: unknown;
  content: unknown;
  container_tag: unknown;
  created_at: unknown;
  is_pinned?: unknown;
  vector_json?: unknown;
};

/**
 * Group related memories for dreaming. Uses dreaming.relatedThreshold
 * (not deduplicationSimilarityThreshold). Cross-project grouping is opt-in /
 * follows memory.defaultScope; user-scope never mixes with project-scope.
 */
export async function findNearDuplicateGroupsForDreaming(): Promise<DreamingNearDupGroup[]> {
  await ensureTursoReady();
  const userShards = await tursoShardManager.getAllShards("user", "");
  const projectShards = await tursoShardManager.getAllShards("project", "");
  const threshold = CONFIG.dreaming.relatedThreshold;
  const crossProject = isDreamingCrossProjectEnabled();
  const groups: DreamingNearDupGroup[] = [];

  const collectFromShardPool = async (
    shards: Awaited<ReturnType<typeof tursoShardManager.getAllShards>>,
    scope: "user" | "project",
    allowCrossTag: boolean
  ) => {
    // A tag may span rotated shards. Hold only its first unparsed candidate
    // until it has a peer, then fill its original slot to preserve stable ties.
    const pending = new Map<string, { row: MemoryRow; slot: number } | null>();
    const entries: (DreamingMemoryEntry | null)[] = [];
    function prepare(mem: MemoryRow): DreamingMemoryEntry | null {
      const vector = parseExtractedVector(mem.vector_json);
      if (!vector) return null;
      return {
        id: String(mem.id),
        content: String(mem.content),
        containerTag: String(mem.container_tag),
        createdAt: Number(mem.created_at),
        vector,
      };
    }
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const memories = await tursoVectorSearch.getAllMemoriesWithExtractedVectors(db);
      for (const mem of memories as MemoryRow[]) {
        if (Number(mem.is_pinned ?? 0) === 1) continue;
        const key = allowCrossTag ? "" : String(mem.container_tag);
        const first = pending.get(key);
        if (first === undefined) {
          pending.set(key, { row: mem, slot: entries.length });
          entries.push(null);
          continue;
        }
        if (first) {
          entries[first.slot] = prepare(first.row);
          pending.set(key, null);
        }
        entries.push(prepare(mem));
      }
    }

    groups.push(
      ...groupRelatedMemoryEntries(
        entries.filter((entry) => entry !== null),
        {
          threshold,
          allowCrossTag,
          scope,
          maxGroupSize: DREAMING_MAX_GROUP_SIZE,
        }
      )
    );
  };

  // User-scope: always same container_tag only (never mix with projects).
  await collectFromShardPool(userShards, "user", false);
  // Project-scope: cross-tag when crossProject / defaultScope all-projects.
  await collectFromShardPool(projectShards, "project", crossProject);

  return groups;
}
