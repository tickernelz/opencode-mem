/** Built-in wire protocols for manual providers. */
export type ProtocolAIProviderId = "openai-chat" | "openai-responses" | "anthropic" | "minimax";

/**
 * Built-in provider ids plus user-registered ids from `memoryProviders`.
 * Custom registry ids are plain strings at runtime.
 */
export type AIProviderType = ProtocolAIProviderId | (string & {});
