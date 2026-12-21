export interface ShardInfo {
  id: number;
  scope: "user" | "project";
  scopeHash: string;
  shardIndex: number;
  dbPath: string;
  vectorCount: number;
  isActive: boolean;
  createdAt: number;
}

export interface MemoryRecord {
  id: string;
  content: string;
  vector: Float32Array;
  tagsVector?: Float32Array;
  containerTag: string;
  tags?: string;
  type?: string;
  createdAt: number;
  updatedAt: number;
  metadata?: string;
  /** Indexed OpenCode session id (also mirrored in metadata.sessionID). */
  sessionId?: string;
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
}

export interface MemoryListFilters {
  excludePinned?: boolean;
  excludeSessionId?: string;
  createdAfter?: number;
}

/** Bound additional vector reads and pairwise comparisons for chat recall. */
export const RECALL_VECTOR_LIMIT = 48;

export interface MemorySearchOptions extends MemoryListFilters {
  chatRecall?: boolean;
}

export interface SearchResult {
  /** Internal chat reranking only; never included in the injected context. */
  recallVector?: Float32Array;
  id: string;
  memory: string;
  similarity: number;
  createdAt?: number;
  updatedAt?: number;
  memoryType?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  containerTag?: string;
  sessionId?: string;
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
  isPinned?: unknown;
}
