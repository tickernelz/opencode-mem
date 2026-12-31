import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkAutoUpdate,
  isAutoUpdatableSpec,
  isSameMajor,
  isVersionNewer,
  startAutoUpdate,
} from "../../src/shared/auto-update.js";

describe("auto-update helpers", () => {
  it("isVersionNewer compares semver versions", () => {
    expect(isVersionNewer("2.27.0", "2.26.0")).toBe(true);
    expect(isVersionNewer("2.26.0", "2.26.0")).toBe(false);
    expect(isVersionNewer("2.26.0", "2.27.0")).toBe(false);
    expect(isVersionNewer("2.26.0", "2.26.0-beta.1")).toBe(true);
    expect(isVersionNewer("2.26.1-beta.1", "2.26.0")).toBe(true);
    expect(isVersionNewer("2.26.0-beta.2", "2.26.0-beta.1")).toBe(true);
  });

  it("isSameMajor only matches within a major line", () => {
    expect(isSameMajor("2.45.0", "2.44.0")).toBe(true);
    expect(isSameMajor("2.44.1", "2.44.0")).toBe(true);
    expect(isSameMajor("3.0.0", "2.44.0")).toBe(false);
    expect(isSameMajor("3.0.0", "3.0.0-beta.1")).toBe(true);
    expect(isSameMajor("bogus", "2.44.0")).toBe(false);
  });

  it("isAutoUpdatableSpec allows latest and ranges", () => {
    expect(isAutoUpdatableSpec("latest")).toBe(true);
    expect(isAutoUpdatableSpec("*")).toBe(true);
    expect(isAutoUpdatableSpec("^2.26.0")).toBe(true);
    expect(isAutoUpdatableSpec("~2.26.0")).toBe(true);
    expect(isAutoUpdatableSpec(">=2.26.0")).toBe(true);
  });

  it("isAutoUpdatableSpec rejects pinned and non-registry specs", () => {
    expect(isAutoUpdatableSpec("2.26.0")).toBe(false);
    expect(isAutoUpdatableSpec("file:../opencode-mem")).toBe(false);
    expect(isAutoUpdatableSpec("github:user/repo")).toBe(false);
    expect(isAutoUpdatableSpec("")).toBe(false);
  });
});

describe("auto-update checkAutoUpdate", () => {
  it("skips missing packages", async () => {
    expect(
      await checkAutoUpdate(AbortSignal.timeout(1000), { findPackageDir: async () => undefined })
    ).toEqual({ available: false });
  });

  it.each([
    ["latest", "2.26.0", false],
    ["latest", "2.27.0", true],
    ["latest", "3.0.0", true],
    ["2", "2.27.0", true],
    ["2", "3.0.0", false],
    ["^2.26.0", "2.27.0", true],
    ["~2.26.0", "2.27.0", false],
    ["2.26.0", "2.27.0", false],
  ] as const)(
    "checks @%s against %s without modifying either generation",
    async (spec, latest, available) => {
      const root = await mkdtemp(join(tmpdir(), "mem-update-"));
      try {
        const wrapper = join(root, `opencode-mem@${spec}`);
        const install = (stamp: string) => join(wrapper, stamp, "node_modules", "opencode-mem");
        const current = "2.26.0";
        const active = install("1000");
        const next = install("2000");
        await writePackageJson(active, { name: "opencode-mem", version: current });
        await writePackageJson(next, { name: "opencode-mem", version: latest });
        let requests = 0;
        const check = () =>
          checkAutoUpdate(AbortSignal.timeout(1000), {
            findPackageDir: async () => active,
            fetchLatestVersion: async () => {
              requests++;
              return latest;
            },
          });
        for (const result of await Promise.all([check(), check()])) {
          expect(result).toEqual(
            available ? { available: true, current, latest } : { available: false }
          );
        }
        expect(requests).toBe(spec === current ? 0 : 2);
        for (const dir of [active, next]) {
          expect(await readFile(join(dir, "package.json"), "utf8")).toContain("opencode-mem");
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  );

  it("skips project installs before querying npm", async () => {
    const result = await checkAutoUpdate(AbortSignal.timeout(1000), {
      findPackageDir: async () => join("project", "node_modules", "opencode-mem"),
      fetchLatestVersion: async () => {
        throw new Error("unexpected registry request");
      },
    });
    expect(result).toEqual({ available: false });
  });

  it("startAutoUpdate does nothing when disabled", () => {
    expect(() =>
      startAutoUpdate({ client: { tui: { showToast: async () => undefined } } } as any, false)
    ).not.toThrow();
  });
});

async function writePackageJson(dir: string, data: Record<string, unknown>) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), `${JSON.stringify(data)}\n`, "utf-8");
}
