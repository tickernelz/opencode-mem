import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanupDreaming,
  runFixture,
  tempDirs,
  configUrl,
  loggerUrl,
  readyUrl,
  shardManagerUrl,
  connectionManagerUrl,
  vectorSearchUrl,
  vectorUtilsUrl,
  opencodeProviderUrl,
  dreamingLockUrl,
  dreamingServiceUrl,
  apiHandlersUrl,
  embeddingUrl,
} from "./dreaming-fixture.js";
afterEach(cleanupDreaming);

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
      // Neither row should reach the strict JSON parser in this fixture.
      { id: "singleton", container_tag: "other", vector_json: "not parsed" },
      { id: "pinned", container_tag: "other", is_pinned: 1, vector_json: "not parsed" },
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
