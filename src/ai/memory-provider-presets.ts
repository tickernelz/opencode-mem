/**
 * Shared endpoint/model defaults for OpenAI-compatible memory provider presets,
 * plus an optional user registry for additional vendor ids (config-only).
 *
 * Kept as a leaf module so `config.ts` can resolve key-only presets into
 * runtime `CONFIG.memoryModel` / `CONFIG.memoryApiUrl` without importing
 * provider classes (which pull in session managers that read `CONFIG`).
 */

export const MEMORY_PROVIDER_PRESET_IDS = [
  "orcarouter",
  "atlas-cloud",
  "cheaper-inference",
  "api-route",
  "runcrate",
  "cloudgpu",
  "standardcompute",
  "martllm",
  "aigrow",
  "teamorouter",
  "onomeo",
  "llmtr",
  "morse",
  "worldrouter",
  "requesty",
  "rapid-mlx",
] as const;

export type MemoryProviderPresetId = (typeof MEMORY_PROVIDER_PRESET_IDS)[number];

export interface MemoryProviderPresetDefaults {
  apiUrl: string;
  model: string;
  /**
   * Reject bare model ids that lack a `vendor/model` namespace.
   * OrcaRouter returns `model_not_found` for names like `gpt-4o-mini`.
   */
  requiresNamespacedModel?: boolean;
  /** Used in namespaced-model validation errors. */
  label?: string;
  /** Environment variables tried in order when `memoryApiKey` is omitted. */
  envKeys?: readonly string[];
  /** Allows requests to servers that can run without authentication. */
  apiKeyOptional?: boolean;
}

/** Wire protocol for a user-registered memory provider. Defaults to openai-chat. */
export type MemoryProviderRegistryProtocol =
  "openai-chat" | "openai-responses" | "anthropic" | "minimax";

export interface MemoryProviderRegistryEntry {
  /** Defaults to `openai-chat` when omitted. */
  protocol?: MemoryProviderRegistryProtocol;
  apiUrl: string;
  model: string;
  requiresNamespacedModel?: boolean;
  label?: string;
  envKeys?: readonly string[];
}

export const MEMORY_PROVIDER_PRESET_DEFAULTS: Record<
  MemoryProviderPresetId,
  MemoryProviderPresetDefaults
> = {
  orcarouter: {
    apiUrl: "https://api.orcarouter.ai/v1",
    // Named router; catalog also lists fusion / fusion-flash / pod / free.
    model: "orcarouter/auto",
    requiresNamespacedModel: true,
    label: "OrcaRouter",
  },
  "atlas-cloud": {
    apiUrl: "https://api.atlascloud.ai/v1",
    model: "deepseek-ai/deepseek-v4-pro",
    envKeys: ["ATLASCLOUD_API_KEY"],
  },
  "cheaper-inference": {
    apiUrl: "https://api.cheaperinference.com/v1",
    model: "gpt-5.4-mini",
    envKeys: ["CHEAPER_INFERENCE_API_KEY"],
  },
  "api-route": {
    apiUrl: "https://global.api-route.com/v1",
    model: "gpt-6.1-sol",
    envKeys: ["API_ROUTE_API_KEY"],
  },
  runcrate: {
    apiUrl: "https://api.runcrate.ai/v1",
    model: "deepseek-ai/DeepSeek-V4.1-Flash",
    envKeys: ["RUNCRATE_API_KEY"],
  },
  cloudgpu: {
    apiUrl: "https://cloudgpu.app/v1",
    model: "deepseek-v4.1-flash",
    envKeys: ["CLOUDGPU_API_KEY"],
  },
  standardcompute: {
    apiUrl: "https://api.stdcmpt.com/v1",
    model: "StandardCompute",
    envKeys: ["STANDARDCOMPUTE_API_KEY"],
  },
  martllm: {
    apiUrl: "https://api.martllm.com/v1",
    model: "deepseek/deepseek-v4-flash",
    envKeys: ["MARTLLM_API_KEY"],
  },
  aigrow: {
    apiUrl: "https://aigrow.gg/v1",
    model: "claude-haiku-5.5",
    envKeys: ["AIGROW_API_KEY"],
  },
  teamorouter: {
    apiUrl: "https://api.teamorouter.com/v1",
    model: "deepseek-v4-flash",
    envKeys: ["TEAMOROUTER_API_KEY"],
  },
  onomeo: {
    apiUrl: "https://onomeo.com/v1",
    model: "deepseek-v4.1-flash",
    envKeys: ["ONOMEO_API_KEY"],
  },
  llmtr: {
    apiUrl: "https://llmtr.com/v1",
    model: "qwen/qwen3.8-flash",
    envKeys: ["LLMTR_API_KEY"],
  },
  morse: {
    apiUrl: "https://inference.trymorse.ai/v1",
    model: "deepseek/deepseek-v4.1-flash",
    envKeys: ["MORSE_API_KEY"],
  },
  worldrouter: {
    apiUrl: "https://inference-api.worldrouter.ai/v1",
    model: "deepseek-v4-flash",
    envKeys: ["WORLDROUTER_API_KEY"],
  },
  requesty: {
    apiUrl: "https://router.requesty.ai/v1",
    model: "openai/gpt-4o-mini",
    envKeys: ["REQUESTY_API_KEY"],
  },
  "rapid-mlx": {
    apiUrl: "http://127.0.0.1:8000/v1",
    model: "default",
    label: "Rapid-MLX",
    envKeys: ["RAPID_MLX_API_KEY"],
    apiKeyOptional: true,
  },
};

