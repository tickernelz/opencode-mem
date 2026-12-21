export type EmbeddingPooling = "mean" | "cls" | "last_token";

export type EmbeddingModelPreset = {
  pooling: EmbeddingPooling;
  /**
   * When present (including `""`), used as the default query/document prefix
   * when the corresponding config key is unset. Omitting both uses Nomic
   * prefixes when `embeddingUseTaskPrefixes` is true (nomic models).
   */
  queryPrefix?: string;
  documentPrefix?: string;
};

const QWEN3_EMBEDDING_QUERY_PREFIX =
  "Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ";

/**
 * Known local embedding model presets (substring match on `embeddingModel`).
 * Explicit config keys always win over these defaults.
 */
export function getEmbeddingModelPreset(model: string): EmbeddingModelPreset | undefined {
  const id = model.toLowerCase();
  if (id.includes("bge-m3")) {
    return { pooling: "cls", queryPrefix: "", documentPrefix: "" };
  }
  if (id.includes("multilingual-e5") || id.includes("e5-")) {
    return { pooling: "mean", queryPrefix: "query: ", documentPrefix: "passage: " };
  }
  if (id.includes("qwen3-embedding")) {
    return {
      pooling: "last_token",
      queryPrefix: QWEN3_EMBEDDING_QUERY_PREFIX,
      documentPrefix: "",
    };
  }
  if (id.includes("jina-embeddings")) {
    return { pooling: "mean", queryPrefix: "", documentPrefix: "" };
  }
  if (id.includes("nomic-embed")) {
    return { pooling: "mean" };
  }
  return undefined;
}

export function normalizeEmbeddingPooling(value: unknown): EmbeddingPooling {
  if (value === "mean" || value === "cls" || value === "last_token") return value;
  throw new Error(
    `Invalid embeddingPooling config: ${String(value)} (expected "mean" | "cls" | "last_token")`
  );
}

/** Dtypes accepted by transformers.js `pipeline({ dtype })`. */
export const LOCAL_ONNX_DTYPES = [
  "auto",
  "fp32",
  "fp16",
  "q8",
  "int8",
  "uint8",
  "q4",
  "bnb4",
  "q4f16",
  "q2",
  "q2f16",
  "q1",
  "q1f16",
] as const;

export type LocalOnnxDtype = (typeof LOCAL_ONNX_DTYPES)[number];

export function normalizeEmbeddingDtype(value: unknown): LocalOnnxDtype | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new Error(`Invalid embeddingDtype config: ${String(value)}`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if ((LOCAL_ONNX_DTYPES as readonly string[]).includes(trimmed)) {
    return trimmed as LocalOnnxDtype;
  }
  throw new Error(
    `Invalid embeddingDtype config: ${trimmed} (expected one of ${LOCAL_ONNX_DTYPES.join(", ")})`
  );
}

export function normalizeEmbeddingIdleTimeoutMs(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid embeddingIdleTimeoutMs config: ${String(value)}`);
  }
  return value;
}

/** Known embedding model ids keyed for dimension lookup (HF id or API name). */
const EMBEDDING_MODEL_DIMENSIONS: Readonly<Record<string, number>> = {
  // Local Xenova models
  "Xenova/nomic-embed-text-v1": 768,
  "Xenova/nomic-embed-text-v1-unsupervised": 768,
  "Xenova/nomic-embed-text-v1-ablated": 768,
  "Xenova/jina-embeddings-v2-base-en": 768,
  "Xenova/jina-embeddings-v2-base-zh": 768,
  "Xenova/jina-embeddings-v2-base-de": 768,
  "Xenova/jina-embeddings-v2-small-en": 512,
  "Xenova/all-MiniLM-L6-v2": 384,
  "Xenova/all-MiniLM-L12-v2": 384,
  "Xenova/all-mpnet-base-v2": 768,
  "Xenova/bge-base-en-v1.5": 768,
  "Xenova/bge-small-en-v1.5": 384,
  "Xenova/bge-m3": 1024,
  "Xenova/gte-small": 384,
  "Xenova/GIST-small-Embedding-v0": 384,
  "Xenova/text-embedding-ada-002": 1536,

  // Other local / ONNX community models
  "intfloat/multilingual-e5-large": 1024,
  "intfloat/multilingual-e5-base": 768,
  "intfloat/e5-large-v2": 1024,
  "onnx-community/Qwen3-Embedding-0.6B-ONNX": 1024,

  // OpenAI API models
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,

  // Cohere API models
  "embed-english-v3.0": 1024,
  "embed-multilingual-v3.0": 1024,
  "embed-english-light-v3.0": 384,
  "embed-multilingual-light-v3.0": 384,

  // Google API models
  "text-embedding-004": 768,
  "text-multilingual-embedding-002": 768,

  // Voyage AI models
  "voyage-3": 1024,
  "voyage-3-lite": 512,
  "voyage-code-3": 1024,
};

export function getEmbeddingDimensions(model: string): number {
  return EMBEDDING_MODEL_DIMENSIONS[model] || 768;
}
