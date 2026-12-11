import type { ProviderConfig } from "./providers/base-provider.js";
import { isPlaceholderApiKey } from "./api-key-placeholder.js";
import { isMemoryApiKeyOptional } from "./local-endpoint.js";
import { isKeyOnlyMemoryProvider } from "./memory-provider-presets.js";

interface MemoryProviderRuntimeConfig {
  memoryProvider?: string;
  memoryModel?: string;
  memoryApiUrl?: string;
  memoryApiKey?: string;
  memoryTemperature?: number | false;
  forceToolChoice?: boolean;
  memoryExtraParams?: Record<string, unknown>;
  autoCaptureMaxIterations?: number;
  autoCaptureIterationTimeout?: number;
}

interface ProviderConfigOverrides {
  maxIterations?: number;
  iterationTimeout?: number;
}

export function buildMemoryProviderConfig(
  config: MemoryProviderRuntimeConfig,
  overrides: ProviderConfigOverrides = {}
): ProviderConfig {
  const memoryModel = config.memoryModel;
  const memoryApiUrl = config.memoryApiUrl;
  const memoryApiKey = config.memoryApiKey?.trim();
  const issues: string[] = [];

  const isRegisteredProvider = isKeyOnlyMemoryProvider(config.memoryProvider);
  const apiKeyOptional = isMemoryApiKeyOptional(config.memoryProvider, memoryApiUrl);

  if (!memoryModel && !isRegisteredProvider) issues.push("missing memoryModel");
  if (!memoryApiUrl && !isRegisteredProvider) issues.push("missing memoryApiUrl");
  if (!memoryApiKey && !apiKeyOptional) issues.push("missing memoryApiKey");
  if (isPlaceholderApiKey(memoryApiKey)) issues.push("replace the placeholder memoryApiKey value");

  if (issues.length > 0) {
    throw new Error(`External API not configured for memory provider: ${issues.join("; ")}`);
  }

  return {
    model: memoryModel || "",
    apiUrl: memoryApiUrl || "",
    apiKey: memoryApiKey || "",
    memoryTemperature: config.memoryTemperature,
    forceToolChoice: config.forceToolChoice,
    extraParams: config.memoryExtraParams,
    maxIterations: overrides.maxIterations ?? config.autoCaptureMaxIterations,
    iterationTimeout: overrides.iterationTimeout ?? config.autoCaptureIterationTimeout,
  };
}
