import { resolveSecretValue } from "../shared/secret-resolver.js";
import type { AIProviderType } from "../ai/ai-provider-type.js";
import {
  normalizeMemoryProviders,
  resolveLegacyOpenAIChatDefaults,
  resolveMemoryProviderPresetApiKey,
  resolveMemoryProviderPresetDefaults,
  setMemoryProviderUserRegistry,
} from "../ai/memory-provider-presets.js";
import { normalizeBackup } from "./backup.js";
import { DEFAULTS } from "./defaults.js";
import { expandPath } from "./paths.js";
import { resolveTuning, type FileConfig } from "./schema.js";
import { getAutoCaptureProviderStatus } from "./provider-status.js";
import {
  getEmbeddingModelPreset,
  normalizeEmbeddingPooling,
  normalizeEmbeddingDtype,
  normalizeEmbeddingIdleTimeoutMs,
  getEmbeddingDimensions,
} from "./embedding.js";
import {
  normalizeOpencodeTimeoutMs,
  normalizeUserProfileCleanupTimeoutMs,
  normalizeAutoCaptureIdleDelayMs,
} from "./timeouts.js";
import {
  normalizeMemoryBackend,
  normalizeAutoCaptureMaxContextBytes,
  normalizeAutoCaptureProviderOrder,
  normalizeAutoCleanupRetentionDays,
  normalizeOpencodeVariant,
  normalizeChatMessageRecall,
  normalizeChatMessageRecallScope,
  normalizeDreamingIntervalHours,
  normalizeDreamingMaxGroupsPerRun,
  normalizeDreamingTrashRetentionDays,
  normalizeSimilarityUnitInterval,
  normalizeOptionalSimilarityThreshold,
  normalizeUpdateOnCaptureMaxCandidates,
  normalizeDreamingRelatedThreshold,
  normalizeInjectionMarkers,
} from "./normalize.js";

const REMOVED_MEMORY_PROVIDERS = new Set(["uberllm", "google-gemini"]);

export function buildConfig(fileConfig: FileConfig) {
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

  const agentSkills = fileConfig.agentSkills === true;
  const backup = normalizeBackup(fileConfig.backup);
  const syncing = backup.enabled && backup.provider === "git" && backup.git.mode === "sync";
  return {
    ...resolveTuning(fileConfig),
    agentSkills,
    dreamSkills: agentSkills && fileConfig.dreamSkills === true,
    backup,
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
      cacheStableRecall: fileConfig.chatMessage?.cacheStableRecall === true,
    },
    dreaming: {
      enabled: !syncing && (fileConfig.dreaming?.enabled ?? DEFAULTS.dreaming.enabled),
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
