import { sanitizeMemoryContent } from "./privacy.js";
import { createHash } from "node:crypto";
import { embeddingService } from "../embedding/embedding.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import {
  formatTagsForEmbedding,
  parseSessionIdFromMetadata,
} from "../storage/turso/vector-utils.js";
import { extractScopeFromContainerTag } from "./memory-scope.js";
import { log, serializeError } from "../shared/logger.js";
import type { MemoryType } from "../types/index.js";
import type { MemoryRecord } from "../storage/turso/types.js";
import { isMarkdownBackend, writeMemoryMarkdownFile } from "../storage/markdown/backend.js";
import { pluginMemoryRelPath } from "../storage/markdown/vault.js";
import {
  contentHash,
  packMemoryMarkdown,
  readCaptureMetadata,
} from "../storage/markdown/document.js";

export function safeJSONParse(jsonString: any): any {
  if (!jsonString || typeof jsonString !== "string") {
    return undefined;
  }
  try {
    return JSON.parse(jsonString);
  } catch {
    return undefined;
  }
}

export async function addMemory(
  initialize: () => Promise<void>,
  content: string,
  containerTag: string,
  metadata?: {
    type?: MemoryType;
    source?: "manual" | "auto-capture" | "import" | "api";
    tags?: string[];
    tool?: string;
    sessionID?: string;
    reasoning?: string;
    captureTimestamp?: number;
    displayName?: string;
    userName?: string;
    userEmail?: string;
    projectPath?: string;
    projectName?: string;
    gitRepoUrl?: string;
    [key: string]: unknown;
  },
  options?: { reportReplay?: boolean }
) {
  let phase: "embed" | "embed_tags" | "write" = "embed";
  try {
    await initialize();

    content = sanitizeMemoryContent(content);
    const tags = (metadata?.tags || []).map(sanitizeMemoryContent);
    phase = "embed";
    const vector = await embeddingService.embedWithTimeout(content, { task: "document" });
    let tagsVector: Float32Array | undefined = undefined;

    if (tags.length > 0) {
      phase = "embed_tags";
      tagsVector = await embeddingService.embedWithTimeout(formatTagsForEmbedding(tags), {
        task: "document",
      });
    }

    const { scope, hash } = extractScopeFromContainerTag(containerTag);

    phase = "write";
    return await tursoShardManager.withScopeWriteLock(scope, hash, async () => {
      const promptId = metadata?.promptId;
      const replayId =
        metadata?.source === "auto-capture" && typeof promptId === "string" && promptId.trim()
          ? `mem_capture_${createHash("sha256")
              .update(JSON.stringify([containerTag, promptId]))
              .digest("hex")}`
          : null;
      if (replayId) {
        // A crash can leave the memory committed before its prompt is marked captured.
        // Search older rotated shards too, and retain soft deletion as an explicit decision.
        const shards = await tursoShardManager.getAllShards(scope, hash);
        for (const existingShard of shards) {
          const db = await tursoConnectionManager.getConnection(existingShard.dbPath);
          const existing = await db.get(
            "SELECT id FROM memories WHERE id = ? AND container_tag = ? LIMIT 1",
            [replayId, containerTag]
          );
          if (existing)
            return {
              success: true as const,
              id: replayId,
              ...(options?.reportReplay ? { replayed: true } : {}),
            };
        }
      }
      const shard = await tursoShardManager.getWriteShard(scope, hash);

      const id = replayId ?? `mem_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
      const now = Date.now();

      const {
        displayName,
        userName,
        userEmail,
        projectPath,
        projectName,
        gitRepoUrl,
        type,
        tags: _tags,
        ...dynamicMetadata
      } = metadata || {};

      const sessionId =
        typeof dynamicMetadata.sessionID === "string" ? dynamicMetadata.sessionID : undefined;

      if (isMarkdownBackend()) {
        const note = {
          id,
          content,
          type,
          tags,
          containerTag,
          createdAt: now,
          updatedAt: now,
          source: typeof dynamicMetadata.source === "string" ? dynamicMetadata.source : "manual",
          title: displayName,
          ...readCaptureMetadata(dynamicMetadata),
        };
        writeMemoryMarkdownFile(note);
        dynamicMetadata.markdownWriteHash = contentHash(packMemoryMarkdown(note));
        dynamicMetadata.markdownPluginOwned = true;
        dynamicMetadata.markdownRelPath = pluginMemoryRelPath(id);
        if (!dynamicMetadata.source) dynamicMetadata.source = "manual";
      }

      const record: MemoryRecord = {
        id,
        content,
        vector,
        tagsVector,
        containerTag,
        tags: tags.length > 0 ? tags.join(",") : undefined,
        type,
        createdAt: now,
        updatedAt: now,
        displayName,
        userName,
        userEmail,
        projectPath,
        projectName,
        gitRepoUrl,
        sessionId,
        metadata:
          Object.keys(dynamicMetadata).length > 0 ? JSON.stringify(dynamicMetadata) : undefined,
      };

      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      await tursoVectorSearch.insertVector(db, record);
      await tursoShardManager.incrementVectorCount(shard.id);

      return {
        success: true as const,
        id,
      };
    });
  } catch (error) {
    const serialized = serializeError(error);
    log("addMemory: error", { phase, ...serialized });
    return { success: false as const, error: serialized.error };
  }
}

export async function updateMemory(
  initialize: () => Promise<void>,
  id: string,
  data: {
    content?: string;
    type?: MemoryType;
    tags?: string[];
    metadataPatch?: Record<string, unknown>;
  }
) {
  try {
    if (!id) return { success: false as const, error: "id is required" };
    await initialize();
    await embeddingService.warmup();

    const userShards = await tursoShardManager.getAllShards("user", "");
    const projectShards = await tursoShardManager.getAllShards("project", "");
    const shards = [...userShards, ...projectShards];

    let foundShard = null;
    let existingMemory = null;
    for (const shard of shards) {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const memory = await tursoVectorSearch.getMemoryById(db, id);
      if (memory) {
        foundShard = shard;
        existingMemory = memory;
        break;
      }
    }
    if (!foundShard || !existingMemory) {
      return { success: false as const, error: "Memory not found" };
    }

    // Only a supplied content write is in scope; do not rewrite historical
    // rows merely because another field is edited.
    const newContent = data.content
      ? sanitizeMemoryContent(data.content)
      : String(existingMemory.content);
    const existingTags = existingMemory.tags ? String(existingMemory.tags) : "";
    const tags =
      data.tags?.map(sanitizeMemoryContent) ||
      (existingTags ? existingTags.split(",").map((t: string) => t.trim()) : []);
    const vector = await embeddingService.embedWithTimeout(newContent, { task: "document" });
    let tagsVector: Float32Array | undefined = undefined;
    if (tags.length > 0) {
      tagsVector = await embeddingService.embedWithTimeout(formatTagsForEmbedding(tags), {
        task: "document",
      });
    }

    const db = await tursoConnectionManager.getConnection(foundShard.dbPath);
    const previous = Number(existingMemory.updated_at);
    const updatedAt = Math.max(Date.now(), previous + 1);
    const memoryType = data.type || (existingMemory.type ? String(existingMemory.type) : undefined);
    const containerTag = String(existingMemory.container_tag);
    const existingMeta = safeJSONParse(existingMemory.metadata) || {};
    if (data.metadataPatch) Object.assign(existingMeta, data.metadataPatch);

    const note = isMarkdownBackend()
      ? {
          id,
          content: newContent,
          type: memoryType,
          tags,
          containerTag,
          createdAt: Number(existingMemory.created_at),
          updatedAt,
          source: typeof existingMeta.source === "string" ? existingMeta.source : "api",
          title: existingMemory.display_name ? String(existingMemory.display_name) : undefined,
          ...readCaptureMetadata(existingMeta),
        }
      : null;
    if (note) {
      existingMeta.markdownRelPath = pluginMemoryRelPath(id);
      existingMeta.markdownPluginOwned = true;
      existingMeta.markdownWriteHash = contentHash(packMemoryMarkdown(note));
      delete existingMeta.markdownContentHash;
    }
    const metadataJson = JSON.stringify(existingMeta);
    // Embedding may take seconds. Never resurrect a trashed row or overwrite a newer edit.
    await db.transaction("write", async (tx) => {
      const changed = await tx.run(
        "UPDATE memories SET content = ?, vector = vector32(?), tags_vector = " +
          (tagsVector ? "vector32(?)" : "NULL") +
          ", tags = ?, type = ?, updated_at = ?, metadata = ?, session_id = ? " +
          "WHERE id = ? AND deleted_at IS NULL AND updated_at = ? AND (? = 0 OR COALESCE(is_pinned, 0) = 0)",
        [
          newContent,
          JSON.stringify(Array.from(vector)),
          ...(tagsVector ? [JSON.stringify(Array.from(tagsVector))] : []),
          tags.length ? tags.join(",") : null,
          memoryType || null,
          updatedAt,
          metadataJson,
          parseSessionIdFromMetadata(metadataJson) ??
            (existingMemory.session_id ? String(existingMemory.session_id) : null),
          id,
          previous,
          Number(data.metadataPatch?.updatedByCapture === true),
        ]
      );
      if (changed !== 1) throw new Error("Memory changed during update");
      if (note) writeMemoryMarkdownFile(note);
    });

    return { success: true as const };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    log("updateMemory: error", { id, error: errorMessage });
    return { success: false as const, error: errorMessage };
  }
}
