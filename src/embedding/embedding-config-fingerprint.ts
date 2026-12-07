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
 * Hugging Face orgs that commonly host the same ONNX/weights mirror under a
 * different prefix. Compatibility requires *both* sides to use a mirror org
 * and the same known basename — a bare API model name must not collapse into
 * a local Xenova id that happens to share the basename.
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
 * Lowercased basenames of known Hugging Face (`org/name`) embedding models.
 * Kept here (not on `config.js`) so test `mock.module` stubs for CONFIG do not
 * break fingerprint imports. API-only names without `/` are excluded.
 */
const KNOWN_EMBEDDING_MODEL_BASENAMES: ReadonlySet<string> = new Set(
  [
    "nomic-embed-text-v1",
    "nomic-embed-text-v1-unsupervised",
    "nomic-embed-text-v1-ablated",
    "jina-embeddings-v2-base-en",
    "jina-embeddings-v2-base-zh",
    "jina-embeddings-v2-base-de",
    "jina-embeddings-v2-small-en",
    "all-minilm-l6-v2",
    "all-minilm-l12-v2",
    "all-mpnet-base-v2",
    "bge-base-en-v1.5",
    "bge-small-en-v1.5",
    "bge-m3",
    "gte-small",
    "gist-small-embedding-v0",
    "text-embedding-ada-002",
    "multilingual-e5-large",
    "multilingual-e5-base",
    "e5-large-v2",
    "qwen3-embedding-0.6b-onnx",
  ].map((id) => id.toLowerCase())
);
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

function splitHuggingFaceModelId(model: string): { org: string; basename: string } | null {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return null;
  const slash = normalized.indexOf("/");
  if (slash <= 0 || slash === normalized.length - 1) return null;
  return {
    org: normalized.slice(0, slash),
    basename: normalized.slice(slash + 1),
  };
}

/**
 * True when two embedding model ids refer to the same known HF mirror weights
 * (e.g. `baai/bge-m3` vs `Xenova/bge-m3`). Bare API names and unknown orgs stay
 * distinct even if the basename string overlaps.
 */
export function embeddingModelIdsCompatible(a: string, b: string): boolean {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (left === right) return true;

  const pa = splitHuggingFaceModelId(left);
  const pb = splitHuggingFaceModelId(right);
  if (!pa || !pb) return false;
  if (!EMBEDDING_MODEL_MIRROR_ORGS.has(pa.org) || !EMBEDDING_MODEL_MIRROR_ORGS.has(pb.org)) {
    return false;
  }
  if (pa.basename !== pb.basename) return false;
  return KNOWN_EMBEDDING_MODEL_BASENAMES.has(pa.basename);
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
 * Exact string match wins; otherwise compare field-by-field with mirror-aware
 * model ids so HF mirror prefixes (baai vs Xenova) do not force a re-embed.
 */
export function embeddingFingerprintsMatch(a: string, b: string): boolean {
  if (a === b) return true;

  const left = parseEmbeddingConfigFingerprint(a);
  const right = parseEmbeddingConfigFingerprint(b);
  if (!left || !right) return false;

  if (!embeddingModelIdsCompatible(left[0], right[0])) {
    return false;
  }

  for (let i = 1; i < 7; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}
