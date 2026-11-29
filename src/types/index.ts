export type MemoryType = string;

export interface MemoryMetadata {
  type?: MemoryType;
  source?: "manual" | "auto-capture" | "import" | "api";
  tool?: string;
  sessionID?: string;
  reasoning?: string;
  captureTimestamp?: number;
  promptId?: string;
  displayName?: string;
  userName?: string;
  userEmail?: string;
  projectPath?: string;
  projectName?: string;
  gitRepoUrl?: string;
  [key: string]: unknown;
}

export type AIProviderType =
  | "atlas-cloud"
  | "api-route"
  | "cheaper-inference"
  | "openai-chat"
  | "openai-responses"
  | "anthropic"
  | "minimax"
  | "google-gemini"
  | "orcarouter"
  | "runcrate"
  | "cloudgpu"
  | "standardcompute"
  | "uberllm"
  | "aigrow"
  | "teamorouter"
  | "onomeo"
  | "llmtr";
