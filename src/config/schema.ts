import type { AIProviderType } from "../ai/ai-provider-type.js";
import type { MemoryProviderRegistryEntry } from "../ai/memory-provider-presets.js";
import { CAPTURE_DEFAULTS } from "../capture/constants.js";
import { PROFILE_DEFAULTS } from "../profile/constants.js";

export interface BackupConfig {
  enabled: boolean;
  provider: "local" | "git";
  intervalMinutes: number;
  local: { path: string; retentionDays: number };
  git: {
    mode: "backup" | "sync";
    remote: string;
    sshKeyPath: string;
    branch: string;
    syncOnStartup: boolean;
    /** Skip initial preview only for an empty remote or clean bootstrap of an empty sync device. */
    autoApprove: boolean;
    deviceName: string;
    commitDebounceSeconds: number;
  };
  include: {
    projectMemories: boolean;
    userMemories: boolean;
    profile: boolean;
    skills: boolean;
    prompts: boolean;
  };
  exclude: { projects: string[]; tags: string[] };
}

export interface OpenCodeMemConfig {
  /** Global only. Allow agent-managed skill submissions. */
  agentSkills?: boolean;
  /** Global only. Allow dreaming to propose skills for review. Requires agentSkills. */
  dreamSkills?: boolean;
  /** Global only. Project files cannot opt in or change backup destinations or scope. */
  backup?: {
    [K in keyof BackupConfig]?: BackupConfig[K] extends object
      ? Partial<BackupConfig[K]>
      : BackupConfig[K];
  };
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
  /**
   * Defaults to true. Only checks npm and notifies you of newer releases in eligible
   * OpenCode wrappers (@latest or a version range). Skips exact pins and never
   * clears the cache or installs updates. OpenCode manages updates independently.
   */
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
    cacheStableRecall?: boolean;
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
     * Allow grouping across project container tags. Also effective when
     * memory.defaultScope is "all-projects". User-scope stays separate.
     */
    crossProject?: boolean;
  };
}

// Keep v3 tuning overrides readable without exposing them as starter settings.
const tuningDefaults = { ...PROFILE_DEFAULTS, ...CAPTURE_DEFAULTS };
type Tuning = Record<keyof typeof tuningDefaults, number>;
export type FileConfig = OpenCodeMemConfig &
  Partial<Tuning> & { dreaming?: { relatedThreshold?: number } };

export function resolveTuning(file: FileConfig): Tuning {
  const tuning: Tuning = { ...tuningDefaults };
  for (const key of Object.keys(tuningDefaults) as (keyof Tuning)[]) {
    tuning[key] = file[key] ?? tuningDefaults[key];
  }
  return tuning;
}
