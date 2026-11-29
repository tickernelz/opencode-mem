import { BaseAIProvider, type ProviderConfig } from "./providers/base-provider.js";
import { OpenAIChatCompletionProvider } from "./providers/openai-chat-completion.js";
import { OpenAIResponsesProvider } from "./providers/openai-responses.js";
import { AnthropicMessagesProvider } from "./providers/anthropic-messages.js";
import { MiniMaxProvider } from "./providers/minimax.js";
import { PresetOpenAIChatProvider } from "./providers/preset-openai-chat.js";
import { aiSessionManager } from "./session/ai-session-manager.js";
import type { AIProviderType } from "./session/session-types.js";
import {
  isMemoryProviderPreset,
  isUserRegisteredMemoryProvider,
  MEMORY_PROVIDER_PRESET_IDS,
  resolveMemoryProviderRegistryProtocol,
} from "./memory-provider-presets.js";

const PROTOCOL_PROVIDER_IDS = [
  "openai-chat",
  "openai-responses",
  "anthropic",
  "minimax",
] as const satisfies readonly AIProviderType[];

function createProtocolProvider(
  protocol: (typeof PROTOCOL_PROVIDER_IDS)[number],
  config: ProviderConfig
): BaseAIProvider {
  switch (protocol) {
    case "openai-chat":
      return new OpenAIChatCompletionProvider(config, aiSessionManager);
    case "openai-responses":
      return new OpenAIResponsesProvider(config, aiSessionManager);
    case "anthropic":
      return new AnthropicMessagesProvider(config, aiSessionManager);
    case "minimax":
      return new MiniMaxProvider(config, aiSessionManager);
    default: {
      const _exhaustive: never = protocol;
      throw new Error(`Unknown provider protocol: ${String(_exhaustive)}`);
    }
  }
}

export class AIProviderFactory {
  static createProvider(providerType: AIProviderType, config: ProviderConfig): BaseAIProvider {
    if (isMemoryProviderPreset(providerType)) {
      return new PresetOpenAIChatProvider(providerType, config, aiSessionManager);
    }

    if (isUserRegisteredMemoryProvider(providerType)) {
      const protocol = resolveMemoryProviderRegistryProtocol(providerType);
      if (protocol === "openai-chat") {
        return new PresetOpenAIChatProvider(providerType, config, aiSessionManager);
      }
      return createProtocolProvider(protocol, config);
    }

    if (providerType === "openai-chat") {
      return createProtocolProvider("openai-chat", config);
    }
    if (providerType === "openai-responses") {
      return createProtocolProvider("openai-responses", config);
    }
    if (providerType === "anthropic") {
      return createProtocolProvider("anthropic", config);
    }
    if (providerType === "minimax") {
      return createProtocolProvider("minimax", config);
    }

    throw new Error(`Unknown provider type: ${String(providerType)}`);
  }

  static getSupportedProviders(): AIProviderType[] {
    return [...MEMORY_PROVIDER_PRESET_IDS, ...PROTOCOL_PROVIDER_IDS];
  }

  static async cleanupExpiredSessions(): Promise<number> {
    return aiSessionManager.cleanupExpiredSessions();
  }
}
