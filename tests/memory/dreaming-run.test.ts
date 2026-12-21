import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { CONFIG } from "../../src/config.js";
import { embeddingService } from "../../src/embedding/embedding.js";
import { DreamingService } from "../../src/memory/dreaming-service.js";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";
import { tursoShardManager } from "../../src/storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../../src/storage/turso/vector-search.js";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("dreaming guarded writes", () => {
  async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "dream-writes-"));
    const { storagePath, embeddingDimensions } = CONFIG;
    Object.assign(CONFIG, { storagePath: dir, embeddingDimensions: 8 });
    const vector = new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]);
    const warmup = spyOn(embeddingService, "warmup").mockResolvedValue(undefined);
    const embed = spyOn(embeddingService, "embedWithTimeout").mockResolvedValue(vector);
    const retire = spyOn(tursoVectorSearch, "softDeleteVector");
    const cleanup = async () => {
      retire.mockRestore();
      embed.mockRestore();
      warmup.mockRestore();
      Object.assign(CONFIG, { storagePath, embeddingDimensions });
      await cleanupTursoTestDirectory(dir);
    };
    try {
      const shard = await tursoShardManager.createShard("project", "f1f2f3f4f5f67890", 0);
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const other = await tursoShardManager.createShard("project", "f1f2f3f4f5f67890", 1);
      const peer = await tursoConnectionManager.getConnection(other.dbPath);
      for (const id of ["A", "B", "C"]) {
        await tursoVectorSearch.insertVector(id === "B" ? peer : db, {
          id,
          content: id,
          vector,
          containerTag: "p",
          tags: "original",
          createdAt: 1,
          updatedAt: 2,
          metadata: JSON.stringify({ id, mergedFrom: ["prior"] }),
        });
      }
      const read = (id: string) =>
        tursoVectorSearch.getMemoryById(id === "B" ? peer : db, id, { includeDeleted: true });
      const apply = () =>
        new DreamingService()["applyDreamingAction"](
          "A",
          "merged",
          ["B", "C"],
          "mergedInto",
          "merge"
        );
      return { db, peer, embed, retire, read, apply, cleanup, vector };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  it("does not retire anything before metadata and both embeddings are ready", async () => {
    const { db, embed, retire, apply, cleanup, vector } = await fixture();
    try {
      embed.mockResolvedValueOnce(vector).mockRejectedValueOnce(new Error("tag embedding"));
      await expect(apply()).rejects.toThrow("tag embedding");
      expect(retire).not.toHaveBeenCalled();
      await db.run("UPDATE memories SET metadata = 'invalid' WHERE id = 'A'");
      await expect(apply()).rejects.toThrow();
      expect(retire).not.toHaveBeenCalled();
    } finally {
      await cleanup();
    }
  });

  it.each(["is_pinned = 1", "content = 'edited', updated_at = 3"])(
    "preserves concurrent keep changes: %s",
    async (change) => {
      const { db, embed, read, apply, cleanup, vector } = await fixture();
      try {
        const before = await read("B");
        embed.mockImplementationOnce(async () => {
          await db.run(`UPDATE memories SET ${change} WHERE id = 'A'`);
          return vector;
        });
        expect(await apply()).toEqual({ applied: false, softDeleted: 0 });
        expect(await read("A")).toMatchObject(
          change.startsWith("is_pinned") ? { is_pinned: 1, content: "A" } : { content: "edited" }
        );
        expect(await read("B")).toEqual(before);
        expect((await read("C"))?.deleted_at).toBeNull();
      } finally {
        await cleanup();
      }
    }
  );

  it("updates both vectors in place without replacing the keep row", async () => {
    const { db, embed, read, apply, cleanup } = await fixture();
    try {
      const vectors = () =>
        db.get(
          `SELECT rowid AS original_id, vector_extract(vector) AS body, vector_extract(tags_vector) AS labels
         FROM memories WHERE id = 'A'`
        );
      const before = await db.get("SELECT rowid AS original_id FROM memories WHERE id = 'A'");
      embed.mockResolvedValueOnce(new Float32Array([0, 1, 0, 0, 0, 0, 0, 0]));
      expect(await apply()).toEqual({ applied: true, softDeleted: 2 });
      const after = await vectors();
      expect(after?.original_id).toBe(before?.original_id);
      expect(JSON.parse(String(after?.body))).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
      expect(JSON.parse(String(after?.labels))).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
      expect(await read("A")).toMatchObject({ content: "merged", tags: "original", created_at: 1 });
    } finally {
      await cleanup();
    }
  });

  it("records only successful drops and preserves existing provenance", async () => {
    const { db, embed, read, apply, cleanup, vector } = await fixture();
    try {
      embed.mockImplementationOnce(async () => {
        await db.run("UPDATE memories SET content = 'edited', updated_at = 3 WHERE id = 'C'");
        return vector;
      });
      expect(await apply()).toEqual({ applied: true, softDeleted: 1 });
      const kept = await read("A");
      expect(kept?.content).toBe("merged");
      expect(JSON.parse(String(kept?.metadata)).mergedFrom).toEqual(["prior", "B"]);
      expect((await read("B"))?.deleted_at).not.toBeNull();
      expect(await read("C")).toMatchObject({ content: "edited", deleted_at: null });
    } finally {
      await cleanup();
    }
  });

  it("leaves keep untouched if every drop becomes pinned or inactive", async () => {
    const { db, peer, embed, read, apply, cleanup, vector } = await fixture();
    try {
      const before = await read("A");
      embed.mockImplementationOnce(async () => {
        await tursoVectorSearch.pinMemory(peer, "B");
        await db.run("UPDATE memories SET deleted_at = 42 WHERE id = 'C'");
        return vector;
      });
      expect(await apply()).toEqual({ applied: false, softDeleted: 0 });
      expect(await read("A")).toEqual(before);
      expect(await read("B")).toMatchObject({ is_pinned: 1, deleted_at: null });
      expect((await read("C"))?.deleted_at).toBe(42);
    } finally {
      await cleanup();
    }
  });

  it("compensates a previous shard when the next drop fails", async () => {
    const { retire, read, apply, cleanup } = await fixture();
    try {
      const before = await read("B");
      const original = retire.getMockImplementation();
      retire.mockImplementationOnce(original!).mockRejectedValueOnce(new Error("second drop"));
      await expect(apply()).rejects.toThrow("second drop");
      expect(await read("B")).toEqual(before);
      expect((await read("A"))?.content).toBe("A");
    } finally {
      await cleanup();
    }
  });

  it("does not overwrite a foreign trash edit when the keep write fails", async () => {
    const { db, peer, read, apply, cleanup } = await fixture();
    const run = db.run.bind(db);
    const writes = spyOn(db, "run").mockImplementation(async (sql, args) => {
      if (/SET\s+content\s*=/i.test(sql)) {
        await peer.run("UPDATE memories SET metadata = 'foreign' WHERE id = 'B'");
        throw new Error("keep write");
      }
      return run(sql, args);
    });
    try {
      const before = await read("C");
      await expect(apply()).rejects.toThrow("keep write");
      expect(await read("C")).toEqual(before);
      const changed = await read("B");
      expect(changed?.metadata).toBe("foreign");
      expect(changed?.deleted_at).not.toBeNull();
    } finally {
      writes.mockRestore();
      await cleanup();
    }
  });
});

