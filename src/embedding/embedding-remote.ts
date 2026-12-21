import { CONFIG } from "../config.js";
/**
 * Per-attempt ceiling for one remote embedding HTTP call. Kept at 8s so
 * 3 attempts + linear backoff stay under the outer embedWithTimeout budget
 * (TIMEOUT_MS = 30s). A single hung request costs one attempt instead of the
 * whole budget (#400: one transient hang previously aborted an entire import
 * with zero memories written).
 */
const REMOTE_ATTEMPT_TIMEOUT_MS = 8000;
/** Attempts per remote embedding call: 1 try + 2 retries on transient failures. */
const REMOTE_MAX_ATTEMPTS = 3;
/** Base backoff between remote embedding attempts; scales linearly (backoffMs * attempt). */
const REMOTE_RETRY_BACKOFF_MS = 500;

/** Remote embedding call failed with an HTTP status. */
export class EmbeddingHttpError extends Error {
  constructor(
    public readonly status: number,
    statusText: string
  ) {
    super(`API embedding failed: ${status} ${statusText}`);
    this.name = "EmbeddingHttpError";
  }
}

/**
 * Classify an embedding fetch failure as retryable. Only transient conditions
 * are retried: HTTP 429/5xx, per-attempt AbortSignal timeouts, and network
 * TypeErrors from fetch. JSON parse errors, other 4xx, and unexpected errors
 * fail fast so programming/shape bugs are not amplified across attempts.
 */
function isRetryableEmbeddingError(error: unknown): boolean {
  if (error instanceof EmbeddingHttpError) {
    return error.status === 429 || error.status >= 500;
  }
  if (error instanceof DOMException) {
    return error.name === "TimeoutError" || error.name === "AbortError";
  }
  // fetch network failures surface as TypeError; AbortSignal.timeout may too
  // depending on runtime (Bun/Node) — accept TimeoutError/AbortError names.
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return true;
    if (error instanceof TypeError) return true;
  }
  return false;
}

/**
 * Perform a remote embedding request with bounded retries. Each attempt uses
 * AbortSignal.timeout so a hung connection is cancelled (not orphaned via
 * Promise.race); transient failures (network, abort/timeout, 429, 5xx) are
 * retried with linear backoff, everything else fails fast.
 *
 * `fetchImpl` is injectable for tests.
 */
export async function fetchRemoteEmbeddingWithRetry(
  fetchImpl: typeof fetch,
  input: string,
  options: {
    url?: string;
    apiKey?: string;
    model?: string;
    attemptTimeoutMs?: number;
    maxAttempts?: number;
    backoffMs?: number;
  } = {}
): Promise<any> {
  const url = options.url ?? CONFIG.embeddingApiUrl;
  const apiKey = options.apiKey ?? CONFIG.embeddingApiKey;
  const model = options.model ?? CONFIG.embeddingModel;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? REMOTE_ATTEMPT_TIMEOUT_MS;
  const maxAttempts = options.maxAttempts ?? REMOTE_MAX_ATTEMPTS;
  const backoffMs = options.backoffMs ?? REMOTE_RETRY_BACKOFF_MS;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchImpl(`${url}/embeddings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ input, model }),
        signal: AbortSignal.timeout(attemptTimeoutMs),
      });
      if (!response.ok) {
        throw new EmbeddingHttpError(response.status, response.statusText);
      }
      try {
        return await response.json();
      } catch (parseError) {
        throw new Error("Invalid embedding API JSON", { cause: parseError });
      }
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts || !isRetryableEmbeddingError(error)) {
        throw error instanceof Error ? error : new Error(String(error));
      }
      await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
