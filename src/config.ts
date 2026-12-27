import { buildConfig } from "./config/build.js";
import {
  ensureConfigExists,
  loadConfigFromPaths,
  computeConfigFingerprint,
  assertProjectRemoteProviderConfigIsSafe,
} from "./config/files.js";
import { CONFIG_FILES, projectConfigPaths } from "./config/paths.js";
import { getAutoCaptureProviderStatus } from "./config/provider-status.js";
import type { FileConfig } from "./config/schema.js";

export type { BackupConfig } from "./config/schema.js";
export { BACKUP_STATE_DIR } from "./config/paths.js";
export { isPlaceholderApiKey } from "./ai/api-key-placeholder.js";
export { resolveModelConfigPath } from "./config/files.js";
export {
  getAutoCaptureProviderStatus,
  type AutoCaptureProviderStatus,
} from "./config/provider-status.js";
export {
  type EmbeddingPooling,
  type EmbeddingModelPreset,
  getEmbeddingModelPreset,
  normalizeEmbeddingPooling,
  LOCAL_ONNX_DTYPES,
  type LocalOnnxDtype,
  normalizeEmbeddingDtype,
  normalizeEmbeddingIdleTimeoutMs,
} from "./config/embedding.js";
export {
  OPENCODE_TIMEOUT_MS_MIN,
  OPENCODE_TIMEOUT_MS_MAX,
  OPENCODE_TIMEOUT_MS_DEFAULT,
  normalizeOpencodeTimeoutMs,
  USER_PROFILE_CLEANUP_TIMEOUT_MS_MIN,
  USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX,
  USER_PROFILE_CLEANUP_TIMEOUT_MS_DEFAULT,
  normalizeUserProfileCleanupTimeoutMs,
  AUTO_CAPTURE_IDLE_DELAY_MS_MIN,
  AUTO_CAPTURE_IDLE_DELAY_MS_MAX,
  AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT,
  normalizeAutoCaptureIdleDelayMs,
  OPENCODE_TIMEOUT_OUTER_MARGIN_MS,
  outerStructuredOutputTimeoutMs,
} from "./config/timeouts.js";
export {
  normalizeAutoCaptureMaxContextBytes,
  type AutoCaptureProviderOrder,
  normalizeAutoCaptureProviderOrder,
  normalizeAutoCleanupRetentionDays,
  normalizeChatMessageRecall,
  normalizeChatMessageRecallScope,
  normalizeDreamingIntervalHours,
  normalizeDreamingMaxGroupsPerRun,
  normalizeDreamingTrashRetentionDays,
  normalizeSimilarityUnitInterval,
  normalizeUpdateOnCaptureMaxCandidates,
  normalizeDreamingRelatedThreshold,
  normalizeInjectionMarkers,
} from "./config/normalize.js";

ensureConfigExists();

const _globalFileConfig = loadConfigFromPaths(CONFIG_FILES);
export let CONFIG = buildConfig(_globalFileConfig);

type RuntimeConfig = ReturnType<typeof buildConfig>;

export function hasAutoCaptureProviderConfig(config: RuntimeConfig = CONFIG): boolean {
  return getAutoCaptureProviderStatus(config).ready;
}

const backupListeners = new Set<() => void>();

export function onBackupConfigChange(listener: () => void): () => void {
  backupListeners.add(listener);
  return () => backupListeners.delete(listener);
}

let lastConfigDirectory: string | undefined;
let lastConfigFingerprint: string | undefined;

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
  delete projectOverrides.backup;
  delete projectOverrides.agentSkills;
  delete projectOverrides.dreamSkills;
  if (globalConfig.backup?.enabled === true) {
    delete projectOverrides.storagePath;
    delete projectOverrides.memoryBackend;
    delete projectOverrides.markdownPath;
    delete projectOverrides.containerTagPrefix;
    delete projectOverrides.userEmailOverride;
    delete projectOverrides.userNameOverride;
  }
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
  const previous = CONFIG;
  CONFIG = buildConfig(merged);
  lastConfigDirectory = directory;
  lastConfigFingerprint = fingerprint;
  if (
    JSON.stringify(previous.backup) !== JSON.stringify(CONFIG.backup) ||
    (CONFIG.backup.enabled && previous.storagePath !== CONFIG.storagePath)
  ) {
    for (const listener of backupListeners) listener();
  }
}

export function isConfigured(): boolean {
  return true;
}
