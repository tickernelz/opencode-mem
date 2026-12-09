import { existsSync, readFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { stripJsoncComments } from "./shared/jsonc.js";
import { resolveSecretValue } from "./shared/secret-resolver.js";
import { isPlaceholderApiKey } from "./ai/api-key-placeholder.js";
import type { AIProviderType } from "./ai/ai-provider-type.js";
import {
  isKeyOnlyMemoryProvider,
  normalizeMemoryProviders,
  resolveMemoryProviderPresetApiKey,
  resolveMemoryProviderPresetDefaults,
  setMemoryProviderUserRegistry,
  type MemoryProviderRegistryEntry,
} from "./ai/memory-provider-presets.js";
import { getDefaultInjectionMarkers } from "./capture/injected-prompt-filter.js";
import { log } from "./shared/logger.js";

const CONFIG_DIR = join(homedir(), ".config", "opencode");
const DATA_DIR = join(homedir(), ".opencode-mem");
const CONFIG_FILES = [
  join(CONFIG_DIR, "opencode-mem.jsonc"),
  join(CONFIG_DIR, "opencode-mem.json"),
];

if (!existsSync(CONFIG_DIR)) {
  mkdirSync(CONFIG_DIR, { recursive: true });
}

if (!existsSync(DATA_DIR)) {
  mkdirSync(DATA_DIR, { recursive: true });
}

interface OpenCodeMemConfig {
  storagePath?: string;
  /**
   * Memory persistence backend. `database` (default) stores content in Turso.
   * `markdown` uses a folder of `.md` files as source of truth; Turso is only
   * a rebuildable semantic-search index.
   */
  memoryBackend?: "database" | "markdown";
  /**
   * Absolute or `~/…` path to the Markdown vault. Required when
   * `memoryBackend` is `"markdown"`. All `.md` files under this path are indexed.
   */
  markdownPath?: string;
  userEmailOverride?: string;
  userNameOverride?: string;
  memory?: {
    defaultScope?: "project" | "all-projects";
  };
  embeddingModel?: string;
  embeddingDimensions?: number;
  embeddingApiUrl?: string;
  embeddingApiKey?: string;
  /** Nomic task prefixes (`search_document:` / `search_query:`). Default true. */
  embeddingUseTaskPrefixes?: boolean;
  /**
   * Local transformers.js pooling strategy. Default `"mean"`.
   * Model presets (bge-m3 → cls, Qwen3-Embedding → last_token) apply when unset.
   */
  embeddingPooling?: "mean" | "cls" | "last_token";
  /**
   * Prefix applied to query-task embeddings. When unset, model presets or
   * `embeddingUseTaskPrefixes` (Nomic) may supply one. Explicit `""` disables.
   */
  embeddingQueryPrefix?: string;
  /**
   * Prefix applied to document-task embeddings. Same resolution rules as
   * `embeddingQueryPrefix`.
   */
  embeddingDocumentPrefix?: string;
  /**
   * Optional dtype for the local ONNX pipeline (e.g. `"q8"`, `"fp32"`).
   * When set, passed to `pipeline({ dtype })` and outranks auto-detection.
   */
  embeddingDtype?: string;
  /**
   * Release the local ONNX pipeline after this many idle milliseconds.
   * `0` (default) keeps it loaded for the process lifetime.
   */
  embeddingIdleTimeoutMs?: number;
  similarityThreshold?: number;
  maxMemories?: number;
  injectProfile?: boolean;
  containerTagPrefix?: string;
  autoCaptureEnabled?: boolean;
  autoCaptureMaxIterations?: number;
  autoCaptureIterationTimeout?: number;
  autoCaptureMaxRetries?: number;
  autoCaptureMaxContextBytes?: number;
  autoCaptureLanguage?: string;
  /**
   * Milliseconds a session must stay idle before its auto-capture summary runs
   * (the execution-terminal event is debounced by this much). Default 10000,
   * clamped to 0..3600000; non-number/non-finite values (and non-numeric
   * strings) fall back to the default, numeric strings are coerced. Raise it
   * when background summaries compete for the same model you use
   * interactively; combine with `autoCaptureIdleResetOnPrompt` so an actively
   * worked session never spends model time on a mid-work summary.
   */
  autoCaptureIdleDelayMs?: number;
  /**
   * When true, an authored prompt in a session that already has a pending
   * auto-capture drops that pending run: the user is back, so the summary is
   * not urgent, and the next execution-terminal event re-arms the idle delay.
   * Nothing is lost — the prompts stay pending and the next capture (or the
   * startup recovery sweep) covers them. Default false (a pending capture
   * fires even when the user returns first).
   */
  autoCaptureIdleResetOnPrompt?: boolean;
  /**
   * When true, auto-capture searches for similar memories before insert and
   * may update or supersede an existing entry instead of always adding.
   * Default false (opt-in).
   */
  updateOnCaptureEnabled?: boolean;
  /** Cosine/hybrid floor for update-on-capture candidates. Default 0.75. */
  updateOnCaptureSimilarityThreshold?: number;
  /** Max similar memories shown to the decision LLM. Default 5. */
  updateOnCaptureMaxCandidates?: number;
  /**
   * Which auto-capture summary channel to try first when both opencode and
   * manual (memoryModel/memoryApiUrl) providers are configured.
   * Default "opencode-first". Use "external-first" for lower latency when the
   * host session API is busy; failed primary channel falls back to the other.
   */
  autoCaptureProviderOrder?: "opencode-first" | "external-first";
  memoryProvider?: AIProviderType;
  /**
   * Extra vendor presets keyed by id. Built-in preset / protocol ids are reserved.
   * Select with `memoryProvider: "<id>"` (key-only when apiUrl/model are set here).
   */
  memoryProviders?: Record<string, MemoryProviderRegistryEntry>;
  memoryModel?: string;
  memoryApiUrl?: string;
  memoryApiKey?: string;
  memoryTemperature?: number | false;
  /**
   * Force chat-completion providers to send `tool_choice: "required"`.
   * Defaults to true when unset. Set to false for models that reject forced
   * tool choice (e.g. some thinking/reasoning modes).
   */
  forceToolChoice?: boolean;
  memoryExtraParams?: Record<string, unknown>;
  opencodeProvider?: string;
  opencodeModel?: string;
  /**
   * Optional reasoning variant for internal LLM calls that use
   * opencodeProvider/opencodeModel (e.g. "xhigh"). Applied whenever set,
   * including with opencodeModel "inherit", so background work can pin a
   * cheaper/faster/higher variant than the interactive session default.
   */
  opencodeVariant?: string;
  /**
   * Timeout in milliseconds for the plugin's internal structured-output LLM
   * calls (auto-capture summaries, profile learning). Profile cleanup keeps
   * its own longer timeout (see `userProfileCleanupTimeoutMs` for the external
   * path). Clamped to 10000..600000; non-number/non-finite values (and
   * non-numeric strings) fall back to the 90000 default. Numeric strings like
   * "180000" are coerced.
   */
  opencodeTimeoutMs?: number;
  aiSessionRetentionDays?: number;
  webServerEnabled?: boolean;
  webServerPort?: number;
  webServerHost?: string;
  webServerAuthPassword?: string;
  webServerAuthUsername?: string;
  webServerApiToken?: string;
  maxVectorsPerShard?: number;
  autoCleanupEnabled?: boolean;
  autoCleanupRetentionDays?: number;
  deduplicationEnabled?: boolean;
  deduplicationSimilarityThreshold?: number;
  userProfileAnalysisInterval?: number;
  userProfileMaxContextBytes?: number;
  userProfileStaleDays?: number;
  userProfileInjectPreferences?: number;
  userProfileInjectPatterns?: number;
  userProfileInjectWorkflows?: number;
  userProfileConfidenceDecayDays?: number;
  userProfileChangelogRetentionCount?: number;
  userProfileEmbeddingThresholdSameCat?: number;
  userProfileEmbeddingThresholdSameCatWeak?: number;
  userProfileEmbeddingThresholdCrossCat?: number;
  userProfileEmbeddingThresholdCrossCatWeak?: number;
  userProfileCentroidDriftThreshold?: number;
  userProfileEmbeddingMinDescriptionLength?: number;
  userProfileMinEvidenceForRetention?: number;
  userProfileAutoCleanupEnabled?: boolean;
  userProfileAutoCleanupInterval?: number;
  /**
   * Abort deadline (ms) for external/manual-API profile cleanup. Default 60000,
   * clamped to 10000..600000. OpenCode-session cleanup keeps its own longer
   * timeout. The Node HTTP idle timeout is derived above this value.
   */
  userProfileCleanupTimeoutMs?: number;
  userProfileValidationEnabled?: boolean;
  showAutoCaptureToasts?: boolean;
  showUserProfileToasts?: boolean;
  showErrorToasts?: boolean;
  /**
   * Hex encryption key for local DB at rest (32 or 64 hex chars), or a secret
   * ref (`env://`, `file://`). Prefer file:// / env:// — never commit keys.
   * When `databaseEncryptionEnabled` is true and this is unset, the plugin
   * auto-creates `~/.config/opencode/opencode-mem-db.key` (chmod 600).
   */
  databaseEncryptionKey?: string;
  /** Opt-in local DB encryption at rest (AES-256-GCM by default). */
  databaseEncryptionEnabled?: boolean;
  /** Cipher for @tursodatabase/database encryption (default aes256gcm). */
  databaseEncryptionCipher?:
    | "aes128gcm"
    | "aes256gcm"
    | "aegis256"
    | "aegis256x2"
    | "aegis128l"
    | "aegis128x2"
    | "aegis128x4";
  /** Automatically clear OpenCode's cached plugin install when a newer npm latest is available. */
  autoUpdate?: boolean;
  /**
   * Self-heal a store whose Turso WAL index is stale (a leftover `-tshm`/`-shm`,
   * often after a foreign writer or beside a 0-byte `-wal`): verify a copy of
   * the main `.db`, move the *index* sidecars to `<storagePath>/recovery/`, then
   * retry once. A non-empty `-wal` is left in place so the engine can rebuild
   * its index from it. Recovery is serialised across processes with
   * `<storagePath>/recovery/<dbstem>.lock`. Default true.
   */
  tursoAutoHeal?: boolean;
  /**
   * Open with Turso's experimental `multiprocess_wal` (Unix). Set false for
   * single-owner mode, so a foreign process fails loudly with "database is
   * locked" instead of writing into a divergent WAL. Default true.
   */
  tursoMultiprocessWal?: boolean;
  compaction?: {
    enabled?: boolean;
    memoryLimit?: number;
  };
  chatMessage?: {
    enabled?: boolean;
    maxMemories?: number;
    excludeCurrentSession?: boolean;
    maxAgeDays?: number;
    /**
     * How auto-injected memories are selected.
     * - relevant: vector search against the current user prompt (default)
     * - both: relevant first, then fill remaining slots with newest-N
     * Context always refreshes on each authored turn (issue #460).
     */
    recall?: "relevant" | "both";
    /**
     * Scope for auto-recall search/list. "default" follows memory.defaultScope.
     */
    recallScope?: "project" | "all-projects" | "default";
    /** Optional override of top-level similarityThreshold for relevant recall. */
    similarityThreshold?: number;
    filterInjectedPrompts?: boolean;
    injectionMarkers?: string[];
    /**
     * Capture "user" prompts from orchestrator child sessions (sessions with
     * a parentID, e.g. OpenCode task/subagent). Default false: those prompts
     * are written by the parent agent, not the human, and would train
     * auto-capture / profile learning on the orchestrator's style.
     */
    captureChildSessions?: boolean;
  };
  /**
   * Opt-in background memory consolidation ("dreaming"): merge near-duplicate
   * memories via the configured LLM and soft-delete superseded rows into trash.
   * `enabled` controls only the scheduled background pass; the web UI / API
   * manual trigger still runs when false.
   */
  dreaming?: {
    enabled?: boolean;
    intervalHours?: number;
    maxGroupsPerRun?: number;
    trashRetentionDays?: number;
    /**
     * Similarity floor for related (not only near-duplicate) dreaming groups.
     * Default 0.75. Independent of deduplicationSimilarityThreshold.
     */
    relatedThreshold?: number;
    /**
     * Allow grouping across project container tags. Also effective when
     * memory.defaultScope is "all-projects". User-scope stays separate.
     */
    crossProject?: boolean;
  };
}

const DEFAULTS: Required<
  Omit<
    OpenCodeMemConfig,
    | "embeddingApiUrl"
    | "embeddingApiKey"
    | "embeddingQueryPrefix"
    | "embeddingDocumentPrefix"
    | "embeddingDtype"
    | "memoryModel"
    | "memoryApiUrl"
    | "memoryApiKey"
    | "memoryProvider"
    | "memoryProviders"
    | "memoryTemperature"
    | "forceToolChoice"
    | "memoryExtraParams"
    | "opencodeProvider"
    | "opencodeModel"
    | "opencodeVariant"
    | "opencodeTimeoutMs"
    | "autoCaptureLanguage"
    | "userEmailOverride"
    | "userNameOverride"
    | "webServerAuthPassword"
    | "webServerAuthUsername"
    | "webServerApiToken"
    | "databaseEncryptionKey"
    | "markdownPath"
  >
> & {
  embeddingApiUrl?: string;
  embeddingApiKey?: string;
  embeddingQueryPrefix?: string;
  embeddingDocumentPrefix?: string;
  embeddingDtype?: string;
  memoryModel?: string;
  memoryApiUrl?: string;
  memoryApiKey?: string;
  memoryProvider?: AIProviderType;
  memoryTemperature?: number | false;
  forceToolChoice?: boolean;
  memoryExtraParams?: Record<string, unknown>;
  opencodeProvider?: string;
  opencodeModel?: string;
  opencodeVariant?: string;
  opencodeTimeoutMs?: number;
  autoCaptureLanguage?: string;
  userEmailOverride?: string;
  userNameOverride?: string;
  webServerAuthPassword?: string;
  webServerAuthUsername?: string;
  webServerApiToken?: string;
  databaseEncryptionKey?: string;
  markdownPath?: string;
  memory?: {
    defaultScope?: "project" | "all-projects";
  };
} = {
  storagePath: join(DATA_DIR, "data"),
  memoryBackend: "database",
  embeddingModel: "Xenova/nomic-embed-text-v1",
  embeddingDimensions: 768,
  embeddingUseTaskPrefixes: true,
  embeddingPooling: "mean",
  embeddingIdleTimeoutMs: 600000,
  similarityThreshold: 0.6,
  maxMemories: 10,
  injectProfile: true,
  containerTagPrefix: "opencode",
  autoCaptureEnabled: true,
  autoCaptureMaxIterations: 5,
  autoCaptureIterationTimeout: 30000,
  autoCaptureMaxRetries: 3,
  autoCaptureMaxContextBytes: 131072,
  autoCaptureIdleDelayMs: 10_000,
  autoCaptureIdleResetOnPrompt: false,
  autoCaptureProviderOrder: "opencode-first",
  updateOnCaptureEnabled: false,
  updateOnCaptureSimilarityThreshold: 0.75,
  updateOnCaptureMaxCandidates: 5,
  aiSessionRetentionDays: 7,
  webServerEnabled: true,
  webServerPort: 4747,
  webServerHost: "127.0.0.1",
  maxVectorsPerShard: 50000,
  autoCleanupEnabled: true,
  autoCleanupRetentionDays: 30,
  deduplicationEnabled: true,
  deduplicationSimilarityThreshold: 0.9,
  userProfileAnalysisInterval: 10,
  userProfileMaxContextBytes: 32768,
  userProfileStaleDays: 2,
  userProfileInjectPreferences: 5,
  userProfileInjectPatterns: 5,
  userProfileInjectWorkflows: 3,
  userProfileConfidenceDecayDays: 30,
  userProfileChangelogRetentionCount: 5,
  userProfileEmbeddingThresholdSameCat: 0.8,
  userProfileEmbeddingThresholdSameCatWeak: 0.5,
  userProfileEmbeddingThresholdCrossCat: 0.9,
  userProfileEmbeddingThresholdCrossCatWeak: 0.8,
  userProfileCentroidDriftThreshold: 0.65,
  userProfileEmbeddingMinDescriptionLength: 5,
  userProfileMinEvidenceForRetention: 3,
  userProfileAutoCleanupEnabled: true,
  userProfileAutoCleanupInterval: 100,
  userProfileCleanupTimeoutMs: 60_000,
  userProfileValidationEnabled: false,
  showAutoCaptureToasts: true,
  showUserProfileToasts: true,
  showErrorToasts: true,
  databaseEncryptionEnabled: false,
  databaseEncryptionCipher: "aes256gcm",
  autoUpdate: true,
  tursoAutoHeal: true,
  tursoMultiprocessWal: true,
  memory: {
    defaultScope: "project",
  },
  compaction: {
    enabled: true,
    memoryLimit: 10,
  },
  chatMessage: {
    enabled: true,
    maxMemories: 3,
    excludeCurrentSession: true,
    maxAgeDays: undefined,
    recall: "relevant",
    recallScope: "default",
    similarityThreshold: undefined,
    filterInjectedPrompts: true,
    injectionMarkers: [...getDefaultInjectionMarkers()],
    captureChildSessions: false,
  },
  dreaming: {
    enabled: false,
    intervalHours: 24,
    maxGroupsPerRun: 5,
    trashRetentionDays: 30,
    relatedThreshold: 0.75,
    crossProject: false,
  },
};

function expandPath(path: string): string {
  if (path.startsWith("~/")) {
    return join(homedir(), path.slice(2));
  }
  if (path === "~") {
    return homedir();
  }
  return path;
}

function normalizeMemoryBackend(value: unknown): "database" | "markdown" {
  if (value === "markdown") return "markdown";
  return "database";
}

const REMOVED_CONFIG_KEYS = [
  "injectOn",
  "maxProfileItems",
  "userProfileDisplayPreferences",
  "userProfileDisplayPatterns",
  "userProfileDisplayWorkflows",
] as const;

const REMOVED_MEMORY_PROVIDERS = new Set(["uberllm", "google-gemini"]);

function warnRemovedConfigKeys(raw: Record<string, unknown>, sourcePath: string): void {
  for (const key of REMOVED_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      log(`config key "${key}" was removed in 3.0 (${sourcePath}); ignoring it.`);
    }
  }
  const chatMessage = raw.chatMessage;
  if (chatMessage && typeof chatMessage === "object" && !Array.isArray(chatMessage)) {
    if (Object.prototype.hasOwnProperty.call(chatMessage, "injectOn")) {
      log(
        `chatMessage.injectOn was removed in 3.0 (${sourcePath}); context refreshes on every authored turn.`
      );
    }
  }
}