const MEMORY_PROVIDER_PRESET_ID_SET: ReadonlySet<string> = new Set(MEMORY_PROVIDER_PRESET_IDS);

const PROTOCOL_PROVIDER_ID_SET: ReadonlySet<string> = new Set([
  "openai-chat",
  "openai-responses",
  "anthropic",
  "minimax",
]);

const REGISTRY_PROTOCOL_ID_SET: ReadonlySet<string> = PROTOCOL_PROVIDER_ID_SET;

/** User-defined providers from config (`memoryProviders`). Builtins always win. */
let userMemoryProviderRegistry: Readonly<Record<string, MemoryProviderRegistryEntry>> = {};

export function setMemoryProviderUserRegistry(
  registry: Readonly<Record<string, MemoryProviderRegistryEntry>> | undefined
): void {
  userMemoryProviderRegistry = registry ?? {};
}

export function isMemoryProviderPreset(
  provider: string | undefined
): provider is MemoryProviderPresetId {
  return provider !== undefined && MEMORY_PROVIDER_PRESET_ID_SET.has(provider);
}

export function isUserRegisteredMemoryProvider(provider: string | undefined): boolean {
  return (
    typeof provider === "string" &&
    provider.length > 0 &&
    !isMemoryProviderPreset(provider) &&
    !PROTOCOL_PROVIDER_ID_SET.has(provider) &&
    Object.prototype.hasOwnProperty.call(userMemoryProviderRegistry, provider)
  );
}

/** Builtin preset or user registry entry — key-only configs are allowed. */
export function isKeyOnlyMemoryProvider(provider: string | undefined): boolean {
  return isMemoryProviderPreset(provider) || isUserRegisteredMemoryProvider(provider);
}

export function isMemoryProviderApiKeyOptional(provider: string | undefined): boolean {
  return (
    isMemoryProviderPreset(provider) &&
    MEMORY_PROVIDER_PRESET_DEFAULTS[provider].apiKeyOptional === true
  );
}

function registryEntryToDefaults(entry: MemoryProviderRegistryEntry): MemoryProviderPresetDefaults {
  return {
    apiUrl: entry.apiUrl,
    model: entry.model,
    requiresNamespacedModel: entry.requiresNamespacedModel,
    label: entry.label,
    envKeys: entry.envKeys,
  };
}

