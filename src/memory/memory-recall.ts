import { CONFIG } from "../config.js";
import { memoryClient, type MemoryScope } from "./client.js";
import { log } from "../shared/logger.js";
import { cosineSimilarity } from "../shared/utils/math.js";
import { RECALL_VECTOR_LIMIT, type SearchResult } from "../storage/turso/types.js";

export type RecallMode = "relevant" | "both";
export type RecallScopeSetting = "project" | "all-projects" | "default";

export interface RecallMemory {
  id: string;
  memory: string;
  similarity?: number;
  /** How the row was chosen: semantic search vs newest-N fill/fallback. */
  selection?: "recent" | "semantic";
  createdAt?: number | string;
  projectName?: string;
  containerTag?: string;
  metadata?: Record<string, unknown>;
  sessionId?: string;
}

export const PROJECT_BOOST = 0.05;

export function resolveRecallScope(
  recallScope: RecallScopeSetting,
  defaultScope: "project" | "all-projects"
): MemoryScope {
  if (recallScope === "default") return defaultScope;
  return recallScope;
}

export function applyProjectBoost<T extends RecallMemory>(
  results: T[],
  currentContainerTag: string,
  boost = PROJECT_BOOST
): T[] {
  return results
    .map((r) => ({
      ...r,
      similarity:
        r.similarity === undefined
          ? undefined
          : Math.min(
              1,
              r.similarity + (r.containerTag && r.containerTag === currentContainerTag ? boost : 0)
            ),
    }))
    .sort((a, b) => (b.similarity ?? -Infinity) - (a.similarity ?? -Infinity));
}

export function filterRecallResults<T extends RecallMemory>(
  results: T[],
  filters: { excludeSessionId?: string; createdAfter?: number }
): T[] {
  return results.filter((r) => {
    if (filters.excludeSessionId) {
      if (r.sessionId === filters.excludeSessionId) return false;
    }
    if (filters.createdAfter !== undefined) {
      const t = typeof r.createdAt === "string" ? Date.parse(r.createdAt) : Number(r.createdAt);
      if (Number.isFinite(t) && t < filters.createdAfter) return false;
    }
    return true;
  });
}

export function mergeBoth(
  relevant: RecallMemory[],
  recent: RecallMemory[],
  maxMemories: number
): RecallMemory[] {
  const seen = new Set<string>();
  const texts = new Set<string>();
  const out: RecallMemory[] = [];
  for (const r of [...relevant, ...recent]) {
    if (out.length >= maxMemories) break;
    const text = r.memory.trim();
    if (seen.has(r.id) || texts.has(text)) continue;
    seen.add(r.id);
    texts.add(text);
    out.push(r);
  }
  return out;
}

// Recency only breaks close contests after the storage relevance threshold.
// A pinned decision keeps its full bonus even when it hasn't changed recently.
function freshness(hit: SearchResult, now: number): number {
  if (Number(hit.isPinned) === 1) return 0.05;
  const time = hit.updatedAt ?? hit.createdAt;
  if (!time || !Number.isFinite(time) || time > now) return 0;
  return 0.05 * 2 ** (-(now - time) / (30 * 86400000));
}

/** Incremental maximal marginal relevance; the reported retrieval score stays intact. */
export function selectRecallHits(
  hits: SearchResult[],
  limit: number,
  now = Date.now()
): SearchResult[] {
  const pool = hits.slice(0, RECALL_VECTOR_LIMIT).map((hit) => ({
    hit,
    relevance: hit.similarity + freshness(hit, now),
    redundancy: 0,
  }));
  const selected: SearchResult[] = [];
  const seen = new Set<string>();
  const texts = new Set<string>();
  while (pool.length && selected.length < limit) {
    let best = -1;
    let bestScore = -Infinity;
    for (const [i, candidate] of pool.entries()) {
      const score = 0.8 * candidate.relevance - 0.2 * candidate.redundancy;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) break;
    const { hit } = pool.splice(best, 1)[0]!;
    const text = hit.memory.trim();
    if (seen.has(hit.id) || texts.has(text)) continue;
    seen.add(hit.id);
    texts.add(text);
    selected.push(hit);
    if (!hit.recallVector || selected.length >= limit) continue;
    for (const candidate of pool) {
      const vector = candidate.hit.recallVector;
      if (!vector) continue;
      const similarity = cosineSimilarity(hit.recallVector, vector);
      // Hits already share a query topic. Penalize only strong pairwise overlap,
      // scaling cosine 0.8..1 to 0..1 so paraphrases lose to complementary facts.
      if (Number.isFinite(similarity)) {
        candidate.redundancy = Math.max(candidate.redundancy, (similarity - 0.8) * 5);
      }
    }
  }
  // Preserve larger user limits without quadratic work outside the vector pool.
  for (const hit of hits.slice(RECALL_VECTOR_LIMIT)) {
    if (selected.length >= limit) break;
    const text = hit.memory.trim();
    if (seen.has(hit.id) || texts.has(text)) continue;
    seen.add(hit.id);
    texts.add(text);
    selected.push(hit);
  }
  return selected;
}

