/**
 * Smoke (#525): after a normal install of the published tarball, pruning the
 * local embedding stack must leave Turso intact and keep the plugin loadable.
 *
 * Expects to run from a temp npm project that installed the opencode-mem tarball with:
 *   npm install --ignore-scripts <tarball>
 * then this script prunes HF/ORT and verifies the result.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const projectRoot = process.cwd();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const prunePaths = [
  join(projectRoot, "node_modules", "@huggingface", "transformers"),
  join(projectRoot, "node_modules", "onnxruntime-node"),
  join(projectRoot, "node_modules", "onnxruntime-web"),
];

for (const path of prunePaths) {
  rmSync(path, { recursive: true, force: true });
}

for (const path of prunePaths) {
  assert(!existsSync(join(path, "package.json")), `Expected pruned path absent: ${path}`);
}

// Turso platform binding must still be present (why --omit=optional alone is unsafe).
const tursoPlatformCandidates = [
  join(
    projectRoot,
    "node_modules",
    "@tursodatabase",
    `database-${process.platform}-${process.arch}`
  ),
  join(
    projectRoot,
    "node_modules",
    "@tursodatabase",
    `database-${process.platform}-${process.arch}-gnu`
  ),
  join(
    projectRoot,
    "node_modules",
    "@tursodatabase",
    `database-${process.platform}-${process.arch}-msvc`
  ),
  join(projectRoot, "node_modules", "@tursodatabase", "database-darwin-arm64"),
  join(projectRoot, "node_modules", "@tursodatabase", "database-darwin-universal"),
  join(projectRoot, "node_modules", "@tursodatabase", "database-linux-x64-gnu"),
  join(projectRoot, "node_modules", "@tursodatabase", "database-linux-arm64-gnu"),
  join(projectRoot, "node_modules", "@tursodatabase", "database-win32-x64-msvc"),
];
assert(
  tursoPlatformCandidates.some((path) => existsSync(join(path, "package.json"))),
  "Expected a Turso platform binding to remain after pruning the local embedding stack"
);

const pluginRoot = join(projectRoot, "node_modules", "opencode-mem");
const pluginPkgPath = join(pluginRoot, "package.json");
assert(existsSync(pluginPkgPath), `Missing installed package at ${pluginPkgPath}`);
const pluginEntry = join(pluginRoot, "dist", "plugin.js");
assert(existsSync(pluginEntry), `Missing plugin entry at ${pluginEntry}`);

const mod = await import(pathToFileURL(pluginEntry).href);
assert(mod && typeof mod === "object", "Plugin entry did not export a module object");

console.log(
  "prune local-embedding smoke ok: HF/ORT absent, Turso platform binding present, plugin entry loads"
);
