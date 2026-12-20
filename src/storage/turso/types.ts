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
  excludeSessionId?: string;
  createdAfter?: number;
}

export interface SearchResult {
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
