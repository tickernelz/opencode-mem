import { existsSync, readFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { stripJsoncComments } from "./shared/jsonc.js";
import { resolveSecretValue } from "./shared/secret-resolver.js";
import { isPlaceholderApiKey } from "./ai/api-key-placeholder.js";
import { isMemoryApiKeyOptional } from "./ai/local-endpoint.js";
import type { AIProviderType } from "./ai/ai-provider-type.js";
import {
  isKeyOnlyMemoryProvider,
  normalizeMemoryProviders,
  resolveLegacyOpenAIChatDefaults,
  resolveMemoryProviderPresetApiKey,
  resolveMemoryProviderPresetDefaults,
  setMemoryProviderUserRegistry,
  type MemoryProviderRegistryEntry,
} from "./ai/memory-provider-presets.js";
import { CAPTURE_DEFAULTS } from "./capture/constants.js";
import { PROFILE_DEFAULTS } from "./profile/constants.js";
import { DREAMING_RELATED_THRESHOLD } from "./memory/dreaming-defaults.js";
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
     * Allow grouping across project container tags. Also effective when
     * memory.defaultScope is "all-projects". User-scope stays separate.
     */
    crossProject?: boolean;
  };
}

// Keep v3 tuning overrides readable without exposing them as starter settings.
const tuningDefaults = { ...PROFILE_DEFAULTS, ...CAPTURE_DEFAULTS };
type Tuning = Record<keyof typeof tuningDefaults, number>;
type FileConfig = OpenCodeMemConfig &
  Partial<Tuning> & { dreaming?: { relatedThreshold?: number } };

function resolveTuning(file: FileConfig): Tuning {
  const tuning: Tuning = { ...tuningDefaults };
  for (const key of Object.keys(tuningDefaults) as (keyof Tuning)[]) {
    tuning[key] = file[key] ?? tuningDefaults[key];
  }
  return tuning;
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

function loadConfigFromPaths(paths: string[]): FileConfig {
  for (const path of paths) {
    if (existsSync(path)) {
      try {
        const content = readFileSync(path, "utf-8");
        const json = stripJsoncComments(content);
        const parsed = JSON.parse(json) as Record<string, unknown>;
        warnRemovedConfigKeys(parsed, path);
        return parsed as FileConfig;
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
  // More settings: https://github.com/tickernelz/opencode-mem/blob/main/opencode-mem.example.jsonc
  // Project overrides: <project>/.opencode/opencode-mem.jsonc
  "storagePath": "~/.opencode-mem/data",
  "webServerEnabled": true,
  "webServerPort": 4747,

  // Auto-capture and profile learning require an authenticated provider and model.
  // "opencodeProvider": "openai",
  // "opencodeModel": "gpt-4o-mini",
  "autoCaptureEnabled": true,

  "memory": { "defaultScope": "project" },
  "chatMessage": {
    "enabled": true,
    "recall": "relevant",
    "maxMemories": 3
  },
  "compaction": { "enabled": true, "memoryLimit": 10 },

  // Background consolidation is opt-in. Manual runs remain available.
  "dreaming": { "enabled": false, "intervalHours": 24 },

  "injectProfile": true,
  "userProfileInjectPreferences": 5,
  "userProfileInjectPatterns": 5,
  "userProfileInjectWorkflows": 3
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
  return normalizeSimilarityUnitInterval(value, DREAMING_RELATED_THRESHOLD);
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

function buildConfig(fileConfig: FileConfig) {
  const memoryProviders = normalizeMemoryProviders(fileConfig.memoryProviders);
  setMemoryProviderUserRegistry(memoryProviders);
  const configuredMemoryProvider: AIProviderType = fileConfig.memoryProvider ?? "openai-chat";
  if (REMOVED_MEMORY_PROVIDERS.has(configuredMemoryProvider)) {
    const hint = ' Use a protocol provider (e.g. "openai-chat") or memoryProviders.';
    throw new Error(`memoryProvider "${configuredMemoryProvider}" was removed in 3.0.${hint}`);
  }
  // Resolve legacy defaults before discarding the vendor ID, so the request
  // still goes to the configured vendor even for existing key-only configs.
  const legacyDefaults = resolveLegacyOpenAIChatDefaults(configuredMemoryProvider);
  const memoryProvider = legacyDefaults ? "openai-chat" : configuredMemoryProvider;
  const providerDefaults =
    legacyDefaults ?? resolveMemoryProviderPresetDefaults(configuredMemoryProvider);
  const memoryApiKey =
    resolveSecretValue(fileConfig.memoryApiKey) ??
    resolveMemoryProviderPresetApiKey(providerDefaults?.envKeys);
  const memoryModel =
    (typeof fileConfig.memoryModel === "string" ? fileConfig.memoryModel.trim() : "") ||
    providerDefaults?.model;
  const memoryApiUrl =
    (typeof fileConfig.memoryApiUrl === "string" ? fileConfig.memoryApiUrl.trim() : "") ||
    providerDefaults?.apiUrl;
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
    ...resolveTuning(fileConfig),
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

  // User registry providers supply endpoint/model defaults (and buildConfig resolves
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
  // Local openai-chat servers (loopback memoryApiUrl) often run without auth.
  const hasRequiredApiKey =
    hasMemoryApiKey || isMemoryApiKeyOptional(config.memoryProvider, config.memoryApiUrl);
  if (!hasRequiredApiKey) issues.push("memoryApiKey is not configured");
  if (hasPlaceholderMemoryApiKey) issues.push("memoryApiKey contains a placeholder value");

  if (hasMemoryModel && hasMemoryApiUrl && hasRequiredApiKey && !hasPlaceholderMemoryApiKey) {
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
  const merged: FileConfig = {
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
