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
  opencodeProviderUrl,
  dreamingServiceUrl,
} from "./dreaming-fixture.js";
afterEach(cleanupDreaming);

describe("dreaming provider fallback", () => {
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
});
