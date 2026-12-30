import { join } from "node:path";
import type { AIProviderType } from "../ai/ai-provider-type.js";
import { getDefaultInjectionMarkers } from "../capture/injected-prompt-filter.js";
import { normalizeBackup } from "./backup.js";
import { DATA_DIR } from "./paths.js";
import type { OpenCodeMemConfig } from "./schema.js";

export const DEFAULTS: Required<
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
  agentSkills: false,
  dreamSkills: false,
  backup: normalizeBackup(undefined),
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
    cacheStableRecall: false,
  },
  dreaming: {
    enabled: false,
    intervalHours: 24,
    maxGroupsPerRun: 5,
    trashRetentionDays: 30,
    crossProject: false,
  },
};
