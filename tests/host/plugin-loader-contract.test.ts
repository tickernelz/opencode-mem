/**
 * Root package entrypoint contract (OpenCode v2 only — no V1 server hook).
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

function readPackageJson(): Record<string, unknown> {
  const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf-8");
  return JSON.parse(raw) as Record<string, unknown>;
}

async function loadDistPlugin(): Promise<unknown> {
  const modUrl = new URL("../../dist/plugin.js", import.meta.url).href;
  return import(modUrl);
}

describe("OpenCode v2 root plugin entrypoint", () => {
  it("dist/plugin.js imports package.json with a JSON import attribute", () => {
    const source = readFileSync(new URL("../../dist/plugin.js", import.meta.url), "utf-8");

    expect(source).toMatch(
      /import\s+pkg\s+from\s+["']\.\.\/package\.json["']\s+with\s+\{\s*type:\s*["']json["']\s*\}/
    );
  });

  it("dist shard manager avoids CommonJS fs require in ESM output", () => {
    const source = readFileSync(
      new URL("../../dist/storage/turso/shard-manager.js", import.meta.url),
      "utf-8"
    );

    expect(source).not.toMatch(/require\s*\(\s*["']node:fs["']\s*\)/);
  });

  it('a "./server" export, when present, is the native v2 plugin entry', () => {
    // OpenCode 2.5 probes `<package>/server` before the root export. Under Bun a
    // missing subpath throws ResolveMessage without a Node error code, so the
    // probe's fallback list misses it and the whole location loads zero plugins
    // (anomalyco/opencode#48122). The export is therefore kept as a compat alias,
    // and it must stay the native entrypoint instead of reintroducing V1 surface.
    const pkg = readPackageJson();
    const exports = pkg["exports"] as Record<string, { import?: string }> | undefined;
    const server = exports?.["./server"];
    if (server) {
      expect(server.import).toBe("./dist/plugin.js");
    }
  });

  it("dist/plugin.js default export is a native v2 plugin object", async () => {
    const mod = (await loadDistPlugin()) as { default: unknown };
    expect(typeof mod.default).toBe("object");
  });

  it("dist/plugin.js default export has setup and id (no server)", async () => {
    const pkg = readPackageJson();
    const mod = (await loadDistPlugin()) as { default: Record<string, unknown> };

    expect(typeof mod.default?.setup).toBe("function");
    expect(typeof mod.default?.server).not.toBe("function");
    expect(typeof mod.default?.id).toBe("string");
    expect((mod.default.id as string).trim().length).toBeGreaterThan(0);
    expect(mod.default.id).toBe(pkg["name"]);
  });
});