function loadConfigFromPaths(paths: string[]): OpenCodeMemConfig {
  for (const path of paths) {
    if (existsSync(path)) {
      try {
        const content = readFileSync(path, "utf-8");
        const json = stripJsoncComments(content);
        const parsed = JSON.parse(json) as Record<string, unknown>;
        warnRemovedConfigKeys(parsed, path);
        return parsed as OpenCodeMemConfig;
      } catch {
        // ignore unreadable or invalid config files
      }
    }
  }
  return {};
}

const GLOBAL_ONLY_REMOTE_PROVIDER_FIELDS: ReadonlyArray<keyof OpenCodeMemConfig> = [
  "embeddingApiUrl",
  "embeddingApiKey",
  "memoryProvider",
  "memoryProviders",
  "memoryApiUrl",
  "memoryApiKey",
];

function assertProjectRemoteProviderConfigIsSafe(projectConfig: OpenCodeMemConfig): void {
  const configuredFields = GLOBAL_ONLY_REMOTE_PROVIDER_FIELDS.filter((field) =>
    Object.prototype.hasOwnProperty.call(projectConfig, field)
  );

  if (configuredFields.length > 0) {
    throw new Error(
      `Project config cannot set remote provider fields: ${configuredFields.join(", ")}. ` +
        `Move them to the global config at ${CONFIG_FILES[0]}.`
    );
  }
}