function searchResultToRecall(r: SearchResult): RecallMemory {
  return {
    id: r.id,
    memory: r.memory,
    similarity: r.similarity,
    selection: "semantic",
    createdAt: r.createdAt,
    projectName: r.projectName,
    containerTag: r.containerTag,
    metadata: r.metadata,
    sessionId: r.sessionId,
  };
}

function listRowToRecall(m: {
  id: string;
  summary: string;
  createdAt?: string;
  projectName?: string;
  metadata?: Record<string, unknown>;
  sessionId?: string;
}): RecallMemory {
  return {
    id: m.id,
    memory: m.summary,
    selection: "recent",
    createdAt: m.createdAt,
    projectName: m.projectName,
    metadata: m.metadata,
    sessionId: typeof m.sessionId === "string" ? m.sessionId : undefined,
  };
}

export interface LoadRecallOptions {
  containerTag: string;
  sessionID: string;
  queryText: string | null;
  maxMemories: number;
  recall: RecallMode;
  recallScope: RecallScopeSetting;
  defaultScope: "project" | "all-projects";
  excludeCurrentSession: boolean;
  maxAgeDays?: number;
  similarityThreshold: number;
}

/**
 * Select memories for chat auto-injection according to chatMessage.recall.
 * Falls back to recent listing when relevant/both is requested but no query text
 * is available (e.g. V2 context rehydrate without a fresh prompt), or semantic
 * search fails. Successful searches with no eligible matches are not failures.
 */
export async function loadRecallMemories(opts: LoadRecallOptions): Promise<RecallMemory[]> {
  const scope = resolveRecallScope(opts.recallScope, opts.defaultScope);
  const filters = {
    excludeSessionId: opts.excludeCurrentSession ? opts.sessionID : undefined,
    createdAfter: opts.maxAgeDays ? Date.now() - opts.maxAgeDays * 86400000 : undefined,
  };

  const mode = opts.recall;

  const loadRecent = async (): Promise<RecallMemory[]> => {
    try {
      const listResult = await memoryClient.listMemories(
        opts.containerTag,
        opts.maxMemories,
        scope,
        filters
      );
      if (!listResult.success) return [];
      return mergeBoth([], listResult.memories.map(listRowToRecall), opts.maxMemories);
    } catch {
      log("memory recall: recent listing failed", { sessionID: opts.sessionID });
      return [];
    }
  };

  const loadRelevant = async (): Promise<RecallMemory[] | null> => {
    const query = opts.queryText!.trim();
    // Leave room for project, freshness and diversity reranking.
    const fetchLimit = Math.max(opts.maxMemories * 3, opts.maxMemories);
    let searchRes;
    try {
      searchRes = await memoryClient.searchMemories(query, opts.containerTag, scope, {
        limit: fetchLimit,
        similarityThreshold: opts.similarityThreshold,
        chatRecall: true,
        ...filters,
      });
    } catch {
      return null;
    }
    // Partial-shard warnings remain successful searches, even with no matches.
    if (!searchRes.success) return null;
    let results = filterRecallResults(searchRes.results, filters);
    if (scope === "all-projects") {
      results = applyProjectBoost(results, opts.containerTag);
    }
    return selectRecallHits(results, opts.maxMemories).map(searchResultToRecall);
  };

  if (opts.maxMemories <= 0) return [];

  // No prompt text: cannot embed; fall back to newest-N listing.
  if (!opts.queryText?.trim()) {
    log("memory recall: no query text, falling back to recent listing", {
      sessionID: opts.sessionID,
      requested: mode,
    });
    return loadRecent();
  }

  const relevant = await loadRelevant();
  if (relevant === null) {
    log("memory recall: semantic search failed, falling back to recent listing", {
      sessionID: opts.sessionID,
      requested: mode,
    });
    // Return directly so both mode never repeats a short or failed recent load.
    return loadRecent();
  }

  if (mode === "relevant") return relevant;

  // both
  if (relevant.length >= opts.maxMemories) return relevant.slice(0, opts.maxMemories);
  const recent = await loadRecent();
  return mergeBoth(relevant, recent, opts.maxMemories);
}

/** Convenience wrapper using CONFIG + session prompt text. */
export async function loadRecallMemoriesForSession(
  containerTag: string,
  sessionID: string,
  queryText: string | null
): Promise<RecallMemory[]> {
  const threshold =
    typeof CONFIG.chatMessage.similarityThreshold === "number"
      ? CONFIG.chatMessage.similarityThreshold
      : CONFIG.similarityThreshold;

  return loadRecallMemories({
    containerTag,
    sessionID,
    queryText,
    maxMemories: CONFIG.chatMessage.maxMemories ?? 3,
    recall: CONFIG.chatMessage.recall ?? "relevant",
    recallScope: CONFIG.chatMessage.recallScope ?? "default",
    defaultScope: CONFIG.memory.defaultScope ?? "project",
    excludeCurrentSession: CONFIG.chatMessage.excludeCurrentSession ?? true,
    maxAgeDays: CONFIG.chatMessage.maxAgeDays,
    similarityThreshold: threshold,
  });
}
