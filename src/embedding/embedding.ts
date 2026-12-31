import { CONFIG } from "../config.js";
import { log, safeLog } from "../shared/logger.js";
import { join } from "node:path";
import { formatOnnxruntimeInitError } from "./onnxruntime-resolve.js";
import { resolveLocalOnnxDtype, loadLocalTransformersBackend } from "./embedding-local.js";
import { fetchRemoteEmbeddingWithRetry } from "./embedding-remote.js";
export * from "./embedding-local.js";
export * from "./embedding-remote.js";
import { EmbeddingSubprocessClient, shouldUseEmbeddingSubprocess } from "./embedding-subprocess.js";

const TIMEOUT_MS = 30000;
// OpenCode evaluates an install once per location. Match its Turso lease identity,
// but never reuse methods bound to another generation's lazy imports (#609).
const GLOBAL_EMBEDDING_KEY = Symbol.for(`opencode-mem.embedding.instance:${import.meta.url}`);
const MAX_CACHE_SIZE = 100;
export type EmbeddingTask = "document" | "query";

export type EmbedOptions = {
  task?: EmbeddingTask;
};

const NOMIC_TASK_PREFIXES: Record<EmbeddingTask, string> = {
  document: "search_document: ",
  query: "search_query: ",
};

export type EmbeddingTaskPrefixOptions = {
  useTaskPrefixes?: boolean;
  queryPrefix?: string;
  documentPrefix?: string;
};

/**
 * Resolve the prefix for a task: explicit/custom → Nomic (when enabled) → none.
 * Empty string means "no prefix" (disables Nomic fallback for that task).
 */
export function resolveEmbeddingTaskPrefix(
  task: EmbeddingTask,
  options: EmbeddingTaskPrefixOptions = {}
): string {
  const custom = task === "query" ? options.queryPrefix : options.documentPrefix;
  if (custom !== undefined) return custom;
  if (options.useTaskPrefixes) return NOMIC_TASK_PREFIXES[task];
  return "";
}

/**
 * Apply task prefixes when configured.
 * Cache keys and API/local inputs should use the returned string.
 *
 * Prefix options default from CONFIG (custom/preset prefixes + Nomic flag).
 */
export function applyEmbeddingTaskPrefix(
  text: string,
  options?: EmbedOptions,
  prefixOptsInput: EmbeddingTaskPrefixOptions = {
    useTaskPrefixes: CONFIG.embeddingUseTaskPrefixes,
    queryPrefix: CONFIG.embeddingQueryPrefix,
    documentPrefix: CONFIG.embeddingDocumentPrefix,
  }
): string {
  if (!options?.task) return text;

  const prefixOpts: EmbeddingTaskPrefixOptions = {
    useTaskPrefixes: prefixOptsInput.useTaskPrefixes ?? CONFIG.embeddingUseTaskPrefixes,
    queryPrefix: prefixOptsInput.queryPrefix ?? CONFIG.embeddingQueryPrefix,
    documentPrefix: prefixOptsInput.documentPrefix ?? CONFIG.embeddingDocumentPrefix,
  };

  const prefix = resolveEmbeddingTaskPrefix(options.task, prefixOpts);
  if (!prefix) return text;
  if (text.startsWith(prefix)) return text;
  return `${prefix}${text}`;
}

export {
  computeEmbeddingConfigFingerprint,
  embeddingFingerprintsMatch,
  embeddingModelIdsCompatible,
  EMBEDDING_CONFIG_FINGERPRINT_KEY,
  legacyEmbeddingConfigFingerprint,
  resolveStoredEmbeddingFingerprint,
  type EmbeddingConfigFingerprintParts,
} from "./embedding-config-fingerprint.js";

import { computeEmbeddingConfigFingerprint } from "./embedding-config-fingerprint.js";

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms)),
  ]);
}

export class EmbeddingService {
  private pipe: any = null;
  private subprocess: EmbeddingSubprocessClient | null = null;
  private initPromise: Promise<void> | null = null;
  public isWarmedUp: boolean = false;
  /** Set when warmup fails permanently; prevents "initializing forever" (#184). */
  public initError: string | null = null;
  private cache: Map<string, Float32Array> = new Map();
  private readonly pending = new Map<string, Promise<Float32Array>>();
  private cachedFingerprint: string | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = 0;
  /** Release requested while an embed held the pipeline; runs when it drains. */
  private pendingDispose: string | null = null;
  /** Bumped by dispose so a slow initialize cannot resurrect a released pipeline. */
  private generation = 0;
  /** Windows hosts keep local ONNX in a Node child (#518); elsewhere in-process. */
  private readonly useSubprocess = shouldUseEmbeddingSubprocess();