const CONFIG_TEMPLATE = `{
  // ============================================
  // OpenCode Memory Plugin Configuration
  // ============================================
  
  // Storage location for vector database (and search index when using markdown backend)
  "storagePath": "~/.opencode-mem/data",

  // Memory persistence: "database" (default) or "markdown"
  // "memoryBackend": "markdown",
  // "markdownPath": "~/Documents/LLM-Wiki",

  "userEmailOverride": "",
  "userNameOverride": "",
  
  // ============================================
  // Embedding Model (for similarity search)
  // ============================================
  // Local = Hugging Face / ONNX via @huggingface/transformers (not Apple MLX).
  // Remote = set BOTH embeddingApiUrl and embeddingApiKey (OpenAI-compatible /embeddings).
  // Docker / remote-only size (#525): transformers + onnxruntime-node are optionalDependencies
  // (installed by default). Config alone does not shrink node_modules — after install prune
  // the local embedding packages under node_modules (transformers, onnxruntime-node/web; ~740MB).
  // Do not use install --omit=optional alone (also drops Turso platform bindings).
  
  // Default: Nomic Embed v1 (768 dimensions, 8192 context, multilingual)
  "embeddingModel": "Xenova/nomic-embed-text-v1",

  // Nomic task prefixes (search_document: / search_query:). Default true in 3.0.
  // Set false to disable. Changing this requires re-embedding stored memories.
  // "embeddingUseTaskPrefixes": false,

  // Local pooling: "mean" (default) | "cls" | "last_token".
  // Unset → model preset (bge-m3=cls, Qwen3-Embedding=last_token) or "mean".
  // "embeddingPooling": "mean",

  // Custom task prefixes (override presets / Nomic). Explicit "" disables a side.
  // Changing pooling or prefixes requires re-embedding stored memories.
  // "embeddingQueryPrefix": "query: ",
  // "embeddingDocumentPrefix": "passage: ",

  // Optional local ONNX dtype override (e.g. "q8", "fp32"). When unset, transformers.js defaults apply.
  // "embeddingDtype": "q8",

  // Release the local model after this many ms without embedding work.
  // Default 600000 (10 minutes). Set 0 to keep it loaded for the process lifetime.
  // "embeddingIdleTimeoutMs": 0,
  
  // Auto-detected dimensions (no need to set manually)
  // "embeddingDimensions": 768,
  
  // Other recommended local models:
  // "embeddingModel": "Xenova/jina-embeddings-v2-base-en",  // 768 dims, English-only, 8192 context
  // "embeddingModel": "Xenova/jina-embeddings-v2-small-en", // 512 dims, faster, 8192 context
  // "embeddingModel": "Xenova/all-MiniLM-L6-v2",            // 384 dims, very fast, 512 context
  // "embeddingModel": "Xenova/all-mpnet-base-v2",           // 768 dims, good quality, 512 context
  // "embeddingModel": "Xenova/bge-m3",                      // 1024 dims, CLS pooling (auto)
  // "embeddingModel": "intfloat/multilingual-e5-large",     // 1024 dims, query:/passage: prefixes (auto)
  
  // Optional: OpenAI-compatible API for embeddings (both URL and key required)
  // "embeddingApiUrl": "https://api.openai.com/v1",
  // "embeddingApiKey": "env://OPENAI_API_KEY",  // or "sk-..." / "file:///path/to/key"
  // "embeddingModel": "text-embedding-3-small",  // 1536 dims, auto-detected
 
  // ============================================
  // Web Server Settings
  // ============================================
  
  // Enable web UI for managing memories (accessible at http://localhost:4747)
  "webServerEnabled": true,
  
  // Port for web UI server
  "webServerPort": 4747,
  
  // Host address for web UI (use 127.0.0.1 for local only, 0.0.0.0 for network access)
  "webServerHost": "127.0.0.1",

  // Optional HTTP Basic Auth for the web UI. Accepts literal, env://, or file:// secrets.
  // "webServerAuthPassword": "",
  // "webServerAuthUsername": "",

  // Required when webServerHost is not loopback. Protects /api/v2/* with Bearer / X-Opencode-Mem-Token.
  // "webServerApiToken": "env://OPENCODE_MEM_WEB_TOKEN",
  
  // ============================================
  // Database Settings
  // ============================================
  
  // Maximum vectors per database shard (auto-creates new shard when limit reached)
  "maxVectorsPerShard": 50000,
  
  // Automatically delete old memories based on retention period
  "autoCleanupEnabled": true,
  
  // Days to keep memories before auto-cleanup (only if autoCleanupEnabled is true)
  "autoCleanupRetentionDays": 30,
  
  // Automatically detect and remove duplicate memories
  "deduplicationEnabled": true,
  
   // Similarity threshold (0-1) for detecting duplicates (higher = stricter)
   "deduplicationSimilarityThreshold": 0.90,
   
  // ============================================
  // Memory Scope Settings
  // ============================================

  // Default scope for memory list/search queries
  // "project" keeps queries within the current project, "all-projects" searches across all project shards
  "memory": {
    "defaultScope": "project"
  },

  // ============================================
  // OpenCode Provider Settings (RECOMMENDED)
  // ============================================

   // Use any provider that is already authenticated in opencode for auto-capture
   // and user profile learning. The plugin calls opencode's session.prompt API
   // (with structured output) instead of talking to provider HTTPS endpoints
   // directly, so opencode owns the auth, token refresh, and provider routing.
   //
   // No separate API key is needed in this plugin — whatever you configured in
   // opencode (OAuth like Claude Pro/Max, GitHub Copilot personal/business,
   // bring-your-own API key, custom provider, ...) just works.
   //
   // If NOT set, falls back to the manual config (memoryApiKey/memoryApiUrl/memoryModel below).
   //
   // Examples (the provider name must be one returned by 'opencode providers list'):
   //   Anthropic (OAuth/API key): "opencodeProvider": "anthropic",      "opencodeModel": "claude-haiku-4-5-20251001"
   //   OpenAI (API key):          "opencodeProvider": "openai",          "opencodeModel": "gpt-4o-mini"
   //   GitHub Copilot:            "opencodeProvider": "github-copilot",  "opencodeModel": "gpt-4o-mini"
   //   OpenRouter:                "opencodeProvider": "openrouter",      "opencodeModel": "…"
   //
   // Avoid pinning the built-in Free provider "opencode" (e.g. big-pickle) for
   // auto-capture: those models are often restricted to interactive OpenCode
   // chat and fail on the plugin's internal structured-output sessions. Prefer
   // an authenticated provider above, or "opencodeModel": "inherit".
   //
   // "opencodeProvider": "anthropic",
   // "opencodeModel": "claude-haiku-4-5-20251001",
   // Optional model reasoning variant for internal LLM calls (e.g. "xhigh");
   // also applies when opencodeModel is "inherit":
   // "opencodeVariant": "xhigh",
   // Optional timeout in milliseconds for the plugin's internal structured-output LLM calls
   // (auto-capture summaries, profile learning; default 90000, clamped to 10000..600000;
   // invalid values fall back to the default; numeric strings are coerced):
   // "opencodeTimeoutMs": 180000,

   // ============================================
   // Auto-Capture Settings
   // ============================================
  
  // IMPORTANT: Auto-capture only runs after either opencodeProvider/opencodeModel
  // above is configured, or the manual fallback below is uncommented with real values.
  // If autoCaptureEnabled is true but neither path is ready, the plugin shows a
  // startup warning toast (when showErrorToasts is true).
  // It runs in background without blocking your main session
  // Note: Ollama may not support tool calling. Use OpenAI, Anthropic, or Groq for best results.
  
  "autoCaptureEnabled": true,

  // How long a session must stay idle before its summary run starts, in
  // milliseconds. Default 10000, clamped to 0..3600000. Raise it (for example
  // 1200000 = 20 minutes) when background summaries queue up against the same
  // model you use interactively.
  // "autoCaptureIdleDelayMs": 1200000,

  // Opt-in: when you return to a session that still has a pending summary run,
  // drop that pending run instead of executing it — the next idle period
  // re-arms it, so an actively worked session does not spend model time on a
  // mid-work summary. Prompts stay pending and are covered by the next capture.
  // Default false (a pending run fires even if you return first).
  // "autoCaptureIdleResetOnPrompt": true,

  // Opt-in: before saving a new auto-capture memory, search for similar entries
  // and let the model choose add / update / supersede (old rows go to trash).
  // "updateOnCaptureEnabled": true,
  // "updateOnCaptureSimilarityThreshold": 0.75,
  // "updateOnCaptureMaxCandidates": 5,
  
  // Provider type: "api-route" | "atlas-cloud" | "cheaper-inference" | "openai-chat" | "openai-responses" | "anthropic" | "minimax" | "orcarouter" | "runcrate" | "cloudgpu" | "standardcompute" | "martllm" | "aigrow" | "teamorouter" | "onomeo" | "llmtr" | "morse" | "worldrouter" | "requesty" | "straitly"
  // Note: "openai-chat" is a generic OpenAI API-compatible mode.
  // Any service that follows the OpenAI Chat Completions API can use it via custom "memoryApiUrl".
  "memoryProvider": "openai-chat",

  // Optional user registry for extra vendors (built-in ids are reserved):
  // "memoryProviders": {
  //   "my-gateway": {
  //     "protocol": "openai-chat",
  //     "apiUrl": "https://llm.example.com/v1",
  //     "model": "vendor/fast-model",
  //     "envKeys": ["MY_GATEWAY_API_KEY"]
  //   }
  // },
  
  // Manual fallback. Uncomment all 3 lines and replace memoryApiKey before use:
  // "memoryModel": "gpt-4o-mini",
  // "memoryApiUrl": "https://api.openai.com/v1",
  // "memoryApiKey": "sk-...",

  // API Key Formats:
  // Direct value:        "sk-..."
  // From file:           "file://~/.config/litellm-key.txt"
  // From env variable:   "env://LITELLM_API_KEY"
  
  // Examples for different providers:
  // Any OpenAI-compatible endpoint can use the "openai-chat" provider pattern below.
  // Common examples: DeepSeek, Qwen (via Alibaba Cloud ModelStudio),
  // Zhipu GLM (BigModel platform), and Kimi (Moonshot AI platform).

  // OpenAI Chat Completion (default, backward compatible):
  //   "memoryProvider": "openai-chat"
  //   "memoryModel": "gpt-4o-mini"
  //   "memoryApiUrl": "https://api.openai.com/v1"
  //   "memoryApiKey": "sk-..."

  // DeepSeek (OpenAI-compatible example):
  //   "memoryProvider": "openai-chat"
  //   "memoryModel": "deepseek-chat"
  //   "memoryApiUrl": "https://api.deepseek.com/v1"
  //   "memoryApiKey": "sk-..."
  
  // OpenAI Responses API (recommended, with session support):
  //   "memoryProvider": "openai-responses"
  //   "memoryModel": "gpt-4o"
  //   "memoryApiUrl": "https://api.openai.com/v1"
  //   "memoryApiKey": "sk-..."
  
  // Anthropic (with session support):
  //   "memoryProvider": "anthropic"
  //   "memoryModel": "claude-3-5-haiku-20241022"
  //   "memoryApiUrl": "https://api.anthropic.com/v1"
  //   "memoryApiKey": "sk-ant-..."

  // MiniMax (Anthropic Messages-compatible endpoint, with session support):
  //   "memoryProvider": "minimax"
  //   "memoryModel": "MiniMax-M3.1-Flash"          // 1,000,000-token context; thinking always on
  //   // Alternative: "MiniMax-M3"                  // 1,000,000-token context; thinking off by default
  //   "memoryApiUrl": "https://api.minimax.io"        // global endpoint
  //   "memoryApiKey": "<MiniMax API key>"
  //   // China endpoint: "memoryApiUrl": "https://api.minimax.cn"
  //   // Flash effort: low | medium | high | xhigh | max (default). Do not disable thinking.
  //   "memoryExtraParams": { "output_config": { "effort": "max" } }
  //   // For MiniMax-M3, optionally use { "thinking": { "type": "adaptive" } } instead.

  // OrcaRouter (OpenAI-compatible gateway, namespaced model IDs, with session support):
  //   "memoryProvider": "orcarouter"
  //   "memoryApiKey": "<OrcaRouter API key>"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://api.orcarouter.ai/v1 and "orcarouter/auto" (a routing alias).
  //   // OrcaRouter rejects bare model names, so if you set memoryModel, use a
  //   // namespaced ID such as "openai/gpt-5.5" or "deepseek/deepseek-v4-flash".
  //   "memoryModel": "openai/gpt-5.5"

  // Atlas Cloud (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "atlas-cloud"
  //   "memoryApiKey": "env://ATLASCLOUD_API_KEY"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://api.atlascloud.ai/v1 and "deepseek-ai/deepseek-v4-pro".
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to api.atlascloud.ai.
  //   // "memoryModel": "deepseek-ai/deepseek-v4-pro"

  // Cheaper Inference (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "cheaper-inference"
  //   "memoryApiKey": "env://CHEAPER_INFERENCE_API_KEY"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://api.cheaperinference.com/v1 and "gpt-5.4-mini".
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to api.cheaperinference.com.
  //   // "memoryModel": "gpt-5.4-mini"

  // API Route (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "api-route"
  //   "memoryApiKey": "env://API_ROUTE_API_KEY"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://global.api-route.com/v1 and "gpt-6.1-sol".
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to global.api-route.com.
  //   // "memoryModel": "gpt-6.1-sol"

  // Runcrate (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "runcrate"
  //   "memoryApiKey": "env://RUNCRATE_API_KEY"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://api.runcrate.ai/v1 and "deepseek-ai/DeepSeek-V4.1-Flash".
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to api.runcrate.ai.
  //   // "memoryModel": "deepseek-ai/DeepSeek-V4.1-Flash"

  // CloudGPU (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "cloudgpu"
  //   "memoryApiKey": "env://CLOUDGPU_API_KEY"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://cloudgpu.app/v1 and "deepseek-v4.1-flash".
  //   // Create a key at https://cloudgpu.app/api/console (docs: https://cloudgpu.app/api/docs).
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to cloudgpu.app.
  //   // "memoryModel": "deepseek-v4.1-flash"

  // Standard Compute (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "standardcompute"
  //   "memoryApiKey": "env://STANDARDCOMPUTE_API_KEY"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://api.stdcmpt.com/v1 and "StandardCompute".
  //   // Create a key at https://standardcompute.com/dashboard (docs: https://docs.standardcompute.com).
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to api.stdcmpt.com.
  //   // "memoryModel": "StandardCompute"

  // MartLLM (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "martllm"
  //   "memoryApiKey": "env://MARTLLM_API_KEY"
  //   // memoryApiUrl and memoryModel are optional — they default to
  //   // https://api.martllm.com/v1 and "deepseek/deepseek-v4-flash".
  //   // Create a key at https://martllm.com/signup (docs: https://martllm.com/docs/quickstart).
  //   // If memoryApiKey is omitted, MARTLLM_API_KEY from the environment is used.
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to api.martllm.com.
  //   // "memoryModel": "deepseek/deepseek-v4-flash"

  // AIGROW (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "aigrow"
  //   "memoryApiKey": "env://AIGROW_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://aigrow.gg/v1 and "claude-haiku-5.5".
  //   // Create a key at https://aigrow.gg/dashboard/api (docs: https://aigrow.gg/ai-api/guide).
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to aigrow.gg.
  //   // "memoryModel": "claude-haiku-5.5"

  // TeamoRouter (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "teamorouter"
  //   "memoryApiKey": "env://TEAMOROUTER_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://api.teamorouter.com/v1 and "deepseek-v4-flash".
  //   // Create a key at https://teamorouter.com/dashboard?tab=api-keys (docs: https://teamorouter.com/docs).
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to api.teamorouter.com.
  //   // "memoryModel": "deepseek-v4-flash"
  // onomeo (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "onomeo"
  //   "memoryApiKey": "env://ONOMEO_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://onomeo.com/v1 and "deepseek-v4.1-flash".
  //   // Create a key at https://onomeo.com/dashboard (docs: https://onomeo.com/integrations).
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to onomeo.com.
  //   // "memoryModel": "deepseek-v4.1-flash"
  // LLMTR (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "llmtr"
  //   "memoryApiKey": "env://LLMTR_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://llmtr.com/v1 and "qwen/qwen3.8-flash".
  //   // Create a key at https://llmtr.com/dashboard/keys (model list:
  //   // GET https://llmtr.com/v1/models).
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to llmtr.com.
  //   // "memoryModel": "qwen/qwen3.8-flash"

  // Morse (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "morse"
  //   "memoryApiKey": "env://MORSE_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://inference.trymorse.ai/v1 and "deepseek/deepseek-v4.1-flash".
  //   // Create a key at https://console.trymorse.ai (model list:
  //   // GET https://inference.trymorse.ai/v1/models).
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to inference.trymorse.ai.
  //   // "memoryModel": "deepseek/deepseek-v4.1-flash"

  // WorldRouter (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "worldrouter"
  //   "memoryApiKey": "env://WORLDROUTER_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://inference-api.worldrouter.ai/v1 and "deepseek-v4-flash".
  //   // Create a key at https://router.worldclaw.ai (docs: https://router.worldclaw.ai).
  //   // Claude models on this gateway reject forced tool_choice — set
  //   // "forceToolChoice": false when using them.
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to inference-api.worldrouter.ai.
  //   // "memoryModel": "deepseek-v4-flash"

  // Requesty (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "requesty"
  //   "memoryApiKey": "env://REQUESTY_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://router.requesty.ai/v1 and "openai/gpt-4o-mini".
  //   // Create a key at https://app.requesty.ai/api-keys (docs: https://docs.requesty.ai).
  //   // Models use vendor/model ids; for the EU region set
  //   // "memoryApiUrl": "https://router.eu.requesty.ai/v1".
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to router.requesty.ai.
  //   // "memoryModel": "anthropic/claude-haiku-4-5"

  // Straitly (OpenAI-compatible Chat Completions preset, with session support):
  //   "memoryProvider": "straitly"
  //   "memoryApiKey": "env://STRAITLY_API_KEY"
  //   // memoryApiUrl and memoryModel are optional; they default to
  //   // https://api.straitly.ai/v1 and "deepseek/deepseek-v4-1-flash-1017".
  //   // Create a key at https://straitly.ai/app/keys (docs: https://straitly.ai/docs/quickstart).
  //   // Models use the ids listed at https://straitly.ai/models.
  //   // When selected, auto-capture/profile prompts, responses, and relevant
  //   // conversation context are sent to api.straitly.ai.
  //   // "memoryModel": "claude-sonnet-5-5"

  // Groq (OpenAI-compatible, use openai-chat provider):
  //   "memoryProvider": "openai-chat"
  //   "memoryModel": "llama-3.3-70b-versatile"
  //   "memoryApiUrl": "https://api.groq.com/openai/v1"
  //   "memoryApiKey": "gsk_..."
  
  // Maximum iterations for multi-turn AI analysis (for openai-responses, anthropic, and minimax)
  "autoCaptureMaxIterations": 5,
   
  // Timeout per iteration in milliseconds (30 seconds default)
  "autoCaptureIterationTimeout": 30000,

  // Maximum number of times to retry capturing a prompt if it fails (due to network, API errors, etc.)
  "autoCaptureMaxRetries": 3,

  // Maximum UTF-8 bytes for the auto-capture markdown context sent to the summary model.
  // Prevents HTTP 400 context overflows on models with ~131K token windows (e.g. Groq Llama).
  // Rough guide: tokens ≈ bytes / 4 for mixed code/prose.
  "autoCaptureMaxContextBytes": 131072,

  // When both opencodeProvider and manual memoryModel/memoryApiUrl are set, which
  // channel to try first for auto-capture summaries. Default "opencode-first".
  // Prefer "external-first" if the host session API is slow/busy (~15–50s) and
  // you want the faster external API path (~3s). Failed primary falls back.
  // Faster opencode failover also: lower "opencodeTimeoutMs" (default 90000).
  // "autoCaptureProviderOrder": "external-first",
   
  // Days to keep AI session history before cleanup
  "aiSessionRetentionDays": 7,

  // Temperature for AI API requests (set to false to omit parameter for models that don't support it)
  // Some reasoning models (like o1, o3, gpt-5) don't support temperature parameter
  // Set to false and add "memoryTemperature": false in config when using such models
  "memoryTemperature": 0.3,

  // Force tool calls on openai-chat / orcarouter / atlas-cloud / cheaper-inference / api-route / runcrate / cloudgpu / standardcompute / martllm / aigrow / teamorouter / onomeo / llmtr / morse / worldrouter / requesty / straitly (tool_choice: "required"). Default true.
  // Some thinking/reasoning models reject forced tool choice — set false to fall back to "auto":
  // "forceToolChoice": false,

  // Extra parameters to include in API request body
  // Useful for local inference servers (e.g. llama-server with --jinja) that support
  // additional parameters like disabling thinking/reasoning mode
  // Example for Qwen3 models: { "enable_thinking": false }
  // "memoryExtraParams": {},

  // Language for auto-capture summaries and user profile learning (default: "auto" for auto-detection)
  // Options: "auto", "en", "id", "zh", "ja", "es", "fr", "de", "ru", "pt", "ar", "ko"
  // "autoCaptureLanguage": "auto",

  // ============================================
  // Toast Notifications
  // ============================================

  // Show toast when memory is auto-captured
  "showAutoCaptureToasts": true,

  // Show toast when user profile is updated
  "showUserProfileToasts": true,

  // Show toast for error messages
  "showErrorToasts": true,

  // Opt-in encryption at rest for local Turso DB shards (AES-256-GCM).
  // When enabled without a key, the plugin creates
  // ~/.config/opencode/opencode-mem-db.key (chmod 600) once.
  // "databaseEncryptionEnabled": true,
  // Optional override: "databaseEncryptionKey": "env://OPENCODE_MEM_DB_KEY",
  // "databaseEncryptionCipher": "aes256gcm",

  // Clear OpenCode's cached install for a newer same-major npm release when the
  // plugin lives under an @latest / range wrapper. Does not stop OpenCode from
  // following opencode-mem@latest across majors — prefer plugins: ["opencode-mem@3"].
  // Exact pins like opencode-mem@3.0.4 are never cleared by this switch.
  "autoUpdate": true,

  // Recover a store whose Turso WAL index is stale (a leftover -tshm/-shm, often
  // beside a 0-byte -wal). The guard copies the main .db, verifies it with
  // PRAGMA integrity_check, moves the -shm/-tshm index sidecars to
  // <storagePath>/recovery/, and retries the open once. A non-empty -wal is
  // never moved, so committed but uncheckpointed transactions are preserved.
  // Recovery is serialised across processes by <storagePath>/recovery/<db>.lock.
  "tursoAutoHeal": true,

  // Turso experimental multiprocess_wal (Unix). Set false for single-owner mode:
  // a second process then fails loudly with "database is locked" instead of
  // writing into a divergent WAL. See issue #435.
  "tursoMultiprocessWal": true,

  // ============================================
  // User Profile System
  // ============================================

  // Analyze user prompts every N prompts to build/update your user profile
  // When N uncaptured prompts accumulate, AI will analyze them to identify:
  // - User preferences (code style, communication style, tool preferences)
  // - User patterns (recurring topics, problem domains, technical interests)
  // - User workflows (development habits, sequences, learning style)
  // - Skill level (overall and per-domain assessment)
  "userProfileAnalysisInterval": 10,

  // Days before inactive items (all types) are eligible for removal
  "userProfileStaleDays": 2,

  // Number of preferences injected into LLM conversation context
  // Keep this small — the strongest signals are enough; more dilute LLM attention
  "userProfileInjectPreferences": 5,
  
  // Number of patterns injected into LLM conversation context
  "userProfileInjectPatterns": 5,
  
  // Number of workflows injected into LLM conversation context
  "userProfileInjectWorkflows": 3,
  
  // Days before preference confidence starts to decay (if not reinforced)
  // Preferences that aren't seen again will gradually lose confidence and be removed
  "userProfileConfidenceDecayDays": 30,
  
  // Number of profile versions to keep in changelog (for rollback/debugging)
  // Older versions are automatically cleaned up
  "userProfileChangelogRetentionCount": 5,

  // Minimum evidence count for a preference/pattern to survive confidence decay
  // Items confirmed fewer times are more likely to be pruned when confidence decays
  "userProfileMinEvidenceForRetention": 3,

  // Periodically merge duplicate or irrelevant profile items with the configured AI provider
  "userProfileAutoCleanupEnabled": true,
  // Number of analyzed user prompts between automatic AI cleanup runs
  "userProfileAutoCleanupInterval": 100,
  // Abort deadline (ms) for external/manual-API profile cleanup (default 60000, clamped to 10000..600000).
  // OpenCode-session cleanup keeps a separate longer timeout (300000). Node HTTP idle timeout
  // is derived as max(this, opencode cleanup) + 30000 so the server never undercuts the provider call.
  // "userProfileCleanupTimeoutMs": 180000,

  // Enable LLM validation of existing preferences against recent behavior.
  // When enabled, each analysis round checks if top-5 preferences still match recent prompts.
  // Experimental — disabled by default.
  "userProfileValidationEnabled": false,

  // ============================================
  // Search Settings
  // ============================================
  
  // Minimum similarity score (0-1) for memory search results
  "similarityThreshold": 0.6,

  // Maximum number of memories to return in search results
  "maxMemories": 10,

  // ============================================
  // Advanced Settings
  // ============================================
  
  // Inject user profile into AI context (preferences, patterns, workflows)
  "injectProfile": true,

  // Chat message capture and injection behavior
  "chatMessage": {
    // How auto-injected memories are picked for the prompt context.
    // "relevant" (default) embeds the user message and runs vector search.
    // "both" prefers relevant, then fills remaining slots with newest-N.
    "recall": "relevant",
    // Scope for auto-recall. "default" follows memory.defaultScope above.
    // "recallScope": "default",
    // Optional similarity floor for relevant recall (else similarityThreshold).
    // "similarityThreshold": 0.6,

    // Skip prompt text injected by the host or by other OpenCode plugins
    // (system reminders, orchestration directives, background-task
    // notifications) so it is never stored as if the user had typed it.
    // Disable only if you deliberately want that content memorized.
    "filterInjectedPrompts": true,

    // Capture prompts from orchestrator child sessions (sessions with a parentID,
    // e.g. OpenCode task/subagent children). Their "user" messages are written
    // by the parent agent, not by you, so default false means they are not
    // stored, auto-captured, used for profile learning, or given memory
    // context. Enable only if you deliberately want those prompts memorized.
    "captureChildSessions": false

    // Extra markers identifying injected blocks. These are ADDED to the
    // built-in list, never replace it.
    // "injectionMarkers": ["<my-plugin-banner>"]
  },

  // Opt-in background consolidation: merge/update/supersede related memories
  // via the configured LLM and soft-delete superseded rows into trash.
  // "enabled" gates only the scheduler; the Dream button / POST /api/v2/dreaming/run
  // still work when false (manual-only mode).
  "dreaming": {
    "enabled": false,
    "intervalHours": 24,
    "maxGroupsPerRun": 5,
    "trashRetentionDays": 30,
    // Related (not only near-duplicate) grouping floor; independent of
    // deduplicationSimilarityThreshold (default 0.9).
    "relatedThreshold": 0.75,
    // Also effective when memory.defaultScope is "all-projects".
    "crossProject": false
  }
}
`;

