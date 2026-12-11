/**
 * Local OpenAI-compatible servers (llama.cpp, Rapid-MLX, vLLM, ...) usually run
 * on this machine without authentication. Only loopback URLs qualify, so remote
 * endpoints keep requiring an API key.
 */
export function isLoopbackApiUrl(apiUrl: string | undefined): boolean {
  if (!apiUrl) return false;
  let hostname: string;
  try {
    const url = new URL(apiUrl.trim());
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      return false;
    }
    hostname = url.hostname;
  } catch {
    return false;
  }
  if (hostname === "localhost") return true;
  if (hostname === "[::1]") return true;
  return /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

/** `openai-chat` (the default provider) may omit the API key for a loopback `memoryApiUrl`. */
export function isMemoryApiKeyOptional(
  memoryProvider: string | undefined,
  memoryApiUrl: string | undefined
): boolean {
  return (memoryProvider ?? "openai-chat") === "openai-chat" && isLoopbackApiUrl(memoryApiUrl);
}

/** `Authorization` header for an API key; empty when no key is configured. */
export function bearerAuthHeader(apiKey: string | undefined): Record<string, string> {
  const key = apiKey?.trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}
