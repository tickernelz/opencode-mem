import { embeddingService } from "../embedding/embedding.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import {
  extractScopeFromContainerTag,
  resolveMemoryScope,
  type MemoryScopeRef,
} from "./memory-scope.js";
import { CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import type { MemoryListFilters, MemorySearchOptions } from "../storage/turso/types.js";

import { addMemory, updateMemory, safeJSONParse } from "./memory-writes.js";
export type MemoryScope = "project" | "all-projects";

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

function resolveScopeValue(scope: MemoryScope, containerTag: string): MemoryScopeRef[] {
  return resolveMemoryScope(scope, containerTag);
}

export class LocalMemoryClient {
  private initPromise: Promise<void> | null = null;
  private isInitialized: boolean = false;

  constructor() {}

  private async initialize(): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        await ensureTursoReady();
        this.isInitialized = true;
      } catch (error) {
        this.initPromise = null;
        log("Turso initialization failed", { error: String(error) });
        throw error;
      }
    })();

    return this.initPromise;
  }

  async warmup(progressCallback?: (progress: any) => void): Promise<void> {
    await this.initialize();
    await embeddingService.warmup(progressCallback);
  }

  async isReady(): Promise<boolean> {
    return this.isInitialized && embeddingService.isWarmedUp;
  }

  getEmbeddingInitError(): string | null {
    return embeddingService.initError;
  }

  getStatus(): {
    dbConnected: boolean;
    modelLoaded: boolean;
    ready: boolean;
    embeddingError: string | null;
  } {
    return {
      dbConnected: this.isInitialized,
      modelLoaded: embeddingService.isWarmedUp,
      ready: this.isInitialized && embeddingService.isWarmedUp,
      embeddingError: embeddingService.initError,
    };
  }

  reset(): void {
    this.isInitialized = false;
    this.initPromise = null;
  }

  async close(): Promise<void> {
    // Release one plugin-instance lease. Only the last live instance of this
    // package copy closes its Turso pool — otherwise a disposing session races
    // sibling idle handlers with "database connection is not open" (#443).
    const { releasePluginTurso } = await import("../storage/turso/lifecycle.js");
    const closed = await releasePluginTurso();
    if (closed) {
      // Process-wide like the pool: only the last instance may drop the model.
      // Optional: test stubs for embeddingService may omit dispose.
      if (typeof embeddingService.dispose === "function") {
        await embeddingService.dispose("client-close");
      }
      this.reset();
    }
  }

  async searchMemories(
    query: string,
    containerTag: string,
    scope: MemoryScope = "project",
    options: MemorySearchOptions & { limit?: number; similarityThreshold?: number } = {}
  ) {
    try {
      await this.initialize();

      const queryVector = await embeddingService.embedWithTimeout(query, { task: "query" });
      const resolved = resolveScopeValue(scope, containerTag);
      const shards = (
        await Promise.all(
          resolved.map((ref) => tursoShardManager.getAllShards(ref.scope, ref.hash))
        )
      ).flat();

      if (shards.length === 0) {
        return { success: true as const, results: [], total: 0, timing: 0 };
      }

      const limit = options.limit ?? CONFIG.maxMemories;
      const similarityThreshold = options.similarityThreshold ?? CONFIG.similarityThreshold;

      const { results, warnings } = await tursoVectorSearch.searchAcrossShards(
        shards,
        queryVector,
        scope === "all-projects" ? "" : containerTag,
        limit,
        similarityThreshold,
        query,
        options
      );

      return {
        success: true as const,
        results,
        total: results.length,
        timing: 0,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("searchMemories: error", { error: errorMessage });
      return { success: false as const, error: errorMessage, results: [], total: 0, timing: 0 };
    }
  }

  async addMemory(
    content: string,
    containerTag: string,
    metadata?: Parameters<typeof addMemory>[3],
    options?: { reportReplay?: boolean }
  ) {
    return addMemory(() => this.initialize(), content, containerTag, metadata, options);
  }

  async updateMemory(id: string, data: Parameters<typeof updateMemory>[2]) {
    return updateMemory(() => this.initialize(), id, data);
  }

  async deleteMemory(memoryId: string, metaPatch?: Record<string, unknown>) {
    try {
      await this.initialize();

      const userShards = await tursoShardManager.getAllShards("user", "");
      const projectShards = await tursoShardManager.getAllShards("project", "");
      const allShards = [...userShards, ...projectShards];

      for (const shard of allShards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const memory = await tursoVectorSearch.getMemoryById(db, memoryId);

        if (memory) {
          // Soft-delete into trash (recoverable). Hard-purge happens via cleanup.
          const ok = await tursoVectorSearch.softDeleteVector(db, memoryId, metaPatch, {
            preservePinned: Boolean(metaPatch?.supersededBy || metaPatch?.supersededRollback),
          });
          return ok ? { success: true } : { success: false, error: "Memory not found" };
        }
      }

      return { success: false, error: "Memory not found" };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("deleteMemory: error", { memoryId, error: errorMessage });
      return { success: false, error: errorMessage };
    }
  }

  async getMemoryById(memoryId: string) {
    try {
      await this.initialize();
      const userShards = await tursoShardManager.getAllShards("user", "");
      const projectShards = await tursoShardManager.getAllShards("project", "");
      for (const shard of [...userShards, ...projectShards]) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const memory = await tursoVectorSearch.getMemoryById(db, memoryId);
        if (memory) {
          return {
            success: true as const,
            memory: {
              id: String(memory.id),
              content: String(memory.content),
              isPinned: Number(memory.is_pinned ?? 0) === 1,
              containerTag: String(memory.container_tag),
              type: memory.type ? String(memory.type) : undefined,
              tags: memory.tags
                ? String(memory.tags)
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean)
                : [],
            },
          };
        }
      }
      return { success: false as const, error: "Memory not found" };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return { success: false as const, error: errorMessage };
    }
  }

  async listMemories(
    containerTag: string,
    limit = 20,
    scope: MemoryScope = "project",
    filters: MemoryListFilters = {}
  ) {
    try {
      await this.initialize();

      const resolved = resolveScopeValue(scope, containerTag);
      const shards = (
        await Promise.all(
          resolved.map((ref) => tursoShardManager.getAllShards(ref.scope, ref.hash))
        )
      ).flat();

      if (shards.length === 0) {
        return {
          success: true as const,
          memories: [],
          pagination: { currentPage: 1, totalItems: 0, totalPages: 0 },
        };
      }

      const allMemories: any[] = [];

      for (const shard of shards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const memories = await tursoVectorSearch.listMemories(
          db,
          scope === "all-projects" ? "" : containerTag,
          limit,
          filters
        );
        allMemories.push(...memories);
      }

      // Match per-shard SQL (is_pinned DESC, created_at DESC) when selecting the
      // merged limit, then present the chosen rows by recency for injection order.
      allMemories.sort((a, b) => {
        const pinDiff = Number(b.is_pinned ?? 0) - Number(a.is_pinned ?? 0);
        if (pinDiff !== 0) return pinDiff;
        return Number(b.created_at) - Number(a.created_at);
      });
      const selected = allMemories.slice(0, limit);
      selected.sort((a, b) => Number(b.created_at) - Number(a.created_at));

      const memories = selected.map((r: any) => ({
        id: r.id,
        summary: r.content,
        createdAt: safeToISOString(r.created_at),
        metadata: safeJSONParse(r.metadata),
        sessionId: r.session_id ? String(r.session_id) : undefined,
        displayName: r.display_name,
        userName: r.user_name,
        userEmail: r.user_email,
        projectPath: r.project_path,
        projectName: r.project_name,
        gitRepoUrl: r.git_repo_url,
      }));

      return {
        success: true as const,
        memories,
        pagination: { currentPage: 1, totalItems: memories.length, totalPages: 1 },
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("listMemories: error", { error: errorMessage });
      return {
        success: false as const,
        error: errorMessage,
        memories: [],
        pagination: { currentPage: 1, totalItems: 0, totalPages: 0 },
      };
    }
  }

  async ensureStorageReady(): Promise<void> {
    await this.initialize();
  }

  async listShards(currentDirectory: string) {
    try {
      await this.initialize();
      const { shardInventoryService } = await import("./shard-inventory-service.js");
      return await shardInventoryService.listShards(currentDirectory);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("listShards: error", { error: errorMessage });
      return { success: false as const, error: errorMessage };
    }
  }

  async migrateProjectPath(options: {
    currentDirectory: string;
    fromPath?: string;
    fromHash?: string;
    dryRun?: boolean;
    allowLinkedSource?: boolean;
  }) {
    try {
      await this.initialize();
      const { shardPathMigrationService } = await import("./shard-path-migration-service.js");
      return await shardPathMigrationService.migrate(options);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("migrateProjectPath: error", { error: errorMessage });
      return { success: false as const, dryRun: Boolean(options.dryRun), error: errorMessage };
    }
  }

  async exportMemories(currentDirectory: string, outputPath: string) {
    try {
      await this.initialize();
      const { memoryPortabilityService } = await import("./memory-portability-service.js");
      return await memoryPortabilityService.exportMemories({ currentDirectory, outputPath });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("exportMemories: error", { error: errorMessage });
      return { success: false as const, error: errorMessage };
    }
  }

  async importMemories(currentDirectory: string, inputPath: string, dryRun?: boolean) {
    try {
      await this.initialize();
      const { memoryPortabilityService } = await import("./memory-portability-service.js");
      return await memoryPortabilityService.importMemories({
        currentDirectory,
        inputPath,
        dryRun,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("importMemories: error", { error: errorMessage });
      return { success: false as const, dryRun: Boolean(dryRun), error: errorMessage };
    }
  }

  async searchMemoriesBySessionID(sessionID: string, containerTag: string, limit: number = 10) {
    try {
      await this.initialize();

      const { scope, hash } = extractScopeFromContainerTag(containerTag);
      const shards = await tursoShardManager.getAllShards(scope, hash);

      if (shards.length === 0) {
        return { success: true as const, results: [], total: 0, timing: 0 };
      }

      const allMemories: any[] = [];

      for (const shard of shards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const memories = await tursoVectorSearch.getMemoriesBySessionID(db, sessionID, limit);
        allMemories.push(...memories);
      }

      allMemories.sort((a, b) => Number(b.created_at) - Number(a.created_at));

      const results = allMemories.slice(0, limit).map((row: any) => ({
        id: row.id,
        memory: row.content,
        similarity: 1.0,
        tags: row.tags || [],
        metadata: row.metadata || {},
        containerTag: row.container_tag,
        displayName: row.display_name,
        userName: row.user_name,
        userEmail: row.user_email,
        projectPath: row.project_path,
        projectName: row.project_name,
        gitRepoUrl: row.git_repo_url,
        createdAt: row.created_at,
      }));

      return { success: true as const, results, total: results.length, timing: 0 };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      log("searchMemoriesBySessionID: error", { error: errorMessage });
      return { success: false as const, error: errorMessage, results: [], total: 0, timing: 0 };
    }
  }
}

/**
 * One client per install, for the same reason as the Turso pool: every OpenCode
 * location evaluates this module, but the client owns process-wide state (the
 * embedding model and the storage lease) and must not be duplicated per location.
 */
const CLIENT_KEY = Symbol.for(`opencode-mem.client:${import.meta.url}`);
const globalForMemory = globalThis as typeof globalThis & {
  [CLIENT_KEY]?: LocalMemoryClient;
};
export const memoryClient = (globalForMemory[CLIENT_KEY] ??= new LocalMemoryClient());
