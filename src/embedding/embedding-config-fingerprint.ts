import { CONFIG, KNOWN_EMBEDDING_MODEL_BASENAMES } from "../config.js";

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
 * Hugging Face orgs that commonly host the same ONNX/weights mirror under a
 * different prefix. Only collapse to basename when that basename is a known
 * built-in embedding model — unknown orgs keep the full id so finetunes stay
 * distinct from stock mirrors.
 */
const EMBEDDING_MODEL_MIRROR_ORGS = new Set([
  "baai",
  "xenova",
  "nomic-ai",
  "jinaai",
  "sentence-transformers",
  "intfloat",
  "thenlper",
  "avsolatorio",
  "onnx-community",
]);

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

/**
 * Canonicalize an embedding model id for fingerprint equality.
 * Mirror orgs with a known basename collapse to that basename (case-insensitive);
 * everything else keeps the full lowercased id so custom forks stay distinct.
 */
export function canonicalEmbeddingModelId(model: string): string {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return normalized;

  const slash = normalized.indexOf("/");
  if (slash <= 0 || slash === normalized.length - 1) {
    return normalized;
  }

  const org = normalized.slice(0, slash);
  const basename = normalized.slice(slash + 1);
  if (EMBEDDING_MODEL_MIRROR_ORGS.has(org) && KNOWN_EMBEDDING_MODEL_BASENAMES.has(basename)) {
    return basename;
  }
  return normalized;
}

function parseEmbeddingConfigFingerprint(
  fingerprint: string
): [string, string, string, string, string, string, string] | null {
  const parts = fingerprint.split("\0");
  if (parts.length !== 7) return null;
  return parts as [string, string, string, string, string, string, string];
}

/**
 * Compare two embedding fingerprints for vector-space compatibility.
 * Exact string match wins; otherwise compare field-by-field with canonical
 * model ids so HF mirror prefixes (baai vs Xenova) do not force a re-embed.
 */
export function embeddingFingerprintsMatch(a: string, b: string): boolean {
  if (a === b) return true;

  const left = parseEmbeddingConfigFingerprint(a);
  const right = parseEmbeddingConfigFingerprint(b);
  if (!left || !right) return false;

  if (canonicalEmbeddingModelId(left[0]) !== canonicalEmbeddingModelId(right[0])) {
    return false;
  }

  for (let i = 1; i < 7; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}
