import type { MemoryProviderPresetId } from "./memory-provider-presets.js";

/** Protocol providers that are not OpenAI-compatible presets. */
export type ProtocolAIProviderId = "openai-chat" | "openai-responses" | "anthropic" | "minimax";

/**
 * Built-in provider ids plus user-registered ids from `memoryProviders`.
 * Custom registry ids are plain strings at runtime.
 */
export type AIProviderType = MemoryProviderPresetId | ProtocolAIProviderId | (string & {});