function ensureConfigExists(): void {
  const configPath = join(CONFIG_DIR, "opencode-mem.jsonc");

  if (!existsSync(configPath)) {
    try {
      writeFileSync(configPath, CONFIG_TEMPLATE, "utf-8");
      console.log(`\n✓ Created config template: ${configPath}`);
      console.log("  Edit this file to customize opencode-mem settings.\n");
    } catch {
      // ignore if the template cannot be written
    }
  }
}

ensureConfigExists();

export type EmbeddingPooling = "mean" | "cls" | "last_token";

export type EmbeddingModelPreset = {
  pooling: EmbeddingPooling;
  /**
   * When present (including `""`), used as the default query/document prefix
   * when the corresponding config key is unset. Omitting both uses Nomic
   * prefixes when `embeddingUseTaskPrefixes` is true (nomic models).
   */
  queryPrefix?: string;
  documentPrefix?: string;
};

const QWEN3_EMBEDDING_QUERY_PREFIX =
  "Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ";

/**
 * Known local embedding model presets (substring match on `embeddingModel`).
 * Explicit config keys always win over these defaults.
 */
export function getEmbeddingModelPreset(model: string): EmbeddingModelPreset | undefined {
  const id = model.toLowerCase();
  if (id.includes("bge-m3")) {
    return { pooling: "cls", queryPrefix: "", documentPrefix: "" };
  }
  if (id.includes("multilingual-e5") || id.includes("e5-")) {
    return { pooling: "mean", queryPrefix: "query: ", documentPrefix: "passage: " };
  }
  if (id.includes("qwen3-embedding")) {
    return {
      pooling: "last_token",
      queryPrefix: QWEN3_EMBEDDING_QUERY_PREFIX,
      documentPrefix: "",
    };
  }
  if (id.includes("jina-embeddings")) {
    return { pooling: "mean", queryPrefix: "", documentPrefix: "" };
  }
  if (id.includes("nomic-embed")) {
    return { pooling: "mean" };
  }
  return undefined;
}