export function resolveMemoryProviderPresetDefaults(
  provider: string | undefined
): MemoryProviderPresetDefaults | undefined {
  if (isMemoryProviderPreset(provider)) {
    return MEMORY_PROVIDER_PRESET_DEFAULTS[provider];
  }
  if (provider && isUserRegisteredMemoryProvider(provider)) {
    return registryEntryToDefaults(userMemoryProviderRegistry[provider]!);
  }
  return undefined;
}

export function resolveMemoryProviderRegistryProtocol(
  provider: string | undefined
): MemoryProviderRegistryProtocol {
  if (isMemoryProviderPreset(provider)) return "openai-chat";
  if (provider && isUserRegisteredMemoryProvider(provider)) {
    return userMemoryProviderRegistry[provider]?.protocol ?? "openai-chat";
  }
  if (provider && PROTOCOL_PROVIDER_ID_SET.has(provider)) {
    return provider as MemoryProviderRegistryProtocol;
  }
  return "openai-chat";
}

/**
 * First configured environment variable for a preset, including empty string.
 * Unset variables are skipped until one is set.
 */
export function resolveMemoryProviderPresetApiKey(
  provider: string | undefined
): string | undefined {
  const envKeys = resolveMemoryProviderPresetDefaults(provider)?.envKeys;
  if (!envKeys) return undefined;
  for (const key of envKeys) {
    const value = process.env[key];
    if (value !== undefined) return value;
  }
  return undefined;
}

export function normalizeMemoryProviders(
  value: unknown
): Record<string, MemoryProviderRegistryEntry> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid memoryProviders config: expected an object`);
  }

  const out: Record<string, MemoryProviderRegistryEntry> = {};
  for (const [rawId, rawEntry] of Object.entries(value as Record<string, unknown>)) {
    const id = rawId.trim();
    if (!id) {
      throw new Error(`Invalid memoryProviders entry: empty provider id`);
    }
    if (MEMORY_PROVIDER_PRESET_ID_SET.has(id) || PROTOCOL_PROVIDER_ID_SET.has(id)) {
      throw new Error(
        `Invalid memoryProviders entry "${id}": id is reserved for a built-in provider`
      );
    }
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      throw new Error(`Invalid memoryProviders.${id}: expected an object`);
    }
    const entry = rawEntry as Record<string, unknown>;
    const apiUrl = typeof entry.apiUrl === "string" ? entry.apiUrl.trim() : "";
    const model = typeof entry.model === "string" ? entry.model.trim() : "";
    if (!apiUrl) {
      throw new Error(`Invalid memoryProviders.${id}: apiUrl is required`);
    }
    if (!model) {
      throw new Error(`Invalid memoryProviders.${id}: model is required`);
    }

    let protocol: MemoryProviderRegistryProtocol | undefined;
    if (entry.protocol !== undefined) {
      if (typeof entry.protocol !== "string" || !REGISTRY_PROTOCOL_ID_SET.has(entry.protocol)) {
        throw new Error(
          `Invalid memoryProviders.${id}.protocol: expected openai-chat | openai-responses | anthropic | minimax`
        );
      }
      protocol = entry.protocol as MemoryProviderRegistryProtocol;
    }

    let envKeys: string[] | undefined;
    if (entry.envKeys !== undefined) {
      if (!Array.isArray(entry.envKeys) || entry.envKeys.some((k) => typeof k !== "string")) {
        throw new Error(`Invalid memoryProviders.${id}.envKeys: expected an array of strings`);
      }
      envKeys = entry.envKeys.map((k) => String(k).trim()).filter(Boolean);
    }

    const label =
      typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined;
    const requiresNamespacedModel =
      entry.requiresNamespacedModel === undefined
        ? undefined
        : Boolean(entry.requiresNamespacedModel);

    out[id] = {
      protocol,
      apiUrl,
      model,
      envKeys,
      label,
      requiresNamespacedModel,
    };
  }
  return out;
}
