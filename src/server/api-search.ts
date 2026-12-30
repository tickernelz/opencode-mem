import { embeddingService } from "../embedding/embedding.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { tryExtractScopeFromContainerTag } from "../memory/memory-scope.js";
import { log } from "../shared/logger.js";
import { userPromptManager } from "../profile/user-prompt/user-prompt-manager.js";
import {
  type ApiResponse,
  type PaginatedResponse,
  getAllMemoryShards,
  safeToISOString,
  safeJSONParse,
  extractScopeFromTag,
  getProjectPathFromTag,
} from "./api-common.js";

interface FormattedPrompt {
  type: "prompt";
  id: string;
  sessionId: string;
  content: string;
  createdAt: string;
  projectPath: string | null;
  linkedMemoryId: string | null;
  similarity?: number;
  isContext?: boolean;
}

interface FormattedMemory {
  type: "memory";
  id: string;
  content: string;
  memoryType?: string;
  tags?: string[];
  createdAt: string;
  updatedAt?: string;
  similarity?: number;
  metadata?: Record<string, unknown>;
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
  isPinned?: boolean;
  linkedPromptId?: string;
  isContext?: boolean;
}

type SearchResultItem = FormattedPrompt | FormattedMemory;

export async function handleSearch(
  query: string,
  tag?: string | string[],
  page: number = 1,
  pageSize: number = 20
): Promise<ApiResponse<PaginatedResponse<SearchResultItem>>> {
  try {
    if (!query) return { success: false, error: "query is required" };
    await ensureTursoReady();
    await embeddingService.warmup();
    const queryVector = await embeddingService.embedWithTimeout(query, { task: "query" });
    const memoryResults: any[] = [];
    let promptResults: any[] = [];
    const filterTags = (Array.isArray(tag) ? tag : tag ? [tag] : [])
      .map((t) => t.trim())
      .filter(Boolean);
    if (filterTags.length > 0) {
      const seenMemoryKeys = new Set<string>();
      const promptById = new Map<string, any>();
      for (const filterTag of new Set(filterTags)) {
        const { scope, hash } = extractScopeFromTag(filterTag);
        const shards = await tursoShardManager.getAllShards(scope, hash);
        for (const shard of shards) {
          try {
            const results = await tursoVectorSearch.searchInShard(
              shard,
              queryVector,
              filterTag,
              pageSize * 2,
              query
            );
            for (const result of results) {
              const key = String(result.id ?? `${result.memory}:${result.similarity}`);
              if (seenMemoryKeys.has(key)) continue;
              seenMemoryKeys.add(key);
              memoryResults.push(result);
            }
          } catch (error) {
            log("Shard search error", { shardId: shard.id, error: String(error) });
          }
        }
        const projectPath = await getProjectPathFromTag(filterTag);
        // An undefined path means global prompt search, not an empty project.
        if (scope === "project" && !projectPath) continue;
        const prompts = await userPromptManager.searchPrompts(query, projectPath, pageSize * 2);
        for (const prompt of prompts) promptById.set(prompt.id, prompt);
      }
      promptResults = [...promptById.values()];
    } else {
      const allShards = await getAllMemoryShards();
      const uniqueTags = new Set<string>();
      for (const shard of allShards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const tags = await tursoVectorSearch.getDistinctTags(db);
        for (const t of tags) {
          if (t.container_tag) uniqueTags.add(String(t.container_tag));
        }
      }
      for (const containerTag of uniqueTags) {
        const parsed = tryExtractScopeFromContainerTag(containerTag);
        if (!parsed) {
          log("Skipping invalid container_tag during global search", { containerTag });
          continue;
        }
        const { scope, hash } = parsed;
        const shards = await tursoShardManager.getAllShards(scope, hash);
        for (const shard of shards) {
          try {
            const results = await tursoVectorSearch.searchInShard(
              shard,
              queryVector,
              containerTag,
              pageSize,
              query
            );
            memoryResults.push(...results);
          } catch (error) {
            log("Shard search error", { shardId: shard.id, error: String(error) });
          }
        }
      }
      promptResults = await userPromptManager.searchPrompts(query, undefined, pageSize * 2);
    }

    const formattedPrompts: FormattedPrompt[] = promptResults.map((p) => ({
      type: "prompt",
      id: p.id,
      sessionId: p.sessionId,
      content: p.content,
      createdAt: safeToISOString(p.createdAt),
      projectPath: p.projectPath,
      linkedMemoryId: p.linkedMemoryId,
      similarity: 1.0,
    }));

    const formattedMemories: FormattedMemory[] = memoryResults.map((r: any) => ({
      type: "memory",
      id: r.id,
      content: r.memory,
      memoryType: r.memoryType ?? r.metadata?.type,
      tags: r.tags,
      createdAt: safeToISOString(r.createdAt ?? r.metadata?.createdAt),
      updatedAt:
        r.updatedAt || r.metadata?.updatedAt
          ? safeToISOString(r.updatedAt ?? r.metadata?.updatedAt)
          : undefined,
      similarity: r.similarity,
      metadata: r.metadata,
      displayName: r.displayName,
      userName: r.userName,
      userEmail: r.userEmail,
      projectPath: r.projectPath,
      projectName: r.projectName,
      gitRepoUrl: r.gitRepoUrl,
      isPinned: r.isPinned === 1,
      linkedPromptId: r.metadata?.promptId,
    }));

    const combinedResults = [...formattedMemories, ...formattedPrompts].sort(
      (a: any, b: any) =>
        (b.similarity || 0) - (a.similarity || 0) || b.createdAt.localeCompare(a.createdAt)
    );

    const total = combinedResults.length;
    const totalPages = Math.ceil(total / pageSize);
    const offset = (page - 1) * pageSize;
    const paginatedResults: SearchResultItem[] = combinedResults.slice(offset, offset + pageSize);

    const missingPromptIds = new Set<string>();
    const missingMemoryIds = new Set<string>();
    for (const item of paginatedResults) {
      if (item.type === "memory" && item.linkedPromptId) {
        if (!paginatedResults.some((p) => p.id === item.linkedPromptId))
          missingPromptIds.add(item.linkedPromptId);
      } else if (item.type === "prompt" && item.linkedMemoryId) {
        if (!paginatedResults.some((m) => m.id === item.linkedMemoryId))
          missingMemoryIds.add(item.linkedMemoryId);
      }
    }

    if (missingPromptIds.size > 0) {
      const extraPrompts = await userPromptManager.getPromptsByIds(Array.from(missingPromptIds));
      for (const p of extraPrompts) {
        paginatedResults.push({
          type: "prompt",
          id: p.id,
          sessionId: p.sessionId,
          content: p.content,
          createdAt: safeToISOString(p.createdAt),
          projectPath: p.projectPath,
          linkedMemoryId: p.linkedMemoryId,
          similarity: 0,
          isContext: true,
        });
      }
    }

    if (missingMemoryIds.size > 0) {
      const shards = await getAllMemoryShards();
      for (const shard of shards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        for (const mid of missingMemoryIds) {
          const m = await tursoVectorSearch.getMemoryById(db, mid);
          if (m && !paginatedResults.some((existing) => existing.id === m.id)) {
            paginatedResults.push({
              type: "memory",
              id: String(m.id),
              content: String(m.content),
              memoryType: m.type ? String(m.type) : undefined,
              tags: m.tags
                ? String(m.tags)
                    .split(",")
                    .map((t: string) => t.trim())
                : [],
              createdAt: safeToISOString(m.created_at),
              updatedAt: m.updated_at ? safeToISOString(m.updated_at) : undefined,
              similarity: 0,
              metadata: safeJSONParse(m.metadata),
              displayName: m.display_name ? String(m.display_name) : undefined,
              userName: m.user_name ? String(m.user_name) : undefined,
              userEmail: m.user_email ? String(m.user_email) : undefined,
              projectPath: m.project_path ? String(m.project_path) : undefined,
              projectName: m.project_name ? String(m.project_name) : undefined,
              gitRepoUrl: m.git_repo_url ? String(m.git_repo_url) : undefined,
              isPinned: Number(m.is_pinned) === 1,
              linkedPromptId: safeJSONParse(m.metadata)?.promptId,
              isContext: true,
            });
          }
        }
      }
    }

    return { success: true, data: { items: paginatedResults, total, page, pageSize, totalPages } };
  } catch (error) {
    log("handleSearch: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