export function normalizeEmbeddingPooling(value: unknown): EmbeddingPooling {
  if (value === "mean" || value === "cls" || value === "last_token") return value;
  throw new Error(
    `Invalid embeddingPooling config: ${String(value)} (expected "mean" | "cls" | "last_token")`
  );
}

/** Dtypes accepted by transformers.js `pipeline({ dtype })`. */
export const LOCAL_ONNX_DTYPES = [
  "auto",
  "fp32",
  "fp16",
  "q8",
  "int8",
  "uint8",
  "q4",
  "bnb4",
  "q4f16",
  "q2",
  "q2f16",
  "q1",
  "q1f16",
] as const;

export type LocalOnnxDtype = (typeof LOCAL_ONNX_DTYPES)[number];

export function normalizeEmbeddingDtype(value: unknown): LocalOnnxDtype | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new Error(`Invalid embeddingDtype config: ${String(value)}`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if ((LOCAL_ONNX_DTYPES as readonly string[]).includes(trimmed)) {
    return trimmed as LocalOnnxDtype;
  }
  throw new Error(
    `Invalid embeddingDtype config: ${trimmed} (expected one of ${LOCAL_ONNX_DTYPES.join(", ")})`
  );
}

export function normalizeEmbeddingIdleTimeoutMs(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid embeddingIdleTimeoutMs config: ${String(value)}`);
  }
  return value;
}

/** Known embedding model ids keyed for dimension lookup (HF id or API name). */
const EMBEDDING_MODEL_DIMENSIONS: Readonly<Record<string, number>> = {
  // Local Xenova models
  "Xenova/nomic-embed-text-v1": 768,
  "Xenova/nomic-embed-text-v1-unsupervised": 768,
  "Xenova/nomic-embed-text-v1-ablated": 768,
  "Xenova/jina-embeddings-v2-base-en": 768,
  "Xenova/jina-embeddings-v2-base-zh": 768,
  "Xenova/jina-embeddings-v2-base-de": 768,
  "Xenova/jina-embeddings-v2-small-en": 512,
  "Xenova/all-MiniLM-L6-v2": 384,
  "Xenova/all-MiniLM-L12-v2": 384,
  "Xenova/all-mpnet-base-v2": 768,
  "Xenova/bge-base-en-v1.5": 768,
  "Xenova/bge-small-en-v1.5": 384,
  "Xenova/bge-m3": 1024,
  "Xenova/gte-small": 384,
  "Xenova/GIST-small-Embedding-v0": 384,
  "Xenova/text-embedding-ada-002": 1536,

  // Other local / ONNX community models
  "intfloat/multilingual-e5-large": 1024,
  "intfloat/multilingual-e5-base": 768,
  "intfloat/e5-large-v2": 1024,
  "onnx-community/Qwen3-Embedding-0.6B-ONNX": 1024,

  // OpenAI API models
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,

  // Cohere API models
  "embed-english-v3.0": 1024,
  "embed-multilingual-v3.0": 1024,
  "embed-english-light-v3.0": 384,
  "embed-multilingual-light-v3.0": 384,

  // Google API models
  "text-embedding-004": 768,
  "text-multilingual-embedding-002": 768,

  // Voyage AI models
  "voyage-3": 1024,
  "voyage-3-lite": 512,
  "voyage-code-3": 1024,
};

function getEmbeddingDimensions(model: string): number {
  return EMBEDDING_MODEL_DIMENSIONS[model] || 768;
}

export function normalizeAutoCaptureMaxContextBytes(value: number): number {
  if (!Number.isInteger(value) || value < 16384 || value > 16 * 1024 * 1024) {
    throw new Error(`Invalid autoCaptureMaxContextBytes config: ${value}`);
  }
  return value;
}

export type AutoCaptureProviderOrder = "opencode-first" | "external-first";

/** Invalid / unset values fall back to the historical default (opencode-first). */
export function normalizeAutoCaptureProviderOrder(value: unknown): AutoCaptureProviderOrder {
  return value === "external-first" ? "external-first" : "opencode-first";
}

export function normalizeAutoCleanupRetentionDays(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid autoCleanupRetentionDays config: ${value}`);
  }
  return value;
}