const configUrl = new URL("../../src/config.js", import.meta.url).href;
const loggerUrl = new URL("../../src/shared/logger.js", import.meta.url).href;
const readyUrl = new URL("../../src/storage/turso/ready.js", import.meta.url).href;
const shardManagerUrl = new URL("../../src/storage/turso/shard-manager.js", import.meta.url).href;
const connectionManagerUrl = new URL(
  "../../src/storage/turso/connection-manager.js",
  import.meta.url
).href;
const vectorSearchUrl = new URL("../../src/storage/turso/vector-search.js", import.meta.url).href;
const vectorUtilsUrl = new URL("../../src/storage/turso/vector-utils.js", import.meta.url).href;
const opencodeProviderUrl = new URL("../../src/ai/opencode-provider.js", import.meta.url).href;
const dreamingLockUrl = new URL("../../src/memory/dreaming-lock.js", import.meta.url).href;
const dreamingServiceUrl = new URL("../../src/memory/dreaming-service.js", import.meta.url).href;
const apiHandlersUrl = new URL("../../src/server/api-handlers.js", import.meta.url).href;
const embeddingUrl = new URL("../../src/embedding/embedding.js", import.meta.url).href;

function runFixture(scriptBody: string): {
  exitCode: number;
  stdout: string;
  stderr: string;
  parsed: unknown;
} {
  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-dreaming-run-"));
  tempDirs.push(dir);
  const scriptPath = join(dir, "scenario.mjs");
  writeFileSync(scriptPath, scriptBody);
  const result = Bun.spawnSync({
    cmd: [process.execPath, scriptPath],
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = Buffer.from(result.stdout).toString("utf8").trim();
  const stderr = Buffer.from(result.stderr).toString("utf8").trim();
  return {
    exitCode: result.exitCode,
    stdout,
    stderr,
    parsed: stdout ? JSON.parse(stdout) : null,
  };
}

describe("dreaming run API mapping", () => {
  function apiMappingFixture(opts: {
    runError?: string;
    runResult?: Record<string, number>;
    dreamingEnabled?: boolean;
  }): string {
    const storageDir = mkdtempSync(join(tmpdir(), "dream-api-map-"));
    tempDirs.push(storageDir);
    const promptManagerUrl = new URL(
      "../../src/profile/user-prompt/user-prompt-manager.js",
      import.meta.url
    ).href;
    const enabled = opts.dreamingEnabled !== false;
    const runImpl = opts.runError
      ? `async () => { throw new Error(${JSON.stringify(opts.runError)}); }`
      : `async () => (${JSON.stringify(opts.runResult ?? { groupsConsidered: 0, groupsMerged: 0, groupsSkipped: 0, groupsFailed: 0, groupsFlagged: 0, memoriesSoftDeleted: 0 })})`;
    return `
import { mock } from "bun:test";
import { mkdirSync } from "node:fs";

const storagePath = ${JSON.stringify(storageDir)};
mkdirSync(storagePath, { recursive: true });

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: { storagePath, dreaming: { enabled: ${enabled} } },
}));
mock.module(${JSON.stringify(loggerUrl)}, () => ({
  log: () => {},
  safeLog: () => {},
  serializeError: (e) => ({ error: String(e) }),
}));
mock.module(${JSON.stringify(promptManagerUrl)}, () => ({
  userPromptManager: {},
}));
mock.module(${JSON.stringify(dreamingServiceUrl)}, () => ({
  dreamingService: {
    run: ${runImpl},
    getStatus: () => ({ isRunning: false, enabled: ${enabled} }),
  },
}));

const { handleRunDreaming } = await import(${JSON.stringify(apiHandlersUrl)});
const out = await handleRunDreaming();
console.log(JSON.stringify(out));
`;
  }

  it("maps concurrent runs to already_running", () => {
    const result = runFixture(apiMappingFixture({ runError: "Dreaming already running" }));
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.parsed).toEqual({ success: false, error: "already_running" });
  });

  it("maps missing provider to dreaming_provider_unavailable", () => {
    const result = runFixture(apiMappingFixture({ runError: "dreaming_provider_unavailable" }));
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.parsed).toEqual({ success: false, error: "dreaming_provider_unavailable" });
  });

  it("allows manual run when dreaming.enabled is false (issue #491)", () => {
    const result = runFixture(
      apiMappingFixture({
        dreamingEnabled: false,
        runResult: {
          groupsConsidered: 1,
          groupsMerged: 1,
          groupsSkipped: 0,
          groupsFailed: 0,
          groupsFlagged: 0,
          memoriesSoftDeleted: 1,
        },
      })
    );
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.parsed).toEqual({
      success: true,
      data: {
        groupsConsidered: 1,
        groupsMerged: 1,
        groupsSkipped: 0,
        groupsFailed: 0,
        groupsFlagged: 0,
        memoriesSoftDeleted: 1,
      },
    });
  });
});

