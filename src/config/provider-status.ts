import { isPlaceholderApiKey } from "../ai/api-key-placeholder.js";
import { isMemoryApiKeyOptional } from "../ai/local-endpoint.js";
import { isKeyOnlyMemoryProvider } from "../ai/memory-provider-presets.js";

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