/**
 * Blank/whitespace-only opencodeVariant values are treated as unset so the
 * prompt bodies never carry an empty `variant` key.
 */
function normalizeOpencodeVariant(value: string | undefined): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : undefined;
}

export const OPENCODE_TIMEOUT_MS_MIN = 10_000;
export const OPENCODE_TIMEOUT_MS_MAX = 600_000;
export const OPENCODE_TIMEOUT_MS_DEFAULT = 90_000;

/**
 * Structured-output prompt timeout: non-number/non-finite values fall back to
 * the default (numeric strings are coerced first), otherwise the value is
 * clamped to [OPENCODE_TIMEOUT_MS_MIN, OPENCODE_TIMEOUT_MS_MAX].
 */
export function normalizeOpencodeTimeoutMs(value: unknown): number {
  return normalizeClampedTimeoutMs(value, {
    min: OPENCODE_TIMEOUT_MS_MIN,
    max: OPENCODE_TIMEOUT_MS_MAX,
    fallback: OPENCODE_TIMEOUT_MS_DEFAULT,
  });
}

export const USER_PROFILE_CLEANUP_TIMEOUT_MS_MIN = 10_000;
export const USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX = 600_000;
export const USER_PROFILE_CLEANUP_TIMEOUT_MS_DEFAULT = 60_000;

/**
 * External profile-cleanup abort deadline: non-number/non-finite values fall
 * back to the default (numeric strings are coerced first), otherwise clamped
 * to [USER_PROFILE_CLEANUP_TIMEOUT_MS_MIN, USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX].
 */
export function normalizeUserProfileCleanupTimeoutMs(value: unknown): number {
  return normalizeClampedTimeoutMs(value, {
    min: USER_PROFILE_CLEANUP_TIMEOUT_MS_MIN,
    max: USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX,
    fallback: USER_PROFILE_CLEANUP_TIMEOUT_MS_DEFAULT,
  });
}

export const AUTO_CAPTURE_IDLE_DELAY_MS_MIN = 0;
export const AUTO_CAPTURE_IDLE_DELAY_MS_MAX = 3_600_000;
export const AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT = 10_000;

/**
 * Idle debounce before a session's auto-capture summary runs: non-number/
 * non-finite values fall back to the historical 10000 default (numeric strings
 * are coerced first), otherwise the value is clamped to
 * [AUTO_CAPTURE_IDLE_DELAY_MS_MIN, AUTO_CAPTURE_IDLE_DELAY_MS_MAX]. `0`
 * schedules the capture immediately after the execution-terminal event.
 */
export function normalizeAutoCaptureIdleDelayMs(value: unknown): number {
  return normalizeClampedTimeoutMs(value, {
    min: AUTO_CAPTURE_IDLE_DELAY_MS_MIN,
    max: AUTO_CAPTURE_IDLE_DELAY_MS_MAX,
    fallback: AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT,
  });
}

function normalizeClampedTimeoutMs(
  value: unknown,
  opts: { min: number; max: number; fallback: number }
): number {
  let numeric = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return opts.fallback;
    numeric = Number(trimmed);
  }
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) {
    return opts.fallback;
  }
  return Math.min(opts.max, Math.max(opts.min, numeric));
}

/**
 * Margin added to the configured structured-output timeout for the outer
 * safety-net races around generateStructuredOutput calls: the inner, more
 * informative provider timeout always fires first.
 */
export const OPENCODE_TIMEOUT_OUTER_MARGIN_MS = 30_000;

/**
 * Outer safety-net timeout wrapping one structured-output call, derived from
 * the configured timeout plus a fixed margin.
 */
export function outerStructuredOutputTimeoutMs(configured: number | undefined): number {
  return (configured ?? OPENCODE_TIMEOUT_MS_DEFAULT) + OPENCODE_TIMEOUT_OUTER_MARGIN_MS;
}

export function normalizeChatMessageRecall(value: unknown): "relevant" | "both" {
  if (value === "both" || value === "relevant") return value;
  if (value === "recent") {
    log(
      'chatMessage.recall "recent" was removed in 3.0; using "relevant". ' +
        'Update your config to "relevant" or "both".'
    );
  } else if (value !== undefined) {
    log(`unknown chatMessage.recall value ${JSON.stringify(value)}; using "relevant".`);
  }
  return "relevant";
}

export function normalizeChatMessageRecallScope(
  value: unknown
): "project" | "all-projects" | "default" {
  if (value === "project" || value === "all-projects" || value === "default") return value;
  return "default";
}

export function normalizeDreamingIntervalHours(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 24;
  }
  return Math.max(1, Math.trunc(value));
}

export function normalizeDreamingMaxGroupsPerRun(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 5;
  }
  return Math.max(1, Math.trunc(value));
}

export function normalizeDreamingTrashRetentionDays(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return 30;
  }
  return value;
}

export function normalizeSimilarityUnitInterval(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function normalizeOptionalSimilarityThreshold(
  value: unknown,
  fallback: number | undefined
): number | undefined {
  let numeric = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return fallback;
    numeric = Number(trimmed);
  }
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) {
    return fallback;
  }
  if (numeric < 0) return 0;
  if (numeric > 1) return 1;
  return numeric;
}

export function normalizeUpdateOnCaptureMaxCandidates(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 5;
  }
  return Math.max(1, Math.min(20, Math.trunc(value)));
}

export function normalizeDreamingRelatedThreshold(value: unknown): number {
  return normalizeSimilarityUnitInterval(value, 0.75);
}

/**
 * User-supplied markers extend the built-in set rather than replacing it, so
 * adding one marker cannot silently disable protection against all the others.
 */
export function normalizeInjectionMarkers(value: string[] | undefined): string[] {
  const defaults = getDefaultInjectionMarkers();
  if (value === undefined) return [...defaults];
  if (!Array.isArray(value)) {
    throw new Error(`Invalid chatMessage.injectionMarkers config: expected an array`);
  }

  const merged = [...defaults];
  for (const marker of value) {
    if (typeof marker !== "string") {
      throw new Error(
        `Invalid chatMessage.injectionMarkers entry: expected a string, got ${typeof marker}`
      );
    }
    const trimmed = marker.trim();
    if (!trimmed) continue;
    if (!merged.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
      merged.push(trimmed);
    }
  }
  return merged;
}

