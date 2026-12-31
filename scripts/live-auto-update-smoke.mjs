/**
 * Live smoke for auto-update helpers + checkAutoUpdate paths.
 * Run: bun scripts/live-auto-update-smoke.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = join(import.meta.dirname, "..");
const { isVersionNewer, isAutoUpdatableSpec, checkAutoUpdate, startAutoUpdate } = await import(
  join(root, "src/shared/auto-update.ts")
);

assert.equal(isVersionNewer("2.27.0", "2.26.0"), true);
assert.equal(isAutoUpdatableSpec("latest"), true);
assert.equal(isAutoUpdatableSpec("2.26.0"), false);
console.log("✔ helpers");

const wrapper = mkdtempSync(join(tmpdir(), "mem-au-"));
const wrapDir = join(wrapper, "opencode-mem@latest");
const pkgDir = join(wrapDir, "node_modules", "opencode-mem");
mkdirSync(pkgDir, { recursive: true });
writeFileSync(
  join(wrapDir, "package.json"),
  JSON.stringify({ dependencies: { "opencode-mem": "latest" } })
);
writeFileSync(
  join(pkgDir, "package.json"),
  JSON.stringify({ name: "opencode-mem", version: "2.26.0" })
);
const result = await checkAutoUpdate(AbortSignal.timeout(1000), {
  findPackageDir: async () => pkgDir,
  fetchLatestVersion: async () => "2.27.0",
});
assert.deepEqual(result, { available: true, current: "2.26.0", latest: "2.27.0" });
assert.equal((await import("node:fs")).existsSync(join(pkgDir, "package.json")), true);
rmSync(wrapper, { recursive: true, force: true });
console.log("✔ @latest wrapper preserved");

const project = mkdtempSync(join(tmpdir(), "mem-au-project-"));
const projectPkg = join(project, "node_modules", "opencode-mem");
mkdirSync(projectPkg, { recursive: true });
writeFileSync(
  join(project, "package.json"),
  JSON.stringify({ dependencies: { "opencode-mem": "^2.26.0" } })
);
writeFileSync(
  join(projectPkg, "package.json"),
  JSON.stringify({ name: "opencode-mem", version: "2.26.0" })
);
const projectAlive = await checkAutoUpdate(AbortSignal.timeout(1000), {
  findPackageDir: async () => projectPkg,
  fetchLatestVersion: async () => "2.27.0",
});
assert.equal(projectAlive.available, false);
assert.equal((await import("node:fs")).existsSync(join(project, "package.json")), true);
rmSync(project, { recursive: true, force: true });
console.log("✔ project node_modules + caret-dep is not deleted");

const missing = await checkAutoUpdate(AbortSignal.timeout(1000), {
  findPackageDir: async () => undefined,
});
assert.equal(missing.available, false);

const res = await fetch("https://registry.npmjs.org/opencode-mem/latest", {
  signal: AbortSignal.timeout(10_000),
});
assert.equal(res.ok, true);
const body = await res.json();
assert.ok(typeof body.version === "string");
console.log(`✔ npm latest opencode-mem@${body.version}`);

assert.doesNotThrow(() =>
  startAutoUpdate({ client: { tui: { showToast: async () => undefined } } }, false)
);
console.log("✔ startAutoUpdate disabled no-op");

console.log("\nLIVE AUTO-UPDATE SMOKE PASSED");
