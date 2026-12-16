import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("keeps conflict, duplicate and description sessions in their originating projects", () => {
  // Isolate the provider mock and profile cache from the rest of the suite.
  const storagePath = mkdtempSync(join(tmpdir(), "profile-directory-"));
  try {
    const script = `
      import { mock } from "bun:test";
      import { CONFIG } from "./src/config.ts";
      Object.assign(CONFIG, { storagePath: ${JSON.stringify(storagePath)}, opencodeProvider: "test", opencodeModel: "model" });
      const calls = [];
      mock.module("./src/ai/opencode-provider-loader.ts", () => ({
        loadOpencodeProvider: async () => ({
          ensureProviderConnected: async () => true,
          getV2Client: () => ({}),
          generateStructuredOutput: async ({ directory, schema }) => {
            calls.push([Object.keys(schema.shape)[0], directory]);
            return { conflict: false, duplicate: false, description: "unchanged" };
          },
        }),
      }));
      const { userProfileManager: manager } = await import("./src/profile/user-profile/user-profile-manager.ts");
      const preferences = [
        { category: "style", description: "short explanations", centroid: [1, 0] },
        { category: "style", description: "concise examples", centroid: [0.8, 0.6] },
      ];
      await Promise.all([
        manager.mergeProfileData({ preferences, patterns: [], workflows: [] }, {}, undefined, "profile", "/project-a"),
        manager.evolveAndUpdate({ description: "unchanged", evidence: ["a", "b", "c", "d"] }, "preference", "profile", "/project-b"),
      ]);
      console.log(JSON.stringify(calls.sort()));
      process.exit(0);
    `;
    const result = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: join(import.meta.dir, "../.."),
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(JSON.parse(result.stdout.toString().trim().split("\n").at(-1)!)).toEqual([
      ["conflict", "/project-a"],
      ["description", "/project-b"],
      ["duplicate", "/project-a"],
    ]);
  } finally {
    rmSync(storagePath, { recursive: true, force: true });
  }
});
