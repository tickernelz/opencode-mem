import { embeddingService } from "../embedding/embedding.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { formatTagsForEmbedding } from "../storage/turso/vector-utils.js";
import { log } from "../shared/logger.js";
import { type MemoryType } from "../types/index.js";
import { userPromptManager } from "../profile/user-prompt/user-prompt-manager.js";
import {
  getMarkdownStatus,
  isMarkdownBackend,
  reindexMarkdownVault,
  writeMemoryMarkdownFile,
} from "../storage/markdown/backend.js";
import { contentHash, packMemoryMarkdown } from "../storage/markdown/document.js";
import { type ReconcileResult } from "../storage/markdown/reconcile.js";
import {
  type ApiResponse,
  type Memory,
  getAllMemoryShards,
  safeToISOString,
  safeJSONParse,
  extractScopeFromTag,
} from "./api-common.js";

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
        const note = {
          id,
          content: data.content,
          type: data.type,
          tags,
          containerTag: data.containerTag,
          createdAt: now,
          updatedAt: now,
          source: "api",
          title: data.displayName,
        };
        meta.markdownRelPath = writeMemoryMarkdownFile(note);
        meta.markdownWriteHash = contentHash(packMemoryMarkdown(note));
        meta.markdownPluginOwned = true;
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
