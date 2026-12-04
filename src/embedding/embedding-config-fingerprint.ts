import { CONFIG } from "../config.js";

/** Fields that define the embedding vector space (persisted + cache key). */
export type EmbeddingConfigFingerprintParts = {
  model?: string;
  pooling?: string;
  queryPrefix?: string;
  documentPrefix?: string;
  useTaskPrefixes?: boolean;
  dtype?: string;
  dimensions?: number;
};

export const EMBEDDING_CONFIG_FINGERPRINT_KEY = "embedding_config_fingerprint";

/**
 * Stable fingerprint for embedding config. Changing any field that alters the
 * vector space (model, dims, pooling, prefixes, dtype) invalidates caches and
 * triggers shard migration when persisted in `shard_metadata`.
 */
export function computeEmbeddingConfigFingerprint(
  parts: EmbeddingConfigFingerprintParts = {}
): string {
  return [
    parts.model ?? CONFIG.embeddingModel,
    parts.pooling ?? CONFIG.embeddingPooling,
    parts.queryPrefix ?? CONFIG.embeddingQueryPrefix ?? "",
    parts.documentPrefix ?? CONFIG.embeddingDocumentPrefix ?? "",
    (parts.useTaskPrefixes ?? CONFIG.embeddingUseTaskPrefixes) ? "1" : "0",
    parts.dtype ?? CONFIG.embeddingDtype ?? "",
    String(parts.dimensions ?? CONFIG.embeddingDimensions),
  ].join("\0");
}

/**
 * Synthesize a 2.x-era fingerprint for shards that never stored one.
 * Assumes unprefixed vectors (`useTaskPrefixes: false`, empty custom prefixes)
 * while keeping current pooling/dtype so a prefixes-only 3.0 flip is detected
 * without forcing re-embed when users keep `embeddingUseTaskPrefixes: false`.
 */
export function legacyEmbeddingConfigFingerprint(
  storedModel: string,
  storedDimensions: number
): string {
  return computeEmbeddingConfigFingerprint({
    model: storedModel,
    dimensions: storedDimensions,
    useTaskPrefixes: false,
    queryPrefix: "",
    documentPrefix: "",
    pooling: CONFIG.embeddingPooling,
    dtype: CONFIG.embeddingDtype ?? "",
  });
}

/** Prefer the stored fingerprint; otherwise synthesize the 2.x legacy value. */
export function resolveStoredEmbeddingFingerprint(
  storedFingerprint: string | null | undefined,
  storedModel: string,
  storedDimensions: number
): string {
  if (storedFingerprint != null && storedFingerprint !== "") {
    return storedFingerprint;
  }
  return legacyEmbeddingConfigFingerprint(storedModel, storedDimensions);
}
