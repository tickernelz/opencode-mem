import { embeddingService } from "../embedding/embedding.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { formatTagsForEmbedding } from "../storage/turso/vector-utils.js";
import {
  extractScopeFromContainerTag,
  tryExtractScopeFromContainerTag,
} from "../memory/memory-scope.js";
import { log } from "../shared/logger.js";
import { CONFIG } from "../config.js";
import {
  MODEL_ID_PATTERN,
  writeModelOverride,
  type ModelOverride,
} from "../shared/model-config-writer.js";
import type { MemoryType } from "../types/index.js";
import { userPromptManager } from "../profile/user-prompt/user-prompt-manager.js";
import type { UserProfileData } from "../profile/user-profile/types.js";
import { sortProfileItems } from "../shared/utils/profile.js";
import { toPublicProfileData } from "../profile/user-profile/profile-utils.js";
import type { ShardInfo } from "../storage/turso/types.js";
import {
  collectDailyStats,
  collectProfileStats,
  collectShardStats,
  type CollectDailyStatsOptions,
} from "../memory/stats-service.js";
import {
  getMarkdownStatus,
  isMarkdownBackend,
  reindexMarkdownVault,
  writeMemoryMarkdownFile,
} from "../storage/markdown/backend.js";
import { pluginMemoryRelPath } from "../storage/markdown/vault.js";
import type { ReconcileResult } from "../storage/markdown/reconcile.js";

async function getAllMemoryShards(): Promise<ShardInfo[]> {
  await ensureTursoReady();
  const projectShards = await tursoShardManager.getAllShards("project", "");
  const userShards = await tursoShardManager.getAllShards("user", "");
  return [...projectShards, ...userShards];
}

interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

interface Memory {
  id: string;
  content: string;
  type?: string;
  tags?: string[];
  createdAt: string;
  updatedAt?: string;
  metadata?: Record<string, unknown>;
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
  isPinned?: boolean;
}

interface TagInfo {
  tag: string;
  tags?: string[];
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
}

interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function safeToISOString(timestamp: any): string {
  try {
    if (timestamp === null || timestamp === undefined) {
      return new Date().toISOString();
    }
    const numValue = typeof timestamp === "bigint" ? Number(timestamp) : Number(timestamp);
    if (isNaN(numValue) || numValue < 0) {
      return new Date().toISOString();
    }
    return new Date(numValue).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function safeJSONParse(jsonString: any): any {
  if (!jsonString || typeof jsonString !== "string") {
    return undefined;
  }
  try {
    return JSON.parse(jsonString);
  } catch {
    return undefined;
  }
}

function extractScopeFromTag(tag: string): { scope: "user" | "project"; hash: string } {
  return extractScopeFromContainerTag(tag);
}

function getProjectPathFromTag(tag: string): Promise<string | undefined> {
  return (async () => {
    const shards = await getAllMemoryShards();
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const tags = await tursoVectorSearch.getDistinctTags(db);
      for (const t of tags) {
        if (t.container_tag === tag && t.project_path) {
          return String(t.project_path);
        }
      }
    }
    return undefined;
  })();
}

function tagInfoFromDistinctRow(t: Record<string, unknown>): TagInfo | null {
  if (!t.container_tag) return null;
  return {
    tag: String(t.container_tag),
    // Project captures store the project root as display_name, which reads as a
    // full path in the tag picker. Prefer the basename; user tags keep theirs.
    displayName: t.project_name
      ? String(t.project_name)
      : t.display_name
        ? String(t.display_name)
        : undefined,
    userName: t.user_name ? String(t.user_name) : undefined,
    userEmail: t.user_email ? String(t.user_email) : undefined,
    projectPath: t.project_path ? String(t.project_path) : undefined,
    projectName: t.project_name ? String(t.project_name) : undefined,
    gitRepoUrl: t.git_repo_url ? String(t.git_repo_url) : undefined,
  };
}

async function collectDistinctTags(
  scope: "user" | "project",
  marker: "_user_" | "_project_"
): Promise<TagInfo[]> {
  const shards = await tursoShardManager.getAllShards(scope, "");
  const tagsMap = new Map<string, TagInfo>();
  for (const shard of shards) {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const tags = await tursoVectorSearch.getDistinctTags(db);
    for (const t of tags) {
      const tagInfo = tagInfoFromDistinctRow(t);
      if (!tagInfo || tagsMap.has(tagInfo.tag) || !tagInfo.tag.includes(marker)) continue;
      tagsMap.set(tagInfo.tag, tagInfo);
    }
  }
  return Array.from(tagsMap.values());
}

export async function handleListTags(
  projectDirectory?: string
): Promise<ApiResponse<{ project: TagInfo[]; user: TagInfo[] }>> {
  try {
    await ensureTursoReady();
    // Tags are stored as SQLite metadata; embedding model is not needed.
    // Calling warmup() here would block on local transformer init in the worker
    // thread and hang every read API. Only handlers that compute similarity
    // (e.g. handleSearch) should warm up the embedding service.
    //
    // Return both scopes: the unfiltered explorer list and /api/v2/stats total
    // already include user + project memories, so the tag dropdown must too.
    const [project, user, labels] = await Promise.all([
      collectDistinctTags("project", "_project_"),
      collectDistinctTags("user", "_user_"),
      tursoShardManager.getTagLabels(),
    ]);
    // A new installation has no captured tags yet. Offer the host project so
    // the explorer can create the first memory without inventing a scope.
    if (projectDirectory && project.length === 0) {
      const { getProjectTagInfo } = await import("../memory/tags.js");
      const current = getProjectTagInfo(projectDirectory);
      project.push({
        tag: current.tag,
        projectName: current.projectName,
        projectPath: current.projectPath,
        displayName: current.projectName || current.displayName,
      });
    }
    // Labels live beside the memories so a rename survives later captures,
    // which would otherwise reintroduce the capture-time display_name.
    const withLabels = (tags: TagInfo[]): TagInfo[] =>
      tags.map((tag) => {
        const label = labels.get(tag.tag);
        return label ? { ...tag, displayName: label } : tag;
      });
    return { success: true, data: { project: withLabels(project), user: withLabels(user) } };
  } catch (error) {
    log("handleListTags: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

/** Container tag shape: `{prefix}_{project|user}_{16 hex}`. */
const TAG_SHAPE_RE = /^[A-Za-z0-9_-]+_(?:project|user)_[a-f0-9]{16}$/;
const MAX_TAG_LABEL_LENGTH = 120;

/**
 * Give a tag a human label. The label is stored once per tag instead of being
 * rewritten onto every memory row, so later captures cannot resurrect the
 * capture-time display_name.
 */
export async function handleSetTagLabel(
  containerTag: string,
  displayName: string
): Promise<ApiResponse<{ tag: string; displayName: string }>> {
  try {
    await ensureTursoReady();
    const tag = String(containerTag || "").trim();
    if (!TAG_SHAPE_RE.test(tag)) {
      return { success: false, error: "Invalid container tag" };
    }
    // Control characters would break the picker and the prompt-context tags.
    const label = Array.from(String(displayName || ""))
      .filter((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code >= 0x20 && code !== 0x7f;
      })
      .join("")
      .trim();
    if (!label) {
      return { success: false, error: "Label is required" };
    }
    if (label.length > MAX_TAG_LABEL_LENGTH) {
      return { success: false, error: `Label must be at most ${MAX_TAG_LABEL_LENGTH} characters` };
    }

    await tursoShardManager.setTagLabel(tag, label);
    return { success: true, data: { tag, displayName: label } };
  } catch (error) {
    log("handleSetTagLabel: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleListMemories(
  tag?: string | string[],
  page: number = 1,
  pageSize: number = 20,
  includePrompts: boolean = true
): Promise<ApiResponse<PaginatedResponse<Memory | any>>> {
  try {
    await ensureTursoReady();
    // Listing only reads SQLite rows; no vector ops happen here.
    // See handleListTags comment - keep embedding init out of read paths.
    const filterTags = (Array.isArray(tag) ? tag : tag ? [tag] : [])
      .map((t) => t.trim())
      .filter(Boolean);
    const allMemories: any[] = [];
    const seenIds = new Set<string>();

    async function pushUnique(memories: any[]) {
      for (const memory of memories) {
        const id = String(memory.id);
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        allMemories.push(memory);
      }
    }

    if (filterTags.length > 0) {
      for (const filterTag of filterTags) {
        const { scope: tagScope, hash } = extractScopeFromTag(filterTag);
        const shards = await tursoShardManager.getAllShards(tagScope, hash);
        for (const shard of shards) {
          const db = await tursoConnectionManager.getConnection(shard.dbPath);
          const memories = await tursoVectorSearch.listMemories(db, filterTag, 10000);
          await pushUnique(memories);
        }
      }
    } else {
      // Iterate both project- and user-scoped shards. Previously this only
      // walked project shards, which silently hid user-scope memories from the
      // listing endpoint (Web UI navigation, /api/v2/memories without a tag
      // filter, …). User-scope memories still showed up in /api/v2/search and
      // /api/v2/stats `byType`, but were invisible in /api/v2/stats `byScope` and
      // unbrowseable in the UI — a confusing UX gap. The filter keeps the
      // defense-in-depth check on container_tag, just widens it to both
      // canonical scope markers.
      const projectShards = await tursoShardManager.getAllShards("project", "");
      const userShards = await tursoShardManager.getAllShards("user", "");
      for (const shard of [...projectShards, ...userShards]) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const memories = await tursoVectorSearch.getAllMemories(db);
        await pushUnique(
          memories.filter(
            (m: any) =>
              m.container_tag?.includes("_project_") || m.container_tag?.includes("_user_")
          )
        );
      }
    }

    const memoriesWithType = allMemories.map((r: any) => {
      const metadata = safeJSONParse(r.metadata);
      return {
        type: "memory",
        id: r.id,
        content: r.content,
        memoryType: r.type,
        tags: r.tags ? r.tags.split(",").map((t: string) => t.trim()) : [],
        createdAt: Number(r.created_at),
        updatedAt: r.updated_at ? Number(r.updated_at) : undefined,
        metadata,
        linkedPromptId: metadata?.promptId,
        displayName: r.display_name,
        userName: r.user_name,
        userEmail: r.user_email,
        projectPath: r.project_path,
        projectName: r.project_name,
        gitRepoUrl: r.git_repo_url,
        isPinned: r.is_pinned === 1,
      };
    });

    let timeline: any[] = memoriesWithType;
    if (includePrompts) {
      const promptById = new Map<string, any>();
      if (filterTags.length === 0) {
        const prompts = await userPromptManager.getCapturedPrompts(undefined);
        for (const p of prompts) promptById.set(p.id, p);
      } else {
        for (const filterTag of filterTags) {
          const projectPath = await getProjectPathFromTag(filterTag);
          const prompts = await userPromptManager.getCapturedPrompts(projectPath);
          for (const p of prompts) promptById.set(p.id, p);
        }
      }
      const promptsWithType = [...promptById.values()].map((p) => ({
        type: "prompt",
        id: p.id,
        sessionId: p.sessionId,
        content: p.content,
        createdAt: p.createdAt,
        projectPath: p.projectPath,
        linkedMemoryId: p.linkedMemoryId,
      }));
      timeline = [...memoriesWithType, ...promptsWithType];
    }

    const linkedPairs = new Map<string, { memory: any; prompt: any }>();
    const standalone: any[] = [];
    for (const item of timeline) {
      if (item.type === "memory" && item.linkedPromptId) {
        if (!linkedPairs.has(item.linkedPromptId)) {
          linkedPairs.set(item.linkedPromptId, { memory: item, prompt: null });
        } else {
          linkedPairs.get(item.linkedPromptId)!.memory = item;
        }
      } else if (item.type === "prompt" && item.linkedMemoryId) {
        if (!linkedPairs.has(item.id)) {
          linkedPairs.set(item.id, { memory: null, prompt: item });
        } else {
          linkedPairs.get(item.id)!.prompt = item;
        }
      } else {
        standalone.push(item);
      }
    }

    const sortedTimeline: any[] = [];
    const pairValues = Array.from(linkedPairs.values());
    const completePairs = pairValues.filter((p) => p.memory && p.prompt);
    // A memory or prompt whose counterpart is missing (linked prompt deleted,
    // or prompt capture off) must still show up in the timeline, unlinked.
    for (const pair of pairValues) {
      if (pair.memory && !pair.prompt) standalone.push(pair.memory);
      else if (pair.prompt && !pair.memory) standalone.push(pair.prompt);
    }

    type TimelineGroup = { kind: "pair"; memory: any; prompt: any } | { kind: "item"; item: any };

    const groups: TimelineGroup[] = [
      ...completePairs.map((p) => ({ kind: "pair" as const, memory: p.memory, prompt: p.prompt })),
      ...standalone.map((item) => ({ kind: "item" as const, item })),
    ];

    groups.sort((a, b) => {
      const pinA = a.kind === "pair" ? Number(!!a.memory.isPinned) : Number(!!a.item.isPinned);
      const pinB = b.kind === "pair" ? Number(!!b.memory.isPinned) : Number(!!b.item.isPinned);
      if (pinA !== pinB) return pinB - pinA;
      const timeA = a.kind === "pair" ? a.memory.createdAt : a.item.createdAt;
      const timeB = b.kind === "pair" ? b.memory.createdAt : b.item.createdAt;
      return timeB - timeA;
    });

    for (const group of groups) {
      if (group.kind === "pair") {
        sortedTimeline.push(group.memory);
        sortedTimeline.push(group.prompt);
      } else {
        sortedTimeline.push(group.item);
      }
    }
    timeline = sortedTimeline;

    const total = timeline.length;
    const totalPages = Math.ceil(total / pageSize);
    const offset = (page - 1) * pageSize;
    const paginatedResults = timeline.slice(offset, offset + pageSize);

    const items = paginatedResults.map((item: any) => {
      if (item.type === "memory") {
        return {
          type: "memory",
          id: item.id,
          content: item.content,
          memoryType: item.memoryType,
          tags: item.tags,
          createdAt: safeToISOString(item.createdAt),
          updatedAt: item.updatedAt ? safeToISOString(item.updatedAt) : undefined,
          metadata: item.metadata,
          linkedPromptId: item.linkedPromptId,
          displayName: item.displayName,
          userName: item.userName,
          userEmail: item.userEmail,
          projectPath: item.projectPath,
          projectName: item.projectName,
          gitRepoUrl: item.gitRepoUrl,
          isPinned: item.isPinned,
        };
      } else {
        return {
          type: "prompt",
          id: item.id,
          sessionId: item.sessionId,
          content: item.content,
          createdAt: safeToISOString(item.createdAt),
          projectPath: item.projectPath,
          linkedMemoryId: item.linkedMemoryId,
        };
      }
    });

    return { success: true, data: { items, total, page, pageSize, totalPages } };
  } catch (error) {
    log("handleListMemories: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleAddMemory(data: {
  content: string;
  containerTag: string;
  type?: MemoryType;
  tags?: string[];
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
}): Promise<ApiResponse<{ id: string }>> {
  try {
    if (!data.content || !data.containerTag) {
      return { success: false, error: "content and containerTag are required" };
    }
    await ensureTursoReady();
    await embeddingService.warmup();
    const tags = (data.tags || []).map((t) => t.trim().toLowerCase());
    const embeddingInput =
      tags.length > 0 ? `${data.content}\nTags: ${tags.join(", ")}` : data.content;

    const vector = await embeddingService.embedWithTimeout(embeddingInput, { task: "document" });
    let tagsVector: Float32Array | undefined = undefined;
    if (tags.length > 0) {
      tagsVector = await embeddingService.embedWithTimeout(formatTagsForEmbedding(tags), {
        task: "document",
      });
    }

    const { scope, hash } = extractScopeFromTag(data.containerTag);

    return tursoShardManager.withScopeWriteLock(scope, hash, async () => {
      const shard = await tursoShardManager.getWriteShard(scope, hash);

      const id = `mem_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
      const now = Date.now();

      const meta: Record<string, unknown> = { source: "api" };
      if (isMarkdownBackend()) {
        writeMemoryMarkdownFile({
          id,
          content: data.content,
          type: data.type,
          tags,
          containerTag: data.containerTag,
          createdAt: now,
          updatedAt: now,
          source: "api",
          title: data.displayName,
        });
        meta.markdownRelPath = pluginMemoryRelPath(id);
      }

      const record = {
        id,
        content: data.content,
        vector,
        tagsVector,
        containerTag: data.containerTag,
        tags: tags.length > 0 ? tags.join(",") : undefined,
        type: data.type,
        createdAt: now,
        updatedAt: now,
        displayName: data.displayName,
        userName: data.userName,
        userEmail: data.userEmail,
        projectPath: data.projectPath,
        projectName: data.projectName,
        gitRepoUrl: data.gitRepoUrl,
        metadata: JSON.stringify(meta),
      };
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      await tursoVectorSearch.insertVector(db, record);
      await tursoShardManager.incrementVectorCount(shard.id);
      return { success: true as const, data: { id } };
    });
  } catch (error) {
    log("handleAddMemory: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleDeleteMemory(
  id: string,
  cascade: boolean = false
): Promise<ApiResponse<{ deletedPrompt: boolean }>> {
  try {
    if (!id) return { success: false, error: "id is required" };
    const shards = await getAllMemoryShards();
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const memory = await tursoVectorSearch.getMemoryById(db, id);
      if (memory) {
        const metadata = safeJSONParse(memory.metadata);
        // Soft-delete keeps the row in trash (recoverable). Markdown files stay
        // until hard-purge so restore can re-surface the same note.
        if (cascade) {
          const linkedPromptId = metadata?.promptId;
          if (linkedPromptId) await userPromptManager.deletePrompt(linkedPromptId);
        }
        const ok = await tursoVectorSearch.softDeleteVector(db, id);
        if (!ok) return { success: false, error: "Memory not found" };
        return {
          success: true,
          data: { deletedPrompt: cascade && !!metadata?.promptId },
        };
      }
    }
    return { success: false, error: "Memory not found" };
  } catch (error) {
    log("handleDeleteMemory: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleListTrash(limit = 200): Promise<
  ApiResponse<
    Array<{
      id: string;
      content: string;
      deletedAt: number;
      mergedInto?: string;
      supersededBy?: string;
      projectName?: string;
      containerTag: string;
    }>
  >
> {
  try {
    const shards = await getAllMemoryShards();
    const items: Array<{
      id: string;
      content: string;
      deletedAt: number;
      mergedInto?: string;
      supersededBy?: string;
      projectName?: string;
      containerTag: string;
    }> = [];
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const rows = await tursoVectorSearch.listDeletedMemories(db, limit);
      for (const row of rows) {
        const meta = safeJSONParse(row.metadata) || {};
        items.push({
          id: String(row.id),
          content: String(row.content),
          deletedAt: Number(row.deleted_at),
          mergedInto: typeof meta.mergedInto === "string" ? meta.mergedInto : undefined,
          supersededBy: typeof meta.supersededBy === "string" ? meta.supersededBy : undefined,
          projectName: row.project_name ? String(row.project_name) : undefined,
          containerTag: String(row.container_tag),
        });
      }
    }
    items.sort((a, b) => b.deletedAt - a.deletedAt);
    return { success: true, data: items.slice(0, limit) };
  } catch (error) {
    log("handleListTrash: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRestoreMemory(id: string): Promise<ApiResponse<{ restored: boolean }>> {
  try {
    if (!id) return { success: false, error: "id is required" };
    const shards = await getAllMemoryShards();
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const memory = await tursoVectorSearch.getMemoryById(db, id, { includeDeleted: true });
      if (!memory || memory.deleted_at == null) continue;
      const ok = await tursoVectorSearch.restoreVector(db, id);
      if (!ok) return { success: false, error: "Failed to restore memory" };
      // Clear merge/supersede pointers so the restored row stands alone again.
      const meta = safeJSONParse(memory.metadata) || {};
      let metaChanged = false;
      if (meta.mergedInto) {
        delete meta.mergedInto;
        metaChanged = true;
      }
      if (meta.supersededBy) {
        delete meta.supersededBy;
        metaChanged = true;
      }
      if (metaChanged) {
        await db.run(`UPDATE memories SET metadata = ? WHERE id = ?`, [JSON.stringify(meta), id]);
      }
      return { success: true, data: { restored: true } };
    }
    return { success: false, error: "Memory not found in trash" };
  } catch (error) {
    log("handleRestoreMemory: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleBulkDelete(
  ids: string[],
  cascade: boolean = false
): Promise<ApiResponse<{ deleted: number }>> {
  try {
    if (!ids || ids.length === 0) return { success: false, error: "ids array is required" };
    let deleted = 0;
    for (const id of ids) {
      const result = await handleDeleteMemory(id, cascade);
      if (result.success) deleted++;
    }
    return { success: true, data: { deleted } };
  } catch (error) {
    log("handleBulkDelete: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleUpdateMemory(
  id: string,
  data: { content?: string; type?: MemoryType; tags?: string[] }
): Promise<ApiResponse<void>> {
  try {
    const { memoryClient } = await import("../memory/client.js");
    const result = await memoryClient.updateMemory(id, data);
    if (!result.success) {
      return { success: false, error: result.error || "Update failed" };
    }
    return { success: true };
  } catch (error) {
    log("handleUpdateMemory: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleGetMemory(id: string): Promise<ApiResponse<Memory>> {
  try {
    if (!id) return { success: false, error: "id is required" };
    const shards = await getAllMemoryShards();
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const m = await tursoVectorSearch.getMemoryById(db, id);
      if (m) {
        return {
          success: true,
          data: {
            id: String(m.id),
            content: String(m.content),
            type: m.type ? String(m.type) : undefined,
            tags: m.tags
              ? String(m.tags)
                  .split(",")
                  .map((t: string) => t.trim())
                  .filter(Boolean)
              : [],
            createdAt: safeToISOString(m.created_at),
            updatedAt: m.updated_at ? safeToISOString(m.updated_at) : undefined,
            metadata: safeJSONParse(m.metadata),
            displayName: m.display_name ? String(m.display_name) : undefined,
            userName: m.user_name ? String(m.user_name) : undefined,
            userEmail: m.user_email ? String(m.user_email) : undefined,
            projectPath: m.project_path ? String(m.project_path) : undefined,
            projectName: m.project_name ? String(m.project_name) : undefined,
            gitRepoUrl: m.git_repo_url ? String(m.git_repo_url) : undefined,
            isPinned: Number(m.is_pinned ?? 0) === 1,
          },
        };
      }
    }
    return { success: false, error: "Memory not found" };
  } catch (error) {
    log("handleGetMemory: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleMarkdownStatus(): Promise<
  ApiResponse<Awaited<ReturnType<typeof getMarkdownStatus>>>
> {
  try {
    const data = await getMarkdownStatus();
    return { success: true, data };
  } catch (error) {
    log("handleMarkdownStatus: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleMarkdownReindex(): Promise<ApiResponse<ReconcileResult>> {
  try {
    if (!isMarkdownBackend()) {
      return { success: false, error: "markdown backend is not enabled" };
    }
    await ensureTursoReady();
    const data = await reindexMarkdownVault();
    return { success: true, data };
  } catch (error) {
    log("handleMarkdownReindex: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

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
      for (const filterTag of filterTags) {
        const { scope, hash } = extractScopeFromTag(filterTag);
        const shards = await tursoShardManager.getAllShards(scope, hash);
        for (const shard of shards) {
          try {
            const results = await tursoVectorSearch.searchInShard(
              shard,
              queryVector,
              filterTag,
              pageSize * 2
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
              pageSize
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

export async function handleStats(
  options: Pick<CollectDailyStatsOptions, "logDir" | "now"> & { probe?: boolean } = {}
): Promise<
  ApiResponse<{
    total: number;
    byScope: { user: number; project: number };
    byType: Record<string, number>;
    generatedAt: string;
    shards: Awaited<ReturnType<typeof collectShardStats>>["shards"];
    profile: Awaited<ReturnType<typeof collectProfileStats>>;
    daily: ReturnType<typeof collectDailyStats>;
    dailyError?: string;
  }>
> {
  try {
    // Ownership/liveness probes must stay cheap: auth already ran, do not open
    // shards or scan logs under the 2s checkServerAvailable timeout.
    if (options.probe) {
      return { success: true };
    }

    // Stats only counts Turso/libSQL rows; no embedding needed.
    // See handleListTags comment - keep embedding init out of read paths.
    // Shard listing failures stay hard errors so /api/v2/stats consumers (explorer
    // header total) never treat an empty total as a successful empty store.
    const memoryShards = await getAllMemoryShards();
    const [shardStats, profile] = await Promise.all([
      collectShardStats(memoryShards),
      collectProfileStats(),
    ]);

    let daily: ReturnType<typeof collectDailyStats> = [];
    let dailyError: string | undefined;
    try {
      daily = collectDailyStats(options);
    } catch (error) {
      dailyError = error instanceof Error ? error.message : String(error);
    }

    return {
      success: true,
      data: {
        total: shardStats.total,
        byScope: shardStats.byScope,
        byType: shardStats.byType,
        generatedAt: new Date().toISOString(),
        shards: shardStats.shards,
        profile,
        daily,
        ...(dailyError ? { dailyError } : {}),
      },
    };
  } catch (error) {
    log("handleStats: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handlePinMemory(id: string): Promise<ApiResponse<void>> {
  try {
    if (!id) return { success: false, error: "id is required" };
    const shards = await getAllMemoryShards();
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const memory = await tursoVectorSearch.getMemoryById(db, id);
      if (memory) {
        await tursoVectorSearch.pinMemory(db, id);
        return { success: true };
      }
    }
    return { success: false, error: "Memory not found" };
  } catch (error) {
    log("handlePinMemory: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleUnpinMemory(id: string): Promise<ApiResponse<void>> {
  try {
    if (!id) return { success: false, error: "id is required" };
    const shards = await getAllMemoryShards();
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const memory = await tursoVectorSearch.getMemoryById(db, id);
      if (memory) {
        await tursoVectorSearch.unpinMemory(db, id);
        return { success: true };
      }
    }
    return { success: false, error: "Memory not found" };
  } catch (error) {
    log("handleUnpinMemory: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRunCleanup(): Promise<
  ApiResponse<{
    deletedCount: number;
    userCount: number;
    projectCount: number;
    aiSessionsDeleted?: number;
  }>
> {
  try {
    const { cleanupService } = await import("../memory/cleanup-service.js");
    const result = await cleanupService.runCleanup();
    return { success: true, data: result };
  } catch (error) {
    log("handleRunCleanup: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRunDeduplication(): Promise<
  ApiResponse<{ exactDuplicatesDeleted: number; nearDuplicateGroups: any[] }>
> {
  try {
    const { deduplicationService } = await import("../memory/deduplication-service.js");
    const result = await deduplicationService.detectAndRemoveDuplicates();
    return { success: true, data: result };
  } catch (error) {
    log("handleRunDeduplication: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleDreamingStatus(): Promise<
  ApiResponse<
    ReturnType<(typeof import("../memory/dreaming-service.js"))["dreamingService"]["getStatus"]>
  >
> {
  try {
    const { dreamingService } = await import("../memory/dreaming-service.js");
    return { success: true, data: dreamingService.getStatus() };
  } catch (error) {
    log("handleDreamingStatus: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRunDreaming(
  directory?: string
): Promise<
  ApiResponse<
    Awaited<ReturnType<(typeof import("../memory/dreaming-service.js"))["dreamingService"]["run"]>>
  >
> {
  try {
    // Manual runs are always allowed. `dreaming.enabled` only gates the
    // background scheduler (see DreamingService.shouldRun / maybeRun).
    const { dreamingService } = await import("../memory/dreaming-service.js");
    const result = await dreamingService.run(directory);
    return { success: true, data: result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("already running")) {
      return { success: false, error: "already_running" };
    }
    if (message === "dreaming_provider_unavailable") {
      return { success: false, error: "dreaming_provider_unavailable" };
    }
    log("handleRunDreaming: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleDetectMigration(): Promise<
  ApiResponse<{
    needsMigration: boolean;
    configDimensions: number;
    configModel: string;
    configFingerprint: string;
    shardMismatches: any[];
  }>
> {
  try {
    const { migrationService } = await import("../memory/migration-service.js");
    const result = await migrationService.detectDimensionMismatch();
    return { success: true, data: result };
  } catch (error) {
    log("handleDetectMigration: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRunMigration(
  strategy: "fresh-start" | "re-embed",
  options?: { force?: boolean }
): Promise<
  ApiResponse<{
    success: boolean;
    strategy: string;
    deletedShards: number;
    reEmbeddedMemories: number;
    duration: number;
    error?: string;
  }>
> {
  try {
    const { migrationService } = await import("../memory/migration-service.js");
    const result = await migrationService.migrateToNewModel(strategy, undefined, options);
    return { success: result.success, data: result };
  } catch (error) {
    log("handleRunMigration: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleDeletePrompt(
  id: string,
  cascade: boolean = false
): Promise<ApiResponse<{ deletedMemory: boolean }>> {
  try {
    if (!id) return { success: false, error: "id is required" };
    const prompt = await userPromptManager.getPromptById(id);
    if (!prompt) return { success: false, error: "Prompt not found" };
    let deletedMemory = false;
    if (cascade && prompt.linkedMemoryId) {
      const result = await handleDeleteMemory(prompt.linkedMemoryId, false);
      if (result.success) deletedMemory = true;
    }
    await userPromptManager.deletePrompt(id);
    return { success: true, data: { deletedMemory } };
  } catch (error) {
    log("handleDeletePrompt: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleBulkDeletePrompts(
  ids: string[],
  cascade: boolean = false
): Promise<ApiResponse<{ deleted: number }>> {
  try {
    if (!ids || ids.length === 0) return { success: false, error: "ids array is required" };
    let deleted = 0;
    for (const id of ids) {
      const result = await handleDeletePrompt(id, cascade);
      if (result.success) deleted++;
    }
    return { success: true, data: { deleted } };
  } catch (error) {
    log("handleBulkDeletePrompts: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleGetUserProfile(userId?: string): Promise<ApiResponse<any>> {
  try {
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { getTags } = await import("../memory/tags.js");
    let targetUserId = userId;
    if (!targetUserId) {
      const tags = getTags(process.cwd());
      targetUserId = tags.user.userEmail || "unknown";
    }
    const profile = await userProfileManager.getActiveProfile(targetUserId);
    if (!profile)
      return {
        success: true,
        data: {
          exists: false,
          userId: targetUserId,
          message: "No profile found. Keep chatting to build your profile.",
        },
      };
    const profileData = JSON.parse(profile.profileData);
    profileData.preferences = sortProfileItems(profileData.preferences as any[], "confidence");
    profileData.patterns = sortProfileItems(profileData.patterns as any[], "frequency");
    profileData.workflows = sortProfileItems(profileData.workflows as any[], "frequency");
    return {
      success: true,
      data: {
        exists: true,
        id: profile.id,
        userId: profile.userId,
        displayName: profile.displayName,
        userName: profile.userName,
        userEmail: profile.userEmail,
        version: profile.version,
        createdAt: safeToISOString(profile.createdAt),
        lastAnalyzedAt: safeToISOString(profile.lastAnalyzedAt),
        totalPromptsAnalyzed: profile.totalPromptsAnalyzed,
        profileData: toPublicProfileData(profileData),
      },
    };
  } catch (error) {
    log("handleGetUserProfile: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleGetProfileChangelog(
  profileId: string,
  limit: number = 5
): Promise<ApiResponse<any[]>> {
  try {
    if (!profileId) return { success: false, error: "profileId is required" };
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const changelogs = await userProfileManager.getProfileChangelogs(profileId, limit);
    const formattedChangelogs = changelogs.map((c) => ({
      id: c.id,
      profileId: c.profileId,
      version: c.version,
      changeType: c.changeType,
      changeSummary: c.changeSummary,
      createdAt: safeToISOString(c.createdAt),
    }));
    return { success: true, data: formattedChangelogs };
  } catch (error) {
    log("handleGetProfileChangelog: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleGetProfileSnapshot(changelogId: string): Promise<ApiResponse<any>> {
  try {
    if (!changelogId) return { success: false, error: "changelogId is required" };
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const changelog = await userProfileManager.getChangelogById(changelogId);
    if (!changelog) return { success: false, error: "Changelog not found" };
    const profileData = toPublicProfileData(JSON.parse(changelog.profileDataSnapshot));
    return {
      success: true,
      data: {
        version: changelog.version,
        createdAt: safeToISOString(changelog.createdAt),
        profileData,
      },
    };
  } catch (error) {
    log("handleGetProfileSnapshot: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRefreshProfile(userId?: string): Promise<ApiResponse<any>> {
  try {
    const { getTags } = await import("../memory/tags.js");
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { userPromptManager } = await import("../profile/user-prompt/user-prompt-manager.js");
    let targetUserId = userId;
    if (!targetUserId) {
      const tags = getTags(process.cwd());
      targetUserId = tags.user.userEmail || "unknown";
    }
    const profile = await userProfileManager.getActiveProfile(targetUserId);
    let decayApplied = false;
    if (profile) {
      const pData = JSON.parse(profile.profileData);
      const { data: decayed, hasChanges } = userProfileManager.decayInMemory(pData);
      if (hasChanges) {
        await userProfileManager.updateProfile(profile.id, decayed, 0, "Applied confidence decay");
        decayApplied = true;
      }
    }
    const unanalyzedCount = await userPromptManager.countUnanalyzedForUserLearning();
    return {
      success: true,
      data: {
        message: decayApplied ? "Profile confidence decay applied" : "Profile refresh queued",
        profileExists: Boolean(profile),
        decayApplied,
        unanalyzedPrompts: unanalyzedCount,
        note: "Confidence decay runs immediately; AI profile learning still runs when the prompt threshold is reached",
      },
    };
  } catch (error) {
    log("handleRefreshProfile: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

// Temporary storage for pending AI cleanup results (userId → result)
const pendingCleanups = new Map<
  string,
  {
    cleaned: UserProfileData;
    oldProfileData: UserProfileData;
    diff: any;
    allMerged: Array<{ ids: string[]; result: string }>;
    allRemovedIds: string[];
    includeIds?: string[];
    profileVersion: number;
    expiresAt: number;
  }
>();

export async function handleAICleanup(
  userId?: string,
  includeIds?: string[],
  profileVersion?: number,
  directory?: string
): Promise<ApiResponse<any>> {
  try {
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { getTags } = await import("../memory/tags.js");
    const { aiCleanupProfile, aiCleanupProfileFromIndexed, filterProfileForCleanup } =
      await import("../profile/user-profile/ai-cleanup.js");

    let targetUserId = userId;
    if (!targetUserId) {
      const tags = getTags(process.cwd());
      targetUserId = tags.user.userEmail || "unknown";
    }

    const profile = await userProfileManager.getActiveProfile(targetUserId);
    if (!profile) {
      return { success: false, error: "No profile found to clean up" };
    }
    if (profileVersion !== undefined && profile.version !== profileVersion) {
      return { success: false, error: "Profile changed. Reload it before running AI cleanup." };
    }

    const profileData: UserProfileData = JSON.parse(profile.profileData);
    profileData.preferences = sortProfileItems(profileData.preferences as any[], "confidence");
    profileData.patterns = sortProfileItems(profileData.patterns as any[], "frequency");
    profileData.workflows = sortProfileItems(profileData.workflows as any[], "frequency");

    let indexed;
    let result;
    const scopedIds = includeIds && includeIds.length > 0 ? includeIds : undefined;
    if (scopedIds) {
      indexed = filterProfileForCleanup(profileData, scopedIds);
      result = await aiCleanupProfileFromIndexed(indexed, directory);
    } else {
      result = await aiCleanupProfile(profileData, directory);
    }

    pendingCleanups.set(targetUserId, {
      cleaned: result.cleaned,
      oldProfileData: profileData,
      diff: result.diff,
      allMerged: result.diff?.merged || [],
      allRemovedIds: (result.diff?.removed || []).map((r: any) => r.id),
      includeIds: scopedIds,
      profileVersion: profile.version,
      expiresAt: Date.now() + 30 * 60 * 1000,
    });

    return {
      success: true,
      data: {
        // Strip embeddings only on the HTTP response; pendingCleanups keeps
        // full vectors for apply/merge.
        old: toPublicProfileData(profileData),
        new: toPublicProfileData(result.cleaned),
        changes: result.diff,
      },
    };
  } catch (error) {
    log("handleAICleanup: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

/**
 * Merge an AI-cleanup result into a full profile.
 * When includeIds is set, only scoped items are mutated; everything else is preserved.
 */
export function mergeCleanupIntoProfile(args: {
  currentProfile: UserProfileData;
  oldProfileData: UserProfileData;
  cleanedData: UserProfileData;
  includeIds?: string[];
  acceptedMerged?: string[][];
  acceptedRemoved?: string[];
  allMerged?: Array<{ ids: string[]; result: string }>;
  allRemovedIds?: string[];
  /** True when the client sent acceptance arrays (even if empty = reject all). */
  explicitAcceptance?: boolean;
}): UserProfileData {
  const {
    currentProfile,
    oldProfileData,
    cleanedData,
    includeIds,
    acceptedMerged = [],
    acceptedRemoved = [],
    allMerged = [],
    allRemovedIds = [],
    explicitAcceptance = false,
  } = args;

  // Start from cleaned data, then restore any rejected removals/merges.
  const scopedResult: UserProfileData = {
    preferences: [...cleanedData.preferences],
    patterns: [...cleanedData.patterns],
    workflows: [...cleanedData.workflows],
  };

  if (explicitAcceptance) {
    for (const id of acceptedRemoved) {
      removeItemFromProfile(scopedResult, oldProfileData, id);
    }

    for (const ids of acceptedMerged) {
      for (let i = 1; i < ids.length; i++) {
        removeItemFromProfile(scopedResult, oldProfileData, ids[i] ?? "");
      }
    }

    const acceptedTargetIds = new Set(acceptedMerged.map((g) => g[0]));
    for (const merge of allMerged) {
      const groupIds = merge.ids;
      if (groupIds.length <= 1) continue;
      if (acceptedTargetIds.has(groupIds[0])) continue;
      removeOneByDescription(scopedResult, merge.result, itemTypeFromId(groupIds[0] ?? ""));
      for (const id of groupIds) {
        if (id) pushItemFromProfile(scopedResult, oldProfileData, id);
      }
    }

    const acceptedRemovedSet = new Set(acceptedRemoved);
    for (const removedId of allRemovedIds) {
      if (acceptedRemovedSet.has(removedId)) continue;
      pushItemFromProfile(scopedResult, oldProfileData, removedId);
    }
  }

  // Full-profile cleanup: cleaned (+ acceptance) replaces the whole profile.
  if (!includeIds || includeIds.length === 0) {
    return scopedResult;
  }

  // Partial selection: mutate only the analyzed scope inside the current full profile.
  const result: UserProfileData = {
    preferences: [...currentProfile.preferences],
    patterns: [...currentProfile.patterns],
    workflows: [...currentProfile.workflows],
  };

  for (const id of includeIds) {
    removeItemFromProfile(result, oldProfileData, id);
  }

  result.preferences.push(...scopedResult.preferences);
  result.patterns.push(...scopedResult.patterns);
  result.workflows.push(...scopedResult.workflows);

  return result;
}

function pushItemFromProfile(target: UserProfileData, source: UserProfileData, id: string): void {
  const srcItem = findItemById(source, id);
  if (!srcItem) return;
  const { id: _id, ...rest } = srcItem as any;
  if (id.startsWith("pref_")) target.preferences.push(rest);
  else if (id.startsWith("pat_")) target.patterns.push(rest);
  else if (id.startsWith("wf_")) target.workflows.push(rest);
}

export async function handleApplyCleanup(userId?: string, body?: any): Promise<ApiResponse<any>> {
  try {
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { getTags } = await import("../memory/tags.js");

    let targetUserId = userId;
    if (!targetUserId) {
      const tags = getTags(process.cwd());
      targetUserId = tags.user.userEmail || "unknown";
    }

    const pending = pendingCleanups.get(targetUserId);
    if (!pending) {
      return { success: false, error: "No pending cleanup found. Run AI cleanup first." };
    }

    if (Date.now() > pending.expiresAt) {
      pendingCleanups.delete(targetUserId);
      return { success: false, error: "Cleanup session expired. Run AI cleanup again." };
    }

    const profile = await userProfileManager.getActiveProfile(targetUserId);
    if (!profile) {
      return { success: false, error: "Profile not found" };
    }
    if (profile.version !== pending.profileVersion) {
      pendingCleanups.delete(targetUserId);
      return { success: false, error: "Profile changed. Run AI cleanup again." };
    }

    const cleanedData = body?.profile || pending.cleaned;
    const acceptedMerged: string[][] = Array.isArray(body?.acceptedMerged)
      ? body.acceptedMerged
      : [];
    const acceptedRemoved: string[] = Array.isArray(body?.acceptedRemoved)
      ? body.acceptedRemoved
      : [];
    const explicitAcceptance =
      Array.isArray(body?.acceptedMerged) || Array.isArray(body?.acceptedRemoved);
    const existingData: UserProfileData = JSON.parse(profile.profileData);

    const result = mergeCleanupIntoProfile({
      currentProfile: existingData,
      oldProfileData: pending.oldProfileData,
      cleanedData,
      includeIds: pending.includeIds,
      acceptedMerged,
      acceptedRemoved,
      allMerged: pending.allMerged,
      allRemovedIds: pending.allRemovedIds,
      explicitAcceptance,
    });

    const partial = (pending.includeIds && pending.includeIds.length > 0) || explicitAcceptance;

    const success = await userProfileManager.updateProfile(
      profile.id,
      result,
      0,
      partial ? "AI cleanup applied (partial)" : "AI cleanup applied"
    );

    if (!success) {
      return { success: false, error: "Profile was modified by another session. Please retry." };
    }

    pendingCleanups.delete(targetUserId);

    return {
      success: true,
      data: {
        message: partial ? "Partial cleanup applied" : "Cleanup applied successfully",
        version: profile.version + 1,
      },
    };
  } catch (error) {
    log("handleApplyCleanup: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

function itemTypeFromId(id: string): string {
  if (id.startsWith("pref_")) return "preferences";
  if (id.startsWith("pat_")) return "patterns";
  return "workflows";
}
function findItemById(profile: UserProfileData, id: string): any | null {
  if (typeof id !== "string" || !id.includes("_")) return null;
  const parts = id.split("_");
  const prefix = parts[0];
  const idx = parseInt(parts[1] || "", 10);
  if (isNaN(idx)) return null;

  if (prefix === "pref") return profile.preferences[idx] || null;
  if (prefix === "pat") return profile.patterns[idx] || null;
  if (prefix === "wf") return profile.workflows[idx] || null;

  return null;
}
function removeItemFromProfile(
  target: UserProfileData,
  source: UserProfileData,
  id: string
): boolean {
  const sourceItem = findItemById(source, id);
  if (!sourceItem) return false;
  const itemType = itemTypeFromId(id) as keyof Pick<
    UserProfileData,
    "preferences" | "patterns" | "workflows"
  >;
  const items = target[itemType] as any[];
  const sourceKey = profileItemIdentityKey(sourceItem);
  const index = items.findIndex((item) => profileItemIdentityKey(item) === sourceKey);
  if (index < 0) return false;
  items.splice(index, 1);
  return true;
}
function profileItemIdentityKey(item: any): string {
  return JSON.stringify({
    category: item.category ?? null,
    description: item.description ?? null,
    steps: Array.isArray(item.steps) ? item.steps : null,
  });
}
function removeOneByDescription(profile: UserProfileData, desc: string, itemType: string): boolean {
  const items = profile[
    itemType as keyof Pick<UserProfileData, "preferences" | "patterns" | "workflows">
  ] as any[];
  const index = items.findIndex((item) => item.description === desc);
  if (index < 0) return false;
  items.splice(index, 1);
  return true;
}

export async function handleUpdateProfileItem(body?: any): Promise<ApiResponse<any>> {
  try {
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { getTags } = await import("../memory/tags.js");

    const tags = getTags(process.cwd());
    const userId = tags.user.userEmail || "unknown";
    if (!userId) return { success: false, error: "Unable to resolve user identity" };

    const profile = await userProfileManager.getActiveProfile(userId);
    if (!profile) return { success: false, error: "No profile found" };

    const { type, index, action, category, description, steps } = body || {};
    if (!type || index === undefined || !action) {
      return { success: false, error: "type, index, and action are required" };
    }
    if (!["preferences", "patterns", "workflows"].includes(type)) {
      return { success: false, error: "type must be preferences, patterns, or workflows" };
    }
    if (!["edit", "delete"].includes(action)) {
      return { success: false, error: "action must be edit or delete" };
    }

    const profileData: UserProfileData = JSON.parse(profile.profileData);
    const items: any[] = (profileData as any)[type] || [];
    // Re-sort to match handleGetUserProfile's display order
    const metric = type === "preferences" ? "confidence" : "frequency";
    const sorted = sortProfileItems(items as any[], metric);

    if (index < 0 || index >= sorted.length) {
      return { success: false, error: "index out of range" };
    }

    if (action === "delete") {
      sorted.splice(index, 1);
    } else {
      const item = sorted[index];
      if (!item) return { success: false, error: "Item not found" };
      if (category !== undefined && type !== "workflows") item.category = category;
      if (description !== undefined && description !== item.description) {
        item.description = description;
        item.centroid = undefined;
        item.anchor = undefined;
      }
      if (steps !== undefined && Array.isArray(steps) && type === "workflows") item.steps = steps;
    }

    (profileData as any)[type] = sorted;

    const changeSummary =
      action === "delete"
        ? `Deleted ${type.slice(0, -1)} at index ${index}`
        : `Edited ${type.slice(0, -1)} at index ${index}`;

    const success = await userProfileManager.updateProfile(
      profile.id,
      profileData,
      0,
      changeSummary
    );
    if (!success)
      return { success: false, error: "Profile was modified by another session. Please retry." };

    return {
      success: true,
      data: { message: `${action} successful`, version: profile.version + 1 },
    };
  } catch (error) {
    log("handleUpdateProfileItem: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export type ProviderDirectoryEntry = {
  id: string;
  name: string;
  connected: boolean;
  models: Array<{ id: string; name: string }>;
};

export interface ModelProviderStatus {
  /** True when opencodeProvider + explicit opencodeModel are set (not "inherit"). */
  configured: boolean;
  /** True when memoryModel + memoryApiUrl are set (external manual path). */
  externalConfigured: boolean;
  providerID: string | null;
  modelID: string | null;
}

export interface ModelProviderCatalog extends ModelProviderStatus {
  available: boolean;
  reason?: string;
  providers: Array<{
    id: string;
    name: string;
    connected: boolean;
    models: Array<{ id: string; name: string }>;
  }>;
}

function modelProviderStatus(): ModelProviderStatus {
  const configured = Boolean(
    CONFIG.opencodeProvider && CONFIG.opencodeModel && CONFIG.opencodeModel !== "inherit"
  );
  const externalConfigured = Boolean(CONFIG.memoryModel && CONFIG.memoryApiUrl);
  return {
    configured,
    externalConfigured,
    providerID: CONFIG.opencodeProvider ?? null,
    modelID: CONFIG.opencodeModel ?? null,
  };
}

/** Keep the first entry per model id so keyed UI lists cannot crash (#535). */
export function dedupeProviderModelsById(
  models: Array<{ id: string; name: string }>
): Array<{ id: string; name: string }> {
  const seen = new Map<string, { id: string; name: string }>();
  for (const model of models) {
    const id = String(model.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.set(id, { id, name: String(model.name ?? id) });
  }
  return [...seen.values()];
}

export function normalizeProviderDirectory(
  providers: ProviderDirectoryEntry[]
): ProviderDirectoryEntry[] {
  return providers.map((provider) => ({
    ...provider,
    models: dedupeProviderModelsById(provider.models ?? []),
  }));
}

export async function handleGetModelProvider(
  loadDirectory?: () => Promise<ProviderDirectoryEntry[]>
): Promise<ApiResponse<ModelProviderCatalog>> {
  const status = modelProviderStatus();

  try {
    const { loadOpencodeProvider } = await import("../ai/opencode-provider-loader.js");
    const { getProviderCatalog, isProviderConnected } = await loadOpencodeProvider();
    let catalog: ProviderDirectoryEntry[] = getProviderCatalog().map((provider) => ({
      id: provider.id,
      name: provider.name,
      connected: isProviderConnected(provider.id),
      models: provider.models,
    }));
    if (catalog.length === 0 && loadDirectory) {
      catalog = await loadDirectory();
    }
    catalog = normalizeProviderDirectory(catalog);
    if (catalog.length === 0) {
      return {
        success: true,
        data: {
          ...status,
          available: false,
          reason: "provider directory not loaded",
          providers: [],
        },
      };
    }
    return {
      success: true,
      data: { ...status, available: true, providers: catalog },
    };
  } catch (error) {
    return { success: false, error: String(error) };
  }
}

export async function handleSetModelProvider(
  body: unknown,
  projectDirectory?: string,
  reloadConfig?: () => void
): Promise<
  ApiResponse<{
    writtenTo: string;
    providerID: string;
    modelID: string;
    requiresReload: boolean;
  }>
> {
  const input = (body ?? {}) as Partial<ModelOverride>;
  const providerID = typeof input.providerID === "string" ? input.providerID.trim() : "";
  const modelID = typeof input.modelID === "string" ? input.modelID.trim() : "";
  if (!MODEL_ID_PATTERN.test(providerID) || !MODEL_ID_PATTERN.test(modelID)) {
    return {
      success: false,
      error: "providerID and modelID must be non-empty provider/model identifiers",
    };
  }

  try {
    const { initConfig, resolveModelConfigPath } = await import("../config.js");
    const writtenTo = resolveModelConfigPath(projectDirectory);
    writeModelOverride(writtenTo, { providerID, modelID });

    let requiresReload = true;
    if (reloadConfig) {
      reloadConfig();
    } else if (projectDirectory) {
      initConfig(projectDirectory);
    }
    if (reloadConfig || projectDirectory) {
      requiresReload = CONFIG.opencodeProvider !== providerID || CONFIG.opencodeModel !== modelID;
    }

    log("model provider override saved", { writtenTo, providerID, modelID, requiresReload });
    return { success: true, data: { writtenTo, providerID, modelID, requiresReload } };
  } catch (error) {
    log("model provider override failed", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

function skillToApi(skill: {
  id: string;
  name: string;
  description: string;
  content: string;
  autoinvoke: boolean;
  enabled: boolean;
  containerTag: string | null;
  createdAt: number;
  updatedAt: number;
}) {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    content: skill.content,
    autoinvoke: skill.autoinvoke,
    enabled: skill.enabled,
    containerTag: skill.containerTag,
    createdAt: safeToISOString(skill.createdAt),
    updatedAt: safeToISOString(skill.updatedAt),
  };
}

export async function handleListSkills(options?: {
  containerTag?: string;
  enabledOnly?: boolean;
}): Promise<ApiResponse<{ items: ReturnType<typeof skillToApi>[] }>> {
  try {
    const { skillsManager } = await import("../skills/skills-manager.js");
    const items = await skillsManager.list({
      containerTag: options?.containerTag,
      enabledOnly: options?.enabledOnly,
    });
    return { success: true, data: { items: items.map(skillToApi) } };
  } catch (error) {
    log("handleListSkills: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleGetSkill(
  id: string
): Promise<ApiResponse<ReturnType<typeof skillToApi>>> {
  try {
    const { skillsManager } = await import("../skills/skills-manager.js");
    const skill = await skillsManager.get(id);
    if (!skill) return { success: false, error: `Skill not found: ${id}` };
    return { success: true, data: skillToApi(skill) };
  } catch (error) {
    log("handleGetSkill: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleCreateSkill(body: {
  id?: string;
  name?: string;
  description?: string;
  content?: string;
  autoinvoke?: boolean;
  enabled?: boolean;
  containerTag?: string | null;
}): Promise<ApiResponse<ReturnType<typeof skillToApi>>> {
  try {
    if (!body?.id || !body?.name || !body?.content) {
      return { success: false, error: "id, name, and content are required" };
    }
    const { skillsManager } = await import("../skills/skills-manager.js");
    const skill = await skillsManager.create({
      id: body.id,
      name: body.name,
      description: body.description,
      content: body.content,
      autoinvoke: body.autoinvoke,
      enabled: body.enabled,
      containerTag: body.containerTag,
    });
    return { success: true, data: skillToApi(skill) };
  } catch (error) {
    log("handleCreateSkill: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleUpdateSkill(
  id: string,
  body: {
    name?: string;
    description?: string;
    content?: string;
    autoinvoke?: boolean;
    enabled?: boolean;
    containerTag?: string | null;
  }
): Promise<ApiResponse<ReturnType<typeof skillToApi>>> {
  try {
    const { skillsManager } = await import("../skills/skills-manager.js");
    const skill = await skillsManager.update(id, body);
    return { success: true, data: skillToApi(skill) };
  } catch (error) {
    log("handleUpdateSkill: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleDeleteSkill(id: string): Promise<ApiResponse<{ deleted: boolean }>> {
  try {
    const { skillsManager } = await import("../skills/skills-manager.js");
    const deleted = await skillsManager.delete(id);
    if (!deleted) return { success: false, error: `Skill not found: ${id}` };
    return { success: true, data: { deleted: true } };
  } catch (error) {
    log("handleDeleteSkill: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleSkillsCatalogIndex(): Promise<
  ApiResponse<{ skills: Array<{ name: string; version: string; files: string[] }> }>
> {
  try {
    const { skillsManager } = await import("../skills/skills-manager.js");
    const catalog = await skillsManager.toHttpCatalog();
    return { success: true, data: catalog };
  } catch (error) {
    log("handleSkillsCatalogIndex: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleSkillsCatalogFile(
  id: string
): Promise<ApiResponse<{ markdown: string }>> {
  try {
    const { skillsManager } = await import("../skills/skills-manager.js");
    const markdown = await skillsManager.toCatalogMarkdown(id);
    if (!markdown) return { success: false, error: `Skill not found: ${id}` };
    return { success: true, data: { markdown } };
  } catch (error) {
    log("handleSkillsCatalogFile: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