  static getInstance(): EmbeddingService {
    const host = globalThis as typeof globalThis & {
      [GLOBAL_EMBEDDING_KEY]?: WeakRef<EmbeddingService>;
    };
    const existing = host[GLOBAL_EMBEDDING_KEY]?.deref();
    if (existing) return existing;
    const service = new EmbeddingService();
    // The module export keeps the service alive while this install is loaded.
    host[GLOBAL_EMBEDDING_KEY] = new WeakRef(service);
    return service;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleDispose(): void {
    this.clearIdleTimer();
    // Remote embeddings hold no model in-process, so there is nothing to release.
    if ((CONFIG.embeddingApiUrl && CONFIG.embeddingApiKey) || !this.isWarmedUp) return;
    const ms = CONFIG.embeddingIdleTimeoutMs;
    if (!(ms > 0)) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.dispose("idle-timeout");
    }, ms);
    (this.idleTimer as any).unref?.();
  }

  /** Drop the local pipeline so its weights can be reclaimed; the next embed() re-warms it. */
  async dispose(reason: string = "dispose"): Promise<void> {
    this.clearIdleTimer();
    this.pending.clear();
    if (this.inFlight > 0) {
      // A running embed still holds the pipeline; release once it drains.
      this.pendingDispose = reason;
      return;
    }
    this.generation++;
    const pipe = this.pipe;
    this.pipe = null;
    const subprocess = this.subprocess;
    this.subprocess = null;
    this.isWarmedUp = false;
    this.initPromise = null;
    this.initError = null;
    // Windows/Bun: SIGKILL the child so ORT's NAPI finalizer never runs in-host (#518).
    if (subprocess) {
      subprocess.dispose(reason);
      safeLog("Embedding model released", {
        reason,
        model: CONFIG.embeddingModel,
        via: "subprocess",
      });
      return;
    }
    if (pipe?.dispose) {
      try {
        await pipe.dispose();
      } catch (error) {
        safeLog("Failed to dispose embedding pipeline", { error: String(error) });
      }
    }
    // Teardown path: a logger failure must not escape the idle timer or close().
    safeLog("Embedding model released", { reason, model: CONFIG.embeddingModel });
  }

  async warmup(progressCallback?: (progress: any) => void): Promise<void> {
    if (this.isWarmedUp) return;
    if (this.initError) throw new Error(this.initError);
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.initializeModel(progressCallback);
    return this.initPromise;
  }

  private async initializeModel(progressCallback?: (progress: any) => void): Promise<void> {
    const generation = this.generation;
    try {
      if (CONFIG.embeddingApiUrl && CONFIG.embeddingApiKey) {
        // Send a probe request to verify the API endpoint is actually reachable.
        // Uses a minimal embedding of "ping" to test the full request pipeline.
        // Retried on transient failure (#400): a single hung probe previously
        // burned the whole 30s budget and set the sticky initError.
        await fetchRemoteEmbeddingWithRetry(fetch, "ping");
        if (generation !== this.generation) return;
        this.isWarmedUp = true;
        this.initError = null;
        return;
      }

      // Local model path
      const dtype = CONFIG.embeddingDtype ?? resolveLocalOnnxDtype(CONFIG.embeddingModel);
      if (dtype) {
        log("Resolved local ONNX dtype for embedding warmup", {
          model: CONFIG.embeddingModel,
          dtype,
          source: CONFIG.embeddingDtype ? "config" : "auto",
        });
      }

      if (this.useSubprocess) {
        // Keep onnxruntime-node out of the OpenCode/Bun host on Windows (#518).
        void progressCallback;
        const client = new EmbeddingSubprocessClient();
        await client.warmup({
          model: CONFIG.embeddingModel,
          cacheDir: join(CONFIG.storagePath, ".cache"),
          pooling: CONFIG.embeddingPooling,
          ...(dtype ? { dtype } : {}),
        });
        if (generation !== this.generation) {
          client.dispose("stale-generation");
          return;
        }
        this.subprocess = client;
        this.isWarmedUp = true;
        this.initError = null;
        this.scheduleIdleDispose();
        log("Embedding model warmed up", {
          model: CONFIG.embeddingModel,
          pooling: CONFIG.embeddingPooling,
          dtype: dtype ?? null,
          via: "subprocess",
        });
        return;
      }

      const { pipeline } = await loadLocalTransformersBackend();
      const pipe = await pipeline("feature-extraction", CONFIG.embeddingModel, {
        ...(dtype ? { dtype } : {}),
        progress_callback: progressCallback,
      });
      if (generation !== this.generation) {
        // dispose() ran while the model was loading; keep nothing resident.
        await (pipe as any).dispose?.();
        return;
      }
      this.pipe = pipe;
      this.isWarmedUp = true;
      this.initError = null;
      this.scheduleIdleDispose();
      log("Embedding model warmed up", {
        model: CONFIG.embeddingModel,
        pooling: CONFIG.embeddingPooling,
        dtype: dtype ?? null,
      });
    } catch (error) {
      const rewritten = formatOnnxruntimeInitError(error);
      if (generation !== this.generation) throw rewritten;
      this.initPromise = null;
      this.initError = rewritten.message;
      log("Failed to initialize embedding model", { error: rewritten.message });
      throw rewritten;
    }
  }

  async embed(text: string, options?: EmbedOptions): Promise<Float32Array> {
    const fingerprint = JSON.stringify([
      computeEmbeddingConfigFingerprint(),
      CONFIG.embeddingApiUrl,
      Boolean(CONFIG.embeddingApiKey),
    ]);
    if (this.cachedFingerprint !== fingerprint) {
      this.clearCache();
      this.cachedFingerprint = fingerprint;
    }

    const input = applyEmbeddingTaskPrefix(text, options);

    const cached = this.cache.get(input);
    if (cached) return cached;

    const pending = this.pending.get(input);
    if (pending) return pending;

    const request = this.embedUncached(input);
    this.pending.set(input, request);
    try {
      const result = await request;
      // A clear, config change (even A → B → A), or dispose detaches old work.
      if (this.pending.get(input) === request) {
        if (this.cache.size >= MAX_CACHE_SIZE) {
          const firstKey = this.cache.keys().next().value;
          if (firstKey !== undefined) this.cache.delete(firstKey);
        }
        this.cache.set(input, result);
      }
      return result;
    } finally {
      if (this.pending.get(input) === request) this.pending.delete(input);
    }
  }

  private async embedUncached(input: string): Promise<Float32Array> {
    const {
      embeddingApiUrl: url,
      embeddingApiKey: apiKey,
      embeddingModel: model,
      embeddingPooling: pooling,
    } = CONFIG;
    if (!this.isWarmedUp) {
      const generation = this.generation;
      await this.warmup();
      if (generation !== this.generation) {
        throw new Error("Embedding model was released before the request ran");
      }
    }

    this.inFlight++;
    try {
      if (url && apiKey) {
        const data = await fetchRemoteEmbeddingWithRetry(fetch, input, { url, apiKey, model });
        return new Float32Array(data.data[0].embedding);
      }
      const subprocess = this.subprocess;
      if (subprocess) {
        try {
          return await subprocess.embed(input, pooling);
        } catch (error) {
          if (subprocess.isReady) throw error;
          // Only the first failure owns teardown. Siblings join its warmup,
          // including late failures after the replacement is already ready.
          if (this.subprocess === subprocess) {
            this.subprocess = null;
            this.isWarmedUp = false;
            this.initPromise = null;
            this.initError = null;
            subprocess.dispose("worker-exit");
          }
          await this.warmup();
          const restarted = this.subprocess;
          if (!restarted) throw error;
          return await restarted.embed(input, pooling);
        }
      }
      if (!this.pipe) throw new Error("Embedding model was released before the request ran");
      const output = await this.pipe(input, { pooling, normalize: true });
      return new Float32Array(output.data);
    } finally {
      this.inFlight--;
      if (this.pendingDispose && this.inFlight === 0) {
        const reason = this.pendingDispose;
        this.pendingDispose = null;
        void this.dispose(reason);
      } else if (this.inFlight === 0) {
        this.scheduleIdleDispose();
      }
    }
  }

  async embedWithTimeout(text: string, options?: EmbedOptions): Promise<Float32Array> {
    return withTimeout(this.embed(text, options), TIMEOUT_MS);
  }

  clearCache(): void {
    this.cache.clear();
    this.pending.clear();
  }
}

export const embeddingService = EmbeddingService.getInstance();
