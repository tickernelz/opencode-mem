import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";

const PROJECT_HASH = "bbbbbbbbbbbbbbbb";
const PROJECT_TAG = `opencode_project_${PROJECT_HASH}`;
const CAPTURE_PATH = "/tmp/demo-app";

describe("tag labels", () => {
  let baseDir: string;

  async function setup() {
    baseDir = mkdtempSync(join(tmpdir(), "turso-tag-labels-"));

    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = baseDir;
    CONFIG.embeddingDimensions = 768;

    const { closeTursoAndInvalidateCaches } = await import("../../src/storage/turso/lifecycle.js");
    await closeTursoAndInvalidateCaches();

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const shard = await tursoShardManager.createShard("project", PROJECT_HASH, 0);
    const db = await tursoConnectionManager.getConnection(shard.dbPath);

    const vector = new Float32Array(768);
    vector[0] = 1;

    // Capture writes the project root into display_name, the reason the picker
    // showed a path in the first place.
    const insertMemory = async (id: string) => {
      await tursoVectorSearch.insertVector(db, {
        id,
        content: `memory ${id}`,
        vector,
        containerTag: PROJECT_TAG,
        displayName: CAPTURE_PATH,
        projectPath: CAPTURE_PATH,
        projectName: "demo-app",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    };

    await insertMemory("mem_project_1");

    return { insertMemory };
  }

  afterEach(async () => {
    await cleanupTursoTestDirectory(baseDir);
  });

  it("rejects a malformed container tag", async () => {
    await setup();
    const { handleSetTagLabel } = await import("../../src/server/api-handlers.js");

    const result = await handleSetTagLabel("not-a-tag", "Label");

    expect(result.success).toBe(false);
    expect(result.error).toContain("Invalid container tag");
  });

  it("rejects an empty or oversized label", async () => {
    await setup();
    const { handleSetTagLabel } = await import("../../src/server/api-handlers.js");

    const empty = await handleSetTagLabel(PROJECT_TAG, "   ");
    expect(empty.success).toBe(false);

    const tooLong = await handleSetTagLabel(PROJECT_TAG, "x".repeat(121));
    expect(tooLong.success).toBe(false);
    expect(tooLong.error).toContain("at most 120");
  });

  it("returns the label from handleListTags", async () => {
    await setup();
    const { handleListTags, handleSetTagLabel } = await import("../../src/server/api-handlers.js");

    const set = await handleSetTagLabel(PROJECT_TAG, "  Demo App  ");
    expect(set.success).toBe(true);
    expect(set.data?.displayName).toBe("Demo App");

    const tags = await handleListTags();
    expect(tags.data?.project.map((t) => t.tag)).toEqual([PROJECT_TAG]);
    expect(tags.data?.project[0]?.displayName).toBe("Demo App");
    // The captured path is still on the memory; the label must not rewrite it.
    expect(tags.data?.project[0]?.projectName).toBe("demo-app");
  });

  it("keeps the label after a later capture adds a row with the project path", async () => {
    const { insertMemory } = await setup();
    const { handleListTags, handleSetTagLabel } = await import("../../src/server/api-handlers.js");

    await handleSetTagLabel(PROJECT_TAG, "Demo App");
    await insertMemory("mem_project_2");

    const tags = await handleListTags();
    expect(tags.data?.project).toHaveLength(1);
    expect(tags.data?.project[0]?.displayName).toBe("Demo App");
  });
});