describe("dreaming service groupsFailed", () => {
  it("counts LLM failures as groupsFailed not groupsSkipped", () => {
    const storageDir = mkdtempSync(join(tmpdir(), "dream-groups-failed-"));
    tempDirs.push(storageDir);
    const vecA = JSON.stringify([1, 0, 0, 0]);
    const vecB = JSON.stringify([0.99, 0.01, 0, 0]);
    const result = runFixture(`
import { mock } from "bun:test";
import { mkdirSync } from "node:fs";

const storagePath = ${JSON.stringify(storageDir)};
mkdirSync(storagePath, { recursive: true });

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    storagePath,
    opencodeProvider: "openai",
    opencodeModel: "gpt-test",
    dreaming: {
      enabled: true,
      maxGroupsPerRun: 5,
      relatedThreshold: 0.5,
      crossProject: false,
      trashRetentionDays: 30,
      intervalHours: 24,
    },
    memory: { defaultScope: "project" },
  },
}));

mock.module(${JSON.stringify(loggerUrl)}, () => ({
  log: () => {},
  safeLog: () => {},
  serializeError: (e) => ({ error: String(e) }),
}));

mock.module(${JSON.stringify(readyUrl)}, () => ({
  ensureTursoReady: async () => {},
}));

mock.module(${JSON.stringify(dreamingLockUrl)}, () => ({
  tryAcquireDreamingLock: () => () => {},
}));

mock.module(${JSON.stringify(embeddingUrl)}, () => ({
  embeddingService: {},
}));

mock.module(${JSON.stringify(shardManagerUrl)}, () => ({
  tursoShardManager: {
    getAllShards: async (kind) =>
      kind === "project" ? [{ id: "p1", dbPath: "/tmp/p1.db" }] : [],
  },
}));

mock.module(${JSON.stringify(connectionManagerUrl)}, () => ({
  tursoConnectionManager: {
    getConnection: async () => ({}),
  },
}));

mock.module(${JSON.stringify(vectorUtilsUrl)}, () => ({
  parseExtractedVector: (json) => {
    const arr = JSON.parse(String(json));
    return new Float32Array(arr);
  },
  formatTagsForEmbedding: (t) => t,
}));

mock.module(${JSON.stringify(vectorSearchUrl)}, () => ({
  tursoVectorSearch: {
    getAllMemoriesWithExtractedVectors: async () => [
      {
        id: "a",
        content: "alpha fact",
        container_tag: "proj_x",
        created_at: 1,
        is_pinned: 0,
        vector_json: ${JSON.stringify(vecA)},
      },
      {
        id: "b",
        content: "alpha fact again",
        container_tag: "proj_x",
        created_at: 2,
        is_pinned: 0,
        vector_json: ${JSON.stringify(vecB)},
      },
    ],
  },
}));

mock.module(${JSON.stringify(opencodeProviderUrl)}, () => ({
  getV2Client: () => ({ session: {} }),
  generateStructuredOutput: async () => {
    throw new Error("DEEPSEEK_API_KEY is not set");
  },
}));

const { DreamingService } = await import(${JSON.stringify(dreamingServiceUrl)});
const { existsSync, readFileSync } = await import("node:fs");
const { join } = await import("node:path");
const service = new DreamingService();
const out = await service.run();
const statePath = join(storagePath, "dreaming-state.json");
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
console.log(JSON.stringify({ out, state }));
`);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const parsed = result.parsed as {
      out: {
        groupsConsidered: number;
        groupsFailed: number;
        groupsSkipped: number;
        groupsMerged: number;
      };
      state: { lastRunAt: number } | null;
    };
    expect(parsed.out.groupsConsidered).toBeGreaterThanOrEqual(1);
    expect(parsed.out.groupsFailed).toBe(parsed.out.groupsConsidered);
    expect(parsed.out.groupsSkipped).toBe(0);
    expect(parsed.out.groupsMerged).toBe(0);
    // Total provider failure must not advance the idle schedule.
    expect(parsed.state).toBeNull();
  });

  it("falls back to external API when opencode returns empty structured output (issue #493)", () => {
    const storageDir = mkdtempSync(join(tmpdir(), "dream-fallback-"));
    tempDirs.push(storageDir);
    const factoryUrl = new URL("../../src/ai/ai-provider-factory.js", import.meta.url).href;
    const providerConfigUrl = new URL("../../src/ai/provider-config.js", import.meta.url).href;
    const result = runFixture(`
import { mock } from "bun:test";

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    storagePath: ${JSON.stringify(storageDir)},
    opencodeProvider: "deepseek",
    opencodeModel: "deepseek-flash",
    opencodeVariant: "low",
    memoryProvider: "openai-chat",
    memoryModel: "deepseek-flash",
    memoryApiUrl: "https://example.test/v1",
    autoCaptureProviderOrder: "opencode-first",
    dreaming: {
      enabled: true,
      maxGroupsPerRun: 5,
      relatedThreshold: 0.5,
      crossProject: false,
      trashRetentionDays: 30,
      intervalHours: 24,
    },
    memory: { defaultScope: "project" },
  },
}));
mock.module(${JSON.stringify(loggerUrl)}, () => ({
  log: () => {},
  safeLog: () => {},
  serializeError: (e) => ({ error: String(e) }),
}));

const calls = [];
mock.module(${JSON.stringify(opencodeProviderUrl)}, () => ({
  getV2Client: () => ({ session: {} }),
  generateStructuredOutput: async (opts) => {
    calls.push({ channel: "opencode", variant: opts.variant ?? null });
    throw new Error(
      "opencode-mem: opencode returned no structured output (info.structured_output/info.structured were empty)"
    );
  },
}));
mock.module(${JSON.stringify(providerConfigUrl)}, () => ({
  buildMemoryProviderConfig: () => ({ model: "deepseek-flash", apiUrl: "https://example.test/v1" }),
}));
mock.module(${JSON.stringify(factoryUrl)}, () => ({
  AIProviderFactory: {
    createProvider: () => ({
      executeToolCall: async () => {
        calls.push({ channel: "external" });
        return {
          success: true,
          data: { action: "keep", reason: "external ok" },
        };
      },
    }),
  },
}));

const { decideDreamingAction } = await import(${JSON.stringify(dreamingServiceUrl)});
const decision = await decideDreamingAction({
  representative: {
    id: "a",
    content: "alpha",
    containerTag: "proj",
    createdAt: 1,
    isPinned: false,
    scope: "project",
  },
  duplicates: [
    {
      id: "b",
      content: "alpha again",
      similarity: 0.95,
      isPinned: false,
      containerTag: "proj",
      createdAt: 2,
    },
  ],
});
console.log(JSON.stringify({ decision, calls }));
`);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const parsed = result.parsed as {
      decision: { action: string };
      calls: Array<{ channel: string; variant?: string | null }>;
    };
    expect(parsed.decision.action).toBe("keep");
    // Empty structured output → retry without variant, then external fallback.
    expect(parsed.calls).toEqual([
      { channel: "opencode", variant: "low" },
      { channel: "opencode", variant: null },
      { channel: "external" },
    ]);
  });

  it("retries without variant then succeeds without needing external (issue #493)", () => {
    const storageDir = mkdtempSync(join(tmpdir(), "dream-retry-"));
    tempDirs.push(storageDir);
    const result = runFixture(`
import { mock } from "bun:test";

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    storagePath: ${JSON.stringify(storageDir)},
    opencodeProvider: "deepseek",
    opencodeModel: "deepseek-flash",
    opencodeVariant: "low",
    memoryModel: "deepseek-flash",
    memoryApiUrl: "https://example.test/v1",
    memoryProvider: "openai-chat",
    autoCaptureProviderOrder: "opencode-first",
    dreaming: {
      enabled: true,
      maxGroupsPerRun: 5,
      relatedThreshold: 0.5,
      crossProject: false,
      trashRetentionDays: 30,
      intervalHours: 24,
    },
    memory: { defaultScope: "project" },
  },
}));
mock.module(${JSON.stringify(loggerUrl)}, () => ({
  log: () => {},
  safeLog: () => {},
  serializeError: (e) => ({ error: String(e) }),
}));

const calls = [];
mock.module(${JSON.stringify(opencodeProviderUrl)}, () => ({
  getV2Client: () => ({ session: {} }),
  generateStructuredOutput: async (opts) => {
    calls.push({ variant: opts.variant ?? null });
    if (opts.variant) {
      throw new Error(
        "opencode-mem: opencode returned no structured output (info.structured_output/info.structured were empty)"
      );
    }
    return { action: "keep", reason: "retry ok" };
  },
}));

const { decideDreamingAction } = await import(${JSON.stringify(dreamingServiceUrl)});
const decision = await decideDreamingAction({
  representative: {
    id: "a",
    content: "alpha",
    containerTag: "proj",
    createdAt: 1,
    isPinned: false,
    scope: "project",
  },
  duplicates: [
    {
      id: "b",
      content: "alpha again",
      similarity: 0.95,
      isPinned: false,
      containerTag: "proj",
      createdAt: 2,
    },
  ],
});
console.log(JSON.stringify({ decision, calls }));
`);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const parsed = result.parsed as {
      decision: { action: string };
      calls: Array<{ variant: string | null }>;
    };
    expect(parsed.decision.action).toBe("keep");
    expect(parsed.calls).toEqual([{ variant: "low" }, { variant: null }]);
  });

  it.each(["update", "flag"])(
    "skips unsafe %s after selection (empty drops or newly pinned rows)",
    (action) => {
      const storageDir = mkdtempSync(join(tmpdir(), "dream-empty-drop-"));
      tempDirs.push(storageDir);
      const vecA = JSON.stringify([1, 0, 0, 0]);
      const vecB = JSON.stringify([0.99, 0.01, 0, 0]);
      const vecC = JSON.stringify([0.98, 0.02, 0, 0]);
      const result = runFixture(`
import { mock } from "bun:test";
import { mkdirSync } from "node:fs";

const storagePath = ${JSON.stringify(storageDir)};
mkdirSync(storagePath, { recursive: true });

const softDeleteCalls = [];

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    storagePath,
    opencodeProvider: "openai",
    opencodeModel: "gpt-test",
    dreaming: {
      enabled: true,
      maxGroupsPerRun: 5,
      relatedThreshold: 0.5,
      crossProject: false,
      trashRetentionDays: 30,
      intervalHours: 24,
    },
    memory: { defaultScope: "project" },
  },
}));
mock.module(${JSON.stringify(loggerUrl)}, () => ({
  log: () => {},
  safeLog: () => {},
  serializeError: (e) => ({ error: String(e) }),
}));
mock.module(${JSON.stringify(readyUrl)}, () => ({
  ensureTursoReady: async () => {},
}));
mock.module(${JSON.stringify(dreamingLockUrl)}, () => ({
  tryAcquireDreamingLock: () => () => {},
}));
mock.module(${JSON.stringify(embeddingUrl)}, () => ({
  embeddingService: {
    warmup: async () => {},
    embedWithTimeout: async () => new Float32Array([1, 0, 0, 0]),
  },
}));
mock.module(${JSON.stringify(shardManagerUrl)}, () => ({
  tursoShardManager: {
    getAllShards: async (kind) =>
      kind === "project" ? [{ id: "p1", dbPath: "/tmp/p1.db" }] : [],
  },
}));
mock.module(${JSON.stringify(connectionManagerUrl)}, () => ({
  tursoConnectionManager: {
    getConnection: async () => ({}),
  },
}));
mock.module(${JSON.stringify(vectorUtilsUrl)}, () => ({
  parseExtractedVector: (json) => new Float32Array(JSON.parse(String(json))),
  formatTagsForEmbedding: (t) => t,
}));
mock.module(${JSON.stringify(vectorSearchUrl)}, () => ({
  tursoVectorSearch: {
    getAllMemoriesWithExtractedVectors: async () => [
      {
        id: "A",
        content: "schedule audit for Friday",
        container_tag: "proj_x",
        created_at: 1,
        is_pinned: 0,
        vector_json: ${JSON.stringify(vecA)},
      },
      {
        id: "B",
        content: "audit completed with findings",
        container_tag: "proj_x",
        created_at: 2,
        is_pinned: 0,
        vector_json: ${JSON.stringify(vecB)},
      },
      {
        id: "C",
        content: "audit follow-up notes",
        container_tag: "proj_x",
        created_at: 3,
        is_pinned: 0,
        vector_json: ${JSON.stringify(vecC)},
      },
    ],
    getMemoryById: async () => ({ is_pinned: ${action === "flag" ? 1 : 0} }),
    softDeleteVector: async (_db, id) => {
      softDeleteCalls.push(id);
      return true;
    },
    patchMemoryMetadata: async () => true,
  },
}));
mock.module(${JSON.stringify(opencodeProviderUrl)}, () => ({
  getV2Client: () => ({ session: {} }),
  generateStructuredOutput: async () => ({
    action: ${JSON.stringify(action)},
    keepId: "A",
    dropIds: [],
    content: "Audit completed; see B for the detailed findings.",
  }),
}));

const { DreamingService } = await import(${JSON.stringify(dreamingServiceUrl)});
const service = new DreamingService();
const out = await service.run();
console.log(JSON.stringify({ out, softDeleteCalls }));
`);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      const parsed = result.parsed as {
        out: {
          groupsConsidered: number;
          groupsMerged: number;
          groupsSkipped: number;
          memoriesSoftDeleted: number;
        };
        softDeleteCalls: string[];
      };
      expect(parsed.out.groupsConsidered).toBeGreaterThanOrEqual(1);
      expect(parsed.out.groupsMerged).toBe(0);
      expect(parsed.out.groupsSkipped).toBeGreaterThanOrEqual(1);
      expect(parsed.out.memoriesSoftDeleted).toBe(0);
      expect(parsed.softDeleteCalls).toEqual([]);
    }
  );

  it("throws when already running", () => {
    const storageDir = mkdtempSync(join(tmpdir(), "dream-busy-"));
    tempDirs.push(storageDir);
    const result = runFixture(`
import { mock } from "bun:test";
import { mkdirSync } from "node:fs";

const storagePath = ${JSON.stringify(storageDir)};
mkdirSync(storagePath, { recursive: true });

let releaseReady;
const readyGate = new Promise((resolve) => {
  releaseReady = resolve;
});

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    storagePath,
    opencodeProvider: "openai",
    opencodeModel: "gpt-test",
    dreaming: {
      enabled: true,
      maxGroupsPerRun: 5,
      relatedThreshold: 0.9,
      crossProject: false,
      trashRetentionDays: 30,
      intervalHours: 24,
    },
    memory: { defaultScope: "project" },
  },
}));
mock.module(${JSON.stringify(loggerUrl)}, () => ({ log: () => {}, safeLog: () => {}, serializeError: (e) => ({ error: String(e) }) }));
mock.module(${JSON.stringify(readyUrl)}, () => ({
  ensureTursoReady: () => readyGate,
}));
mock.module(${JSON.stringify(dreamingLockUrl)}, () => ({
  tryAcquireDreamingLock: () => () => {},
}));
mock.module(${JSON.stringify(embeddingUrl)}, () => ({ embeddingService: {} }));
mock.module(${JSON.stringify(shardManagerUrl)}, () => ({
  tursoShardManager: { getAllShards: async () => [] },
}));
mock.module(${JSON.stringify(connectionManagerUrl)}, () => ({
  tursoConnectionManager: { getConnection: async () => ({}) },
}));
mock.module(${JSON.stringify(vectorSearchUrl)}, () => ({
  tursoVectorSearch: { getAllMemoriesWithExtractedVectors: async () => [] },
}));
mock.module(${JSON.stringify(vectorUtilsUrl)}, () => ({
  parseExtractedVector: () => null,
  formatTagsForEmbedding: (t) => t,
}));
mock.module(${JSON.stringify(opencodeProviderUrl)}, () => ({
  getV2Client: () => null,
  generateStructuredOutput: async () => ({}),
}));

const { DreamingService } = await import(${JSON.stringify(dreamingServiceUrl)});
const service = new DreamingService();
const first = service.run();
await new Promise((r) => setTimeout(r, 20));
let secondError = null;
try {
  await service.run();
} catch (e) {
  secondError = e instanceof Error ? e.message : String(e);
}
releaseReady();
await first;
console.log(JSON.stringify({ secondError }));
`);
    expect(result.exitCode).toBe(0);
    expect((result.parsed as { secondError: string }).secondError).toBe("Dreaming already running");
  });
});
