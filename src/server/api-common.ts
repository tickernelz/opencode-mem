import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { extractScopeFromContainerTag } from "../memory/memory-scope.js";
import { type ShardInfo } from "../storage/turso/types.js";

export async function getAllMemoryShards(): Promise<ShardInfo[]> {
  await ensureTursoReady();
  const projectShards = await tursoShardManager.getAllShards("project", "");
  const userShards = await tursoShardManager.getAllShards("user", "");
  return [...projectShards, ...userShards];
}

export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface Memory {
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

export interface TagInfo {
  tag: string;
  tags?: string[];
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export function safeToISOString(timestamp: any): string {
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

export function extractScopeFromTag(tag: string): { scope: "user" | "project"; hash: string } {
  return extractScopeFromContainerTag(tag);
}

export async function getProjectPathFromTag(tag: string): Promise<string | undefined> {
  const { scope, hash } = extractScopeFromTag(tag);
  for (const shard of await tursoShardManager.getAllShards(scope, hash)) {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    if (typeof db.get === "function") {
      const row = await db.get(
        "SELECT project_path FROM memories WHERE deleted_at IS NULL AND container_tag = ? AND project_path IS NOT NULL AND project_path != '' LIMIT 1",
        [tag]
      );
      if (row?.project_path) return String(row.project_path);
    } else {
      const row = (await tursoVectorSearch.getDistinctTags(db)).find(
        (t) => t.container_tag === tag && t.project_path
      );
      if (row) return String(row.project_path);
    }
  }
  return undefined;
}