function buildConfig(fileConfig: OpenCodeMemConfig) {
  const memoryProviders = normalizeMemoryProviders(fileConfig.memoryProviders);
  setMemoryProviderUserRegistry(memoryProviders);
  const memoryProvider = (fileConfig.memoryProvider ?? "openai-chat") as AIProviderType;
  if (REMOVED_MEMORY_PROVIDERS.has(String(memoryProvider))) {
    const hint =
      memoryProvider === "uberllm"
        ? ' Use memoryProvider: "martllm" (or a memoryProviders registry entry).'
        : " Use a protocol provider, a built-in preset, or memoryProviders.";
    throw new Error(`memoryProvider "${String(memoryProvider)}" was removed in 3.0.${hint}`);
  }
  const memoryApiKey =
    resolveSecretValue(fileConfig.memoryApiKey) ??
    resolveMemoryProviderPresetApiKey(memoryProvider);
  // Preset / registry providers advertise optional memoryModel / memoryApiUrl
  // in docs and factory code, but auto-capture / dreaming / profile learning
  // gate on the resolved CONFIG fields. Fill defaults here so key-only configs work.
  const presetDefaults = resolveMemoryProviderPresetDefaults(memoryProvider);
  const memoryModel =
    (typeof fileConfig.memoryModel === "string" ? fileConfig.memoryModel.trim() : "") ||
    presetDefaults?.model;
  const memoryApiUrl =
    (typeof fileConfig.memoryApiUrl === "string" ? fileConfig.memoryApiUrl.trim() : "") ||
    presetDefaults?.apiUrl;
  const embeddingModel = fileConfig.embeddingModel ?? DEFAULTS.embeddingModel;
  const embeddingPreset = getEmbeddingModelPreset(embeddingModel);
  const embeddingDimensions =
    fileConfig.embeddingDimensions ?? getEmbeddingDimensions(embeddingModel);
  const embeddingPooling = normalizeEmbeddingPooling(
    fileConfig.embeddingPooling ?? embeddingPreset?.pooling ?? DEFAULTS.embeddingPooling
  );
  const embeddingQueryPrefix =
    fileConfig.embeddingQueryPrefix !== undefined
      ? fileConfig.embeddingQueryPrefix
      : embeddingPreset?.queryPrefix;
  const embeddingDocumentPrefix =
    fileConfig.embeddingDocumentPrefix !== undefined
      ? fileConfig.embeddingDocumentPrefix
      : embeddingPreset?.documentPrefix;
  const embeddingDtype = normalizeEmbeddingDtype(fileConfig.embeddingDtype);
  const embeddingIdleTimeoutMs = normalizeEmbeddingIdleTimeoutMs(
    fileConfig.embeddingIdleTimeoutMs ?? DEFAULTS.embeddingIdleTimeoutMs
  );
  const autoCaptureMaxContextBytes = normalizeAutoCaptureMaxContextBytes(
    fileConfig.autoCaptureMaxContextBytes ?? DEFAULTS.autoCaptureMaxContextBytes
  );
  const userProfileAutoCleanupInterval =
    fileConfig.userProfileAutoCleanupInterval ?? DEFAULTS.userProfileAutoCleanupInterval;

  if (
    !Number.isInteger(embeddingDimensions) ||
    embeddingDimensions <= 0 ||
    embeddingDimensions > 65536
  ) {
    throw new Error(`Invalid embeddingDimensions config: ${embeddingDimensions}`);
  }
  if (!Number.isInteger(userProfileAutoCleanupInterval) || userProfileAutoCleanupInterval <= 0) {
    throw new Error(
      `Invalid userProfileAutoCleanupInterval config: ${userProfileAutoCleanupInterval}`
    );
  }

  const memoryBackend = normalizeMemoryBackend(fileConfig.memoryBackend);
  const markdownPathRaw =
    typeof fileConfig.markdownPath === "string" ? fileConfig.markdownPath.trim() : "";
  const markdownPath = markdownPathRaw ? expandPath(markdownPathRaw) : undefined;
  if (memoryBackend === "markdown" && !markdownPath) {
    throw new Error('memoryBackend "markdown" requires markdownPath to be set');
  }

  return {
    storagePath: expandPath(fileConfig.storagePath ?? DEFAULTS.storagePath),
    memoryBackend,
    markdownPath,
    userEmailOverride: fileConfig.userEmailOverride,
    userNameOverride: fileConfig.userNameOverride,
    embeddingModel,
    embeddingDimensions,
    embeddingUseTaskPrefixes:
      fileConfig.embeddingUseTaskPrefixes ?? DEFAULTS.embeddingUseTaskPrefixes,
    embeddingPooling,
    embeddingQueryPrefix,
    embeddingDocumentPrefix,
    embeddingDtype,
    embeddingIdleTimeoutMs,
    embeddingApiUrl: fileConfig.embeddingApiUrl,
    embeddingApiKey: fileConfig.embeddingApiUrl
      ? resolveSecretValue(fileConfig.embeddingApiKey)
      : undefined,
    similarityThreshold:
      normalizeOptionalSimilarityThreshold(
        fileConfig.similarityThreshold,
        DEFAULTS.similarityThreshold
      ) ?? DEFAULTS.similarityThreshold,
    maxMemories: fileConfig.maxMemories ?? DEFAULTS.maxMemories,
    injectProfile: fileConfig.injectProfile ?? DEFAULTS.injectProfile,
    containerTagPrefix: fileConfig.containerTagPrefix ?? DEFAULTS.containerTagPrefix,
    autoCaptureEnabled: fileConfig.autoCaptureEnabled ?? DEFAULTS.autoCaptureEnabled,
    autoCaptureMaxIterations:
      fileConfig.autoCaptureMaxIterations ?? DEFAULTS.autoCaptureMaxIterations,
    autoCaptureIterationTimeout:
      fileConfig.autoCaptureIterationTimeout ?? DEFAULTS.autoCaptureIterationTimeout,
    autoCaptureMaxRetries: fileConfig.autoCaptureMaxRetries ?? DEFAULTS.autoCaptureMaxRetries,
    autoCaptureMaxContextBytes,
    autoCaptureLanguage: fileConfig.autoCaptureLanguage,
    autoCaptureIdleDelayMs: normalizeAutoCaptureIdleDelayMs(fileConfig.autoCaptureIdleDelayMs),
    autoCaptureIdleResetOnPrompt:
      fileConfig.autoCaptureIdleResetOnPrompt ?? DEFAULTS.autoCaptureIdleResetOnPrompt,
    autoCaptureProviderOrder: normalizeAutoCaptureProviderOrder(
      fileConfig.autoCaptureProviderOrder
    ),
    updateOnCaptureEnabled: fileConfig.updateOnCaptureEnabled ?? DEFAULTS.updateOnCaptureEnabled,
    updateOnCaptureSimilarityThreshold: normalizeSimilarityUnitInterval(
      fileConfig.updateOnCaptureSimilarityThreshold,
      DEFAULTS.updateOnCaptureSimilarityThreshold
    ),
    updateOnCaptureMaxCandidates: normalizeUpdateOnCaptureMaxCandidates(
      fileConfig.updateOnCaptureMaxCandidates
    ),
    memoryProvider,
    memoryProviders,
    memoryModel,
    memoryApiUrl,
    memoryApiKey,
    memoryTemperature: fileConfig.memoryTemperature,
    forceToolChoice: fileConfig.forceToolChoice,
    memoryExtraParams: fileConfig.memoryExtraParams,
    opencodeProvider: fileConfig.opencodeProvider,
    opencodeModel: fileConfig.opencodeModel,
    opencodeVariant: normalizeOpencodeVariant(fileConfig.opencodeVariant),
    opencodeTimeoutMs: normalizeOpencodeTimeoutMs(fileConfig.opencodeTimeoutMs),
    autoCaptureProviderStatus: getAutoCaptureProviderStatus({
      opencodeProvider: fileConfig.opencodeProvider,
      opencodeModel: fileConfig.opencodeModel,
      memoryProvider,
      memoryModel,
      memoryApiUrl,
      memoryApiKey,
    }),
    aiSessionRetentionDays: fileConfig.aiSessionRetentionDays ?? DEFAULTS.aiSessionRetentionDays,
    webServerEnabled: fileConfig.webServerEnabled ?? DEFAULTS.webServerEnabled,
    webServerPort: fileConfig.webServerPort ?? DEFAULTS.webServerPort,
    webServerHost: fileConfig.webServerHost ?? DEFAULTS.webServerHost,
    webServerAuthPassword: resolveSecretValue(fileConfig.webServerAuthPassword),
    webServerAuthUsername: fileConfig.webServerAuthUsername,
    webServerApiToken: fileConfig.webServerApiToken
      ? resolveSecretValue(fileConfig.webServerApiToken)
      : undefined,
    maxVectorsPerShard: fileConfig.maxVectorsPerShard ?? DEFAULTS.maxVectorsPerShard,
    autoCleanupEnabled: fileConfig.autoCleanupEnabled ?? DEFAULTS.autoCleanupEnabled,
    autoCleanupRetentionDays: normalizeAutoCleanupRetentionDays(
      fileConfig.autoCleanupRetentionDays ?? DEFAULTS.autoCleanupRetentionDays
    ),
    deduplicationEnabled: fileConfig.deduplicationEnabled ?? DEFAULTS.deduplicationEnabled,
    deduplicationSimilarityThreshold:
      fileConfig.deduplicationSimilarityThreshold ?? DEFAULTS.deduplicationSimilarityThreshold,
    userProfileAnalysisInterval:
      fileConfig.userProfileAnalysisInterval ?? DEFAULTS.userProfileAnalysisInterval,
    userProfileMaxContextBytes:
      fileConfig.userProfileMaxContextBytes ?? DEFAULTS.userProfileMaxContextBytes,
    userProfileInjectPreferences:
      fileConfig.userProfileInjectPreferences ?? DEFAULTS.userProfileInjectPreferences,
    userProfileInjectPatterns:
      fileConfig.userProfileInjectPatterns ?? DEFAULTS.userProfileInjectPatterns,
    userProfileInjectWorkflows:
      fileConfig.userProfileInjectWorkflows ?? DEFAULTS.userProfileInjectWorkflows,
    userProfileConfidenceDecayDays:
      fileConfig.userProfileConfidenceDecayDays ?? DEFAULTS.userProfileConfidenceDecayDays,
    userProfileChangelogRetentionCount:
      fileConfig.userProfileChangelogRetentionCount ?? DEFAULTS.userProfileChangelogRetentionCount,
    userProfileEmbeddingThresholdSameCat:
      fileConfig.userProfileEmbeddingThresholdSameCat ??
      DEFAULTS.userProfileEmbeddingThresholdSameCat,
    userProfileEmbeddingThresholdSameCatWeak:
      fileConfig.userProfileEmbeddingThresholdSameCatWeak ??
      DEFAULTS.userProfileEmbeddingThresholdSameCatWeak,
    userProfileEmbeddingThresholdCrossCat:
      fileConfig.userProfileEmbeddingThresholdCrossCat ??
      DEFAULTS.userProfileEmbeddingThresholdCrossCat,
    userProfileEmbeddingThresholdCrossCatWeak:
      fileConfig.userProfileEmbeddingThresholdCrossCatWeak ??
      DEFAULTS.userProfileEmbeddingThresholdCrossCatWeak,
    userProfileCentroidDriftThreshold:
      fileConfig.userProfileCentroidDriftThreshold ?? DEFAULTS.userProfileCentroidDriftThreshold,
    userProfileEmbeddingMinDescriptionLength:
      fileConfig.userProfileEmbeddingMinDescriptionLength ??
      DEFAULTS.userProfileEmbeddingMinDescriptionLength,
    userProfileMinEvidenceForRetention:
      fileConfig.userProfileMinEvidenceForRetention ?? DEFAULTS.userProfileMinEvidenceForRetention,
    userProfileAutoCleanupEnabled:
      fileConfig.userProfileAutoCleanupEnabled ?? DEFAULTS.userProfileAutoCleanupEnabled,
    userProfileAutoCleanupInterval,
    userProfileCleanupTimeoutMs: normalizeUserProfileCleanupTimeoutMs(
      fileConfig.userProfileCleanupTimeoutMs
    ),
    userProfileValidationEnabled:
      fileConfig.userProfileValidationEnabled ?? DEFAULTS.userProfileValidationEnabled,
    userProfileStaleDays: fileConfig.userProfileStaleDays ?? DEFAULTS.userProfileStaleDays,
    showAutoCaptureToasts: fileConfig.showAutoCaptureToasts ?? DEFAULTS.showAutoCaptureToasts,
    showUserProfileToasts: fileConfig.showUserProfileToasts ?? DEFAULTS.showUserProfileToasts,
    showErrorToasts: fileConfig.showErrorToasts ?? DEFAULTS.showErrorToasts,
    databaseEncryptionEnabled:
      fileConfig.databaseEncryptionEnabled ?? DEFAULTS.databaseEncryptionEnabled,
    // Keep raw ref (env:// / file:// / hex); resolved lazily with optional auto-create.
    databaseEncryptionKey: fileConfig.databaseEncryptionKey,
    databaseEncryptionCipher:
      fileConfig.databaseEncryptionCipher ?? DEFAULTS.databaseEncryptionCipher,
    autoUpdate: fileConfig.autoUpdate ?? DEFAULTS.autoUpdate,
    tursoAutoHeal: fileConfig.tursoAutoHeal ?? DEFAULTS.tursoAutoHeal,
    tursoMultiprocessWal: fileConfig.tursoMultiprocessWal ?? DEFAULTS.tursoMultiprocessWal,
    memory: {
      defaultScope: fileConfig.memory?.defaultScope ?? DEFAULTS.memory.defaultScope,
    },
    compaction: {
      enabled: fileConfig.compaction?.enabled ?? DEFAULTS.compaction.enabled,
      memoryLimit: fileConfig.compaction?.memoryLimit ?? DEFAULTS.compaction.memoryLimit,
    },
    chatMessage: {
      enabled: fileConfig.chatMessage?.enabled ?? DEFAULTS.chatMessage.enabled,
      maxMemories: fileConfig.chatMessage?.maxMemories ?? DEFAULTS.chatMessage.maxMemories,
      excludeCurrentSession:
        fileConfig.chatMessage?.excludeCurrentSession ?? DEFAULTS.chatMessage.excludeCurrentSession,
      maxAgeDays: fileConfig.chatMessage?.maxAgeDays,
      recall: normalizeChatMessageRecall(fileConfig.chatMessage?.recall),
      recallScope: normalizeChatMessageRecallScope(fileConfig.chatMessage?.recallScope),
      similarityThreshold: normalizeOptionalSimilarityThreshold(
        fileConfig.chatMessage?.similarityThreshold,
        DEFAULTS.chatMessage.similarityThreshold
      ),
      filterInjectedPrompts:
        fileConfig.chatMessage?.filterInjectedPrompts ?? DEFAULTS.chatMessage.filterInjectedPrompts,
      injectionMarkers: normalizeInjectionMarkers(fileConfig.chatMessage?.injectionMarkers),
      captureChildSessions:
        fileConfig.chatMessage?.captureChildSessions ?? DEFAULTS.chatMessage.captureChildSessions,
    },
    dreaming: {
      enabled: fileConfig.dreaming?.enabled ?? DEFAULTS.dreaming.enabled,
      intervalHours: normalizeDreamingIntervalHours(fileConfig.dreaming?.intervalHours),
      maxGroupsPerRun: normalizeDreamingMaxGroupsPerRun(fileConfig.dreaming?.maxGroupsPerRun),
      trashRetentionDays: normalizeDreamingTrashRetentionDays(
        fileConfig.dreaming?.trashRetentionDays
      ),
      relatedThreshold: normalizeDreamingRelatedThreshold(fileConfig.dreaming?.relatedThreshold),
      crossProject: fileConfig.dreaming?.crossProject ?? DEFAULTS.dreaming.crossProject,
    },
  };
}

