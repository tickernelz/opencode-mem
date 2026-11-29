import { OpenAIChatCompletionProvider } from "./openai-chat-completion.js";
import type { ProviderConfig } from "./base-provider.js";
import type { AISessionManager } from "../session/ai-session-manager.js";
import type { AIProviderType } from "../session/session-types.js";
import { resolveMemoryProviderPresetDefaults } from "../memory-provider-presets.js";

/**
 * OpenAI Chat Completions provider configured from a memory preset id
 * (built-in or user `memoryProviders` registry entry).
 */
export class PresetOpenAIChatProvider extends OpenAIChatCompletionProvider {
  constructor(
    private readonly presetId: string,
    config: ProviderConfig,
    aiSessionManager: AISessionManager
  ) {
    super(config, aiSessionManager);
  }

  override getProviderName(): string {
    return this.presetId;
  }

  protected override sessionProviderTag(): AIProviderType {
    return this.presetId;
  }

  override resolveEndpoint(): string {
    const base = (this.config.apiUrl || "").trim().replace(/\/+$/, "");
    if (base) return base;
    const defaults = resolveMemoryProviderPresetDefaults(this.presetId);
    if (!defaults?.apiUrl) {
      throw new Error(`Memory provider "${this.presetId}" has no apiUrl default`);
    }
    return defaults.apiUrl;
  }

  override resolveModel(): string {
    const model = (this.config.model || "").trim();
    const defaults = resolveMemoryProviderPresetDefaults(this.presetId);
    if (!defaults) {
      throw new Error(`Memory provider "${this.presetId}" is not registered`);
    }
    if (!model) return defaults.model;
    if (defaults.requiresNamespacedModel && !model.includes("/")) {
      const label = defaults.label ?? this.presetId;
      throw new Error(
        `${label} requires a namespaced memoryModel (e.g. "orcarouter/auto", "openai/gpt-5.5", "deepseek/deepseek-v4-flash"). Got: ${model}`
      );
    }
    return model;
  }
}
