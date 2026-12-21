import { CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { prepareOnnxruntimeForTransformers } from "./onnxruntime-resolve.js";
import { createRuntimeRequire } from "../shared/runtime-require.js";
import {
  getTransformersPackageSpecifier,
  resolveTransformersCjsEntry,
} from "./transformers-resolve.js";

const requireFromHere = createRuntimeRequire(import.meta);

// ONNX weight variants in descending precision, mirroring transformers.js
// DEFAULT_DTYPE_SUFFIX_MAPPING (utils/dtypes.js). fp32 has no filename suffix.
const ONNX_DTYPE_VARIANTS = [
  ["fp32", ""],
  ["fp16", "_fp16"],
  ["q8", "_quantized"],
  ["int8", "_int8"],
  ["uint8", "_uint8"],
  ["q4", "_q4"],
  ["q4f16", "_q4f16"],
  ["bnb4", "_bnb4"],
  ["q2", "_q2"],
  ["q2f16", "_q2f16"],
  ["q1", "_q1"],
  ["q1f16", "_q1f16"],
] as const;

/** Concrete dtype strings accepted by transformers.js `pipeline({ dtype })`. */
export type LocalOnnxDtype = (typeof ONNX_DTYPE_VARIANTS)[number][0] | "auto";

type DeclaredDtype =
  { kind: "string"; value: LocalOnnxDtype } | { kind: "object" } | { kind: "absent" };

function modelCacheRoot(model: string, cacheRoot?: string): string {
  return join(cacheRoot ?? join(CONFIG.storagePath, ".cache"), model);
}

/**
 * Read `transformers.js_config.dtype` from the cached config.json.
 * String declarations outrank the cache probe. Object (per-file) maps must not
 * be overridden — transformers.js resolves them after loading config. Absent or
 * malformed configs fall through to the cache probe.
 */
function readDeclaredDtype(model: string, cacheRoot?: string): DeclaredDtype {
  try {
    const parsed = JSON.parse(
      readFileSync(join(modelCacheRoot(model, cacheRoot), "config.json"), "utf-8")
    );
    const declared = parsed?.["transformers.js_config"]?.dtype;
    if (typeof declared === "string" && declared.trim()) {
      return { kind: "string", value: declared.trim() as LocalOnnxDtype };
    }
    if (declared && typeof declared === "object" && !Array.isArray(declared)) {
      return { kind: "object" };
    }
    return { kind: "absent" };
  } catch {
    return { kind: "absent" };
  }
}

/**
 * Resolve the dtype whose ONNX weights are already cached, so a quantized-only
 * repo is not asked for `model.onnx` (fp32). Returns undefined when nothing is
 * cached yet — transformers.js then falls back to its own defaults.
 */
function detectCachedDtype(model: string, cacheRoot?: string): LocalOnnxDtype | undefined {
  const onnxDir = join(modelCacheRoot(model, cacheRoot), "onnx");
  const hit = ONNX_DTYPE_VARIANTS.find(([, suffix]) =>
    existsSync(join(onnxDir, `model${suffix}.onnx`))
  );
  return hit?.[0];
}

/**
 * Resolve a concrete dtype to pass into transformers.js `pipeline()`, or
 * undefined to leave dtype selection to transformers.js defaults / config.
 *
 * @param model Hugging Face model id (cache subdirectory under `.cache`)
 * @param cacheRoot Optional override for `{storagePath}/.cache` (tests)
 */
export function resolveLocalOnnxDtype(
  model: string,
  cacheRoot?: string
): LocalOnnxDtype | undefined {
  const declared = readDeclaredDtype(model, cacheRoot);
  if (declared.kind === "string") return declared.value;
  // Per-file object maps: do not pass options.dtype — it would override config.
  if (declared.kind === "object") return undefined;
  return detectCachedDtype(model, cacheRoot);
}

type HfTransformers = typeof import("@huggingface/transformers");

let _transformers: {
  pipeline: HfTransformers["pipeline"];
  env: HfTransformers["env"];
} | null = null;

async function ensureTransformersLoaded(): Promise<NonNullable<typeof _transformers>> {
  if (_transformers !== null) return _transformers;
  // Pin onnxruntime-node (+ common) to our direct 1.31.1 stack before transformers
  // resolves them (#184 / #210 / #225 / #463). Load the CJS export so Module._resolveFilename
  // shim applies — the ESM entry's static import bypasses it under OpenCode nested installs.
  //
  // Critical ordering for OpenCode's Bun --compile host (#210 follow-up):
  // resolve the transformers absolute path BEFORE installOnnxruntimeResolveShim().
  // After the shim is installed, non-onnx Module._resolveFilename fallbacks fail with
  // `Cannot find module '@huggingface/transformers' from ''` even though the package
  // exists. Loading via the pre-resolved absolute path keeps the onnx pin shim active
  // for transformers' nested requires without needing a post-shim package resolve.
  //
  // #463: OpenCode nested npm/Bun cache layouts can make createRequire(packageName)
  // fail even when the package is on disk — fall back to Bun.resolveSync + node_modules walk.
  const transformersSpecifier = getTransformersPackageSpecifier();
  const meta = import.meta as ImportMeta & { path?: string; dirname?: string; dir?: string };
  const transformersEntry = resolveTransformersCjsEntry({
    requireFn: requireFromHere,
    specifier: transformersSpecifier,
    startPaths: [meta.url, meta.path, meta.dirname, meta.dir, process.cwd()],
  });

  prepareOnnxruntimeForTransformers();
  const mod = requireFromHere(transformersEntry) as HfTransformers;
  mod.env.allowLocalModels = true;
  mod.env.allowRemoteModels = true;
  mod.env.cacheDir = join(CONFIG.storagePath, ".cache");
  // Keep ONNX WASM single-threaded for Bun/Node runtimes without SharedArrayBuffer.
  try {
    (mod.env as any).backends.onnx.wasm.numThreads = 1;
  } catch (e) {
    log("Failed to set wasm.numThreads", { error: String(e) });
  }
  _transformers = mod;
  return _transformers!;
}

/**
 * Production transformers load path used by nested OpenCode install fixtures (#210).
 * Prefer this over a separately anchored createRequire() so empty-referrer hosts are covered.
 */
export async function loadLocalTransformersBackend(): Promise<NonNullable<typeof _transformers>> {
  return ensureTransformersLoaded();
}
