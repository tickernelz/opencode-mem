import { readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MemPluginInput } from "../host/mem-host.js";
import { log } from "./logger.js";

type PackageJson = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
};

type UpdateResult =
  | { updated: true; name: string; current: string; latest: string }
  | { updated: false; error: "remove_failed"; name: string; current: string; latest: string }
  | { updated: false; skippedMajor: true; name: string; current: string; latest: string }
  | { updated: false };

const PACKAGE_NAME = "opencode-mem";

export function startAutoUpdate(ctx: MemPluginInput, enabled: boolean): void {
  if (!enabled) return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  void checkAutoUpdate(controller.signal)
    .then((result) => {
      if ("skippedMajor" in result && result.skippedMajor) {
        setTimeout(() => {
          void ctx.client.tui
            .showToast({
              body: {
                title: "opencode-mem major update available",
                message: `${result.latest} is available (you are on ${result.current}). Plugin auto-update stays on the same major — change the OpenCode plugin spec (for example opencode-mem@3) when you want that major.`,
                variant: "info",
                duration: 9000,
              },
            })
            .catch(() => {});
        }, 5000);
        return;
      }
      if (!result.updated) return;
      setTimeout(() => {
        void ctx.client.tui
          .showToast({
            body: {
              title: "opencode-mem update ready",
              message: `Updated ${result.name} from ${result.current} to ${result.latest}. Restart OpenCode to finish.`,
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
  updateRemoveDir?: (packageDir: string, name: string) => Promise<string | undefined>;
  removeDir?: (path: string) => Promise<void>;
};

export async function checkAutoUpdate(
  signal: AbortSignal,
  deps: AutoUpdateDeps = {}
): Promise<UpdateResult> {
  const findDir = deps.findPackageDir ?? findPackageDir;
  const fetchLatest = deps.fetchLatestVersion ?? fetchLatestVersion;
  const resolveRemoveDir = deps.updateRemoveDir ?? updateRemoveDir;
  const remove = deps.removeDir ?? ((path: string) => rm(path, { recursive: true, force: true }));

  const packageDir = await findDir(PACKAGE_NAME);
  if (!packageDir) return { updated: false };

  const pkg = await readPackageJson(join(packageDir, "package.json"));
  if (!pkg?.name || !pkg.version) return { updated: false };

  const latest = await fetchLatest(pkg.name, signal);
  if (!latest || !isVersionNewer(latest, pkg.version)) return { updated: false };

  // Never auto-cross majors (e.g. 3.x → 4.0). The host may still follow
  // opencode-mem@latest across majors; this gate only protects the plugin cache clear.
  if (!isSameMajor(latest, pkg.version)) {
    log("auto-update skipped major bump", { current: pkg.version, latest });
    return {
      updated: false,
      skippedMajor: true,
      name: pkg.name,
      current: pkg.version,
      latest,
    };
  }

  const removeDir = await resolveRemoveDir(packageDir, pkg.name);
  if (!removeDir) return { updated: false };

  try {
    await remove(removeDir);
  } catch {
    return {
      updated: false,
      error: "remove_failed",
      name: pkg.name,
      current: pkg.version,
      latest,
    };
  }

  return { updated: true, name: pkg.name, current: pkg.version, latest };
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

export async function updateRemoveDir(packageDir: string, name: string) {
  const packageParent = dirname(packageDir);
  const nodeModulesDir = basename(packageParent).startsWith("@")
    ? dirname(packageParent)
    : packageParent;
  if (basename(nodeModulesDir) !== "node_modules") return undefined;

  // Only trust OpenCode wrapper basenames like `opencode-mem@latest`.
  // Never fall back to package.json dependencies — that would delete a
  // project root when the plugin lives under project/node_modules.
  // OpenCode may nest installs under a timestamp dir:
  //   ~/.cache/opencode/npm/opencode-mem@latest/<ts>/node_modules/opencode-mem
  // Walk a few ancestors to find the `@latest` / range wrapper.
  let dir = dirname(nodeModulesDir);
  for (let depth = 0; depth < 4; depth++) {
    const spec = wrapperSpec(dir, name);
    if (spec && isAutoUpdatableSpec(spec)) return dir;

    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }

  return undefined;
}

function wrapperSpec(wrapperDir: string, name: string) {
  if (name.startsWith("@")) {
    const [scope, pkg] = name.split("/");
    if (!scope || !pkg || basename(dirname(wrapperDir)) !== scope) return undefined;
    const prefix = `${pkg}@`;
    const base = basename(wrapperDir);
    return base.startsWith(prefix) ? base.slice(prefix.length) : undefined;
  }

  const prefix = `${name}@`;
  const base = basename(wrapperDir);
  return base.startsWith(prefix) ? base.slice(prefix.length) : undefined;
}

export function isAutoUpdatableSpec(spec: string) {
  const value = spec.trim();
  if (!value) return false;
  if (value === "latest" || value === "*") return true;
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
