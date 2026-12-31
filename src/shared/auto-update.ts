import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MemPluginInput } from "../host/mem-host.js";
import { log } from "./logger.js";

type PackageJson = {
  name?: string;
  version?: string;
};

type UpdateResult = { available: true; current: string; latest: string } | { available: false };

const PACKAGE_NAME = "opencode-mem";

export function startAutoUpdate(ctx: MemPluginInput, enabled: boolean): void {
  if (!enabled) return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  void checkAutoUpdate(controller.signal)
    .then((result) => {
      if (!result.available) return;
      const major = !isSameMajor(result.latest, result.current);
      log("Plugin update available", { current: result.current, latest: result.latest });
      setTimeout(() => {
        void ctx.client.tui
          .showToast({
            body: {
              title: major
                ? "opencode-mem major update available"
                : "opencode-mem update available",
              message: `opencode-mem ${result.latest} is available (installed: ${result.current}). Manage plugin updates in OpenCode.`,
              variant: "info",
              duration: 7000,
            },
          })
          .catch(() => {});
      }, 5000);
    })
    .catch((error) => {
      log("auto-update check failed", { error: String(error) });
    })
    .finally(() => clearTimeout(timeout));
}

export type AutoUpdateDeps = {
  findPackageDir?: (name: string) => Promise<string | undefined>;
  fetchLatestVersion?: (name: string, signal: AbortSignal) => Promise<string | undefined>;
};

// OpenCode owns the cache. Running services may still lazy-load any generation (#609).
export async function checkAutoUpdate(
  signal: AbortSignal,
  deps: AutoUpdateDeps = {}
): Promise<UpdateResult> {
  const packageDir = await (deps.findPackageDir ?? findPackageDir)(PACKAGE_NAME);
  if (!packageDir) return { available: false };
  const spec = installSpec(packageDir);
  if (!spec || !isAutoUpdatableSpec(spec)) return { available: false };

  const pkg = await readPackageJson(join(packageDir, "package.json"));
  if (pkg?.name !== PACKAGE_NAME || !pkg.version) return { available: false };
  const latest = await (deps.fetchLatestVersion ?? fetchLatestVersion)(PACKAGE_NAME, signal);
  if (!latest || !isVersionNewer(latest, pkg.version)) return { available: false };
  if (
    spec !== "latest" &&
    spec !== "*" &&
    (typeof Bun === "undefined" || !Bun.semver.satisfies(latest, spec))
  ) {
    return { available: false };
  }
  return { available: true, current: pkg.version, latest };
}

async function findPackageDir(name: string) {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const pkg = await readPackageJson(join(dir, "package.json"));
    if (pkg?.name === name) return dir;

    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function installSpec(packageDir: string): string | undefined {
  const modules = dirname(packageDir);
  if (basename(modules) !== "node_modules") return undefined;
  // OpenCode uses either a flat wrapper or a timestamped generation inside it.
  const parent = dirname(modules);
  const wrapper = basename(/^\d+$/.test(basename(parent)) ? dirname(parent) : parent);
  const prefix = `${PACKAGE_NAME}@`;
  return wrapper.startsWith(prefix) ? wrapper.slice(prefix.length) : undefined;
}

export function isAutoUpdatableSpec(spec: string) {
  const value = spec.trim();
  if (!value) return false;
  if (value === "latest" || value === "*") return true;
  if (/^\d+(?:\.\d+)?(?:\.[xX*])?$/.test(value)) return true;
  if (/^[~^]/.test(value)) return true;
  if (/^(?:>=|>|<=|<)/.test(value)) return true;
  if (/\s+(?:\|\||-|[<>=])\s+/.test(value)) return true;
  return false;
}

async function readPackageJson(path: string): Promise<PackageJson | undefined> {
  try {
    const data = JSON.parse(await readFile(path, "utf-8"));
    return data && typeof data === "object" ? (data as PackageJson) : undefined;
  } catch {
    return undefined;
  }
}

async function fetchLatestVersion(name: string, signal: AbortSignal) {
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      signal,
    });
    if (!response.ok) return undefined;
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") return undefined;
    const version = (data as { version?: unknown }).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

export function isVersionNewer(latest: string, current: string) {
  const next = parseVersion(latest);
  const prev = parseVersion(current);
  if (!next || !prev) return false;

  for (let i = 0; i < 3; i++) {
    if (next.parts[i] !== prev.parts[i]) return next.parts[i]! > prev.parts[i]!;
  }

  if (!next.pre.length && prev.pre.length) return true;
  if (next.pre.length && !prev.pre.length) return false;

  for (let i = 0; i < Math.max(next.pre.length, prev.pre.length); i++) {
    const a = next.pre[i];
    const b = prev.pre[i];
    if (a === undefined) return false;
    if (b === undefined) return true;
    if (a === b) continue;

    const aNumber = /^\d+$/.test(a) ? Number(a) : undefined;
    const bNumber = /^\d+$/.test(b) ? Number(b) : undefined;
    if (aNumber !== undefined && bNumber !== undefined) return aNumber > bNumber;
    if (aNumber !== undefined) return false;
    if (bNumber !== undefined) return true;
    return a > b;
  }

  return false;
}

/** True when both versions share the same major (2.44.0 and 2.45.0, not 2.x and 3.0). */
export function isSameMajor(latest: string, current: string) {
  const next = parseVersion(latest);
  const prev = parseVersion(current);
  if (!next || !prev) return false;
  return next.parts[0] === prev.parts[0];
}

function parseVersion(version: string) {
  const match = version.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.+)?$/);
  if (!match) return undefined;
  return {
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4]?.split(".") ?? [],
  };
}