const _globalFileConfig = loadConfigFromPaths(CONFIG_FILES);
export let CONFIG = buildConfig(_globalFileConfig);

type RuntimeConfig = ReturnType<typeof buildConfig>;

interface AutoCaptureProviderRuntimeConfig {
  opencodeProvider?: string;
  opencodeModel?: string;
  memoryProvider?: string;
  memoryModel?: string;
  memoryApiUrl?: string;
  memoryApiKey?: string;
}

export type AutoCaptureProviderStatus =
  { ready: true; mode: "opencode" | "manual"; issues: [] } | { ready: false; issues: string[] };

function hasValue(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export { isPlaceholderApiKey };

export function getAutoCaptureProviderStatus(
  config: AutoCaptureProviderRuntimeConfig
): AutoCaptureProviderStatus {
  const hasOpencodeProvider = hasValue(config.opencodeProvider);
  const hasOpencodeModel = hasValue(config.opencodeModel);
  if (hasOpencodeProvider && hasOpencodeModel) {
    return { ready: true, mode: "opencode", issues: [] };
  }

  const issues: string[] = [];
  if (!hasOpencodeProvider) issues.push("opencodeProvider is not configured");
  if (!hasOpencodeModel) issues.push("opencodeModel is not configured");

  const hasMemoryModel = hasValue(config.memoryModel);
  const hasMemoryApiUrl = hasValue(config.memoryApiUrl);
  const hasMemoryApiKey = hasValue(config.memoryApiKey);
  const hasPlaceholderMemoryApiKey = isPlaceholderApiKey(config.memoryApiKey);

  // Preset providers fill endpoint/model themselves (and buildConfig resolves
  // those defaults into CONFIG), so only an API key is required for the manual
  // fallback path.
  if (isKeyOnlyMemoryProvider(config.memoryProvider)) {
    if (!hasMemoryApiKey) issues.push("memoryApiKey is not configured");
    if (hasPlaceholderMemoryApiKey) issues.push("memoryApiKey contains a placeholder value");
    if (hasMemoryApiKey && !hasPlaceholderMemoryApiKey) {
      return { ready: true, mode: "manual", issues: [] };
    }
    return { ready: false, issues };
  }

  if (!hasMemoryModel) issues.push("memoryModel is not configured");
  if (!hasMemoryApiUrl) issues.push("memoryApiUrl is not configured");
  if (!hasMemoryApiKey) issues.push("memoryApiKey is not configured");
  if (hasPlaceholderMemoryApiKey) issues.push("memoryApiKey contains a placeholder value");

  if (hasMemoryModel && hasMemoryApiUrl && hasMemoryApiKey && !hasPlaceholderMemoryApiKey) {
    return { ready: true, mode: "manual", issues: [] };
  }

  return { ready: false, issues };
}

export function hasAutoCaptureProviderConfig(config: RuntimeConfig = CONFIG): boolean {
  return getAutoCaptureProviderStatus(config).ready;
}

function projectConfigPaths(directory: string): string[] {
  return [
    join(directory, ".opencode", "opencode-mem.jsonc"),
    join(directory, ".opencode", "opencode-mem.json"),
  ];
}

let lastConfigDirectory: string | undefined;
let lastConfigFingerprint: string | undefined;

function computeConfigFingerprint(paths: string[]): string {
  const parts: string[] = [];
  for (const configPath of paths) {
    try {
      if (!existsSync(configPath)) {
        parts.push(`${configPath}:missing`);
        continue;
      }
      const stat = statSync(configPath);
      parts.push(`${configPath}:${stat.mtimeMs}:${stat.size}`);
    } catch {
      parts.push(`${configPath}:stat-error`);
    }
  }
  return parts.join("|");
}

export function initConfig(directory: string, options?: { onlyIfChanged?: boolean }): void {
  const projectPaths = projectConfigPaths(directory);
  const allPaths = [...CONFIG_FILES, ...projectPaths];
  const fingerprint = computeConfigFingerprint(allPaths);
  if (
    options?.onlyIfChanged &&
    lastConfigDirectory === directory &&
    lastConfigFingerprint === fingerprint
  ) {
    return;
  }
  const globalConfig = loadConfigFromPaths(CONFIG_FILES);
  const projectConfig = loadConfigFromPaths(projectPaths);
  assertProjectRemoteProviderConfigIsSafe(projectConfig);
  const projectOverrides = { ...projectConfig };
  delete projectOverrides.autoCleanupEnabled;
  delete projectOverrides.autoCleanupRetentionDays;
  const merged: OpenCodeMemConfig = {
    ...globalConfig,
    ...projectOverrides,
    ...(globalConfig.memory || projectOverrides.memory
      ? { memory: { ...globalConfig.memory, ...projectOverrides.memory } }
      : {}),
    ...(globalConfig.compaction || projectOverrides.compaction
      ? { compaction: { ...globalConfig.compaction, ...projectOverrides.compaction } }
      : {}),
    ...(globalConfig.chatMessage || projectOverrides.chatMessage
      ? { chatMessage: { ...globalConfig.chatMessage, ...projectOverrides.chatMessage } }
      : {}),
    ...(globalConfig.dreaming || projectOverrides.dreaming
      ? { dreaming: { ...globalConfig.dreaming, ...projectOverrides.dreaming } }
      : {}),
  };
  CONFIG = buildConfig(merged);
  lastConfigDirectory = directory;
  lastConfigFingerprint = fingerprint;
}

export function isConfigured(): boolean {
  return true;
}

/**
 * Config file that owns a model override written from the web UI: a project
 * config that already sets opencodeProvider/opencodeModel wins (that is where
 * the running value comes from), then the first existing global file, then a
 * new global .jsonc.
 */
export function resolveModelConfigPath(projectDirectory?: string): string {
  if (projectDirectory) {
    for (const path of projectConfigPaths(projectDirectory)) {
      if (!existsSync(path)) continue;
      const config = loadConfigFromPaths([path]);
      if (config.opencodeProvider || config.opencodeModel) return path;
    }
  }
  for (const path of CONFIG_FILES) {
    if (existsSync(path)) return path;
  }
  return CONFIG_FILES[0] ?? join(CONFIG_DIR, "opencode-mem.jsonc");
}
