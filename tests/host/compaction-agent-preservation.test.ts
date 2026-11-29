import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSessionAgent, resolveSessionModel } from "../../src/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveSessionAgent (#236)", () => {
  it("prefers session.get().agent when available", async () => {
    const client = {
      session: {
        get: async () => ({ data: { agent: "orchestrator" } }),
        messages: async () => ({
          data: [{ info: { role: "user", agent: "build" } }],
        }),
      },
    };

    await expect(resolveSessionAgent(client, "ses-1")).resolves.toBe("orchestrator");
  });

  it("falls back to the latest user message agent", async () => {
    const client = {
      session: {
        get: async () => ({ data: {} }),
        messages: async () => ({
          data: [
            { info: { role: "user", agent: "build" } },
            { info: { role: "assistant", mode: "build" } },
            { info: { role: "user", agent: "my-orchestrator" } },
          ],
        }),
      },
    };

    await expect(resolveSessionAgent(client, "ses-1")).resolves.toBe("my-orchestrator");
  });

  it("uses assistant mode when no user agent is present", async () => {
    const client = {
      session: {
        get: async () => ({ data: {} }),
        messages: async () => ({
          data: [
            { info: { role: "assistant", mode: "build" } },
            { info: { role: "assistant", mode: "compaction", summary: true } },
          ],
        }),
      },
    };

    await expect(resolveSessionAgent(client, "ses-1")).resolves.toBe("build");
  });

  it("skips compaction summary messages", async () => {
    const client = {
      session: {
        get: async () => ({}),
        messages: async () => ({
          data: [
            { info: { role: "user", agent: "custom-agent" } },
            { info: { role: "assistant", mode: "compaction", summary: true } },
          ],
        }),
      },
    };

    await expect(resolveSessionAgent(client, "ses-1")).resolves.toBe("custom-agent");
  });
});

describe("resolveSessionModel", () => {
  it("returns the session's current model and variant", async () => {
    const client = {
      session: {
        get: async () => ({
          data: { model: { providerID: "deepseek", id: "deepseek-flash", variant: "max" } },
        }),
      },
    };

    await expect(resolveSessionModel(client, "ses-1")).resolves.toEqual({
      model: { providerID: "deepseek", modelID: "deepseek-flash" },
      variant: "max",
    });
  });

  it("omits the default variant", async () => {
    const client = {
      session: {
        get: async () => ({
          data: { model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "default" } },
        }),
      },
    };

    await expect(resolveSessionModel(client, "ses-1")).resolves.toEqual({
      model: { providerID: "anthropic", modelID: "claude-opus-5-5" },
    });
  });

  it("returns undefined when the session has no model or cannot be read", async () => {
    await expect(
      resolveSessionModel({ session: { get: async () => ({ data: {} }) } }, "ses-1")
    ).resolves.toBeUndefined();
    await expect(
      resolveSessionModel(
        {
          session: {
            get: async () => {
              throw new Error("boom");
            },
          },
        },
        "ses-1"
      )
    ).resolves.toBeUndefined();
    await expect(resolveSessionModel({}, "ses-1")).resolves.toBeUndefined();
  });
});

const indexUrl = new URL("../../src/index.js", import.meta.url).href;
const clientUrl = new URL("../../src/memory/client.js", import.meta.url).href;
const configUrl = new URL("../../src/config.js", import.meta.url).href;
const tagsUrl = new URL("../../src/memory/tags.js", import.meta.url).href;
const contextUrl = new URL("../../src/memory/context.js", import.meta.url).href;
const privacyUrl = new URL("../../src/memory/privacy.js", import.meta.url).href;
const autoCaptureUrl = new URL("../../src/capture/auto-capture.js", import.meta.url).href;
const learningUrl = new URL("../../src/profile/user-memory-learning.js", import.meta.url).href;
const promptManagerUrl = new URL(
  "../../src/profile/user-prompt/user-prompt-manager.js",
  import.meta.url
).href;
const webServerUrl = new URL("../../src/server/web-server.js", import.meta.url).href;
const loggerUrl = new URL("../../src/shared/logger.js", import.meta.url).href;
const languageUrl = new URL("../../src/shared/language-detector.js", import.meta.url).href;

function runCompactionScenario(opts: {
  memories: Array<{ memory: string; tags?: string[] }>;
  messages: Array<{ info: Record<string, unknown> }>;
  sessionAgent?: string;
  sessionModel?: Record<string, unknown>;
  compactionEnabled?: boolean;
}) {
  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-compaction-agent-"));
  tempDirs.push(dir);
  const scriptPath = join(dir, "scenario.mjs");

  const script = `
import { mock } from "bun:test";

const promptCalls = [];

mock.module(${JSON.stringify(clientUrl)}, () => ({
  memoryClient: {
    warmup: async () => {},
    isReady: async () => true,
    searchMemoriesBySessionID: async () => ({
      success: true,
      results: ${JSON.stringify(opts.memories)},
      total: ${opts.memories.length},
    }),
    close() {},
  },
}));

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    compaction: { enabled: ${opts.compactionEnabled !== false}, memoryLimit: 10 },
    autoCaptureEnabled: false,
  },
  initConfig: () => {},
  isConfigured: () => true,
}));

mock.module(${JSON.stringify(tagsUrl)}, () => ({
  getTags: () => ({ project: { tag: "project-tag" }, user: { userEmail: "u@example.com" } }),
}));
mock.module(${JSON.stringify(contextUrl)}, () => ({ formatContextForPrompt: () => "" }));
mock.module(${JSON.stringify(privacyUrl)}, () => ({
  stripPrivateContent: (value) => value,
  sanitizeMemoryContent: (value) => value,
  sanitizeMemoryField: (_key, value) => value,
  isFullyPrivate: () => false,
}));
mock.module(${JSON.stringify(autoCaptureUrl)}, () => ({
  performAutoCapture: async () => {},
  awaitCaptureDrain: async () => {},
}));
mock.module(${JSON.stringify(learningUrl)}, () => ({ performUserProfileLearning: async () => {} }));
mock.module(${JSON.stringify(promptManagerUrl)}, () => ({ userPromptManager: { savePrompt() {} } }));
mock.module(${JSON.stringify(webServerUrl)}, () => ({
  startWebServer: async () => null,
  WebServer: class {},
}));
mock.module(${JSON.stringify(loggerUrl)}, () => ({ log: () => {}, safeLog: () => {}, serializeError: (error) => ({ error: error instanceof Error ? error.message : String(error) }) }));
mock.module(${JSON.stringify(languageUrl)}, () => ({ getLanguageName: () => "English" }));

const mockClient = {
  session: {
    get: async () => ({
      data: ${JSON.stringify({ agent: opts.sessionAgent, model: opts.sessionModel })},
    }),
    messages: async () => ({ data: ${JSON.stringify(opts.messages)} }),
    prompt: async (args) => {
      promptCalls.push(args);
      return {};
    },
  },
  tui: { showToast: async () => ({}) },
};

const { startMemoryRuntime } = await import(${JSON.stringify(indexUrl)});
const runtime = await startMemoryRuntime({ directory: "/workspace", client: mockClient });
await runtime.handleEvent({
  event: { type: "session.compaction.ended", properties: { sessionID: "ses-1" } },
});

console.log(JSON.stringify({ promptCalls }));
`;

  writeFileSync(scriptPath, script);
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

describe("session.compacted agent preservation (#236)", () => {
  it("passes the resolved custom agent to session.prompt", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      memories: [{ memory: "remember this", tags: ["t1"] }],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.promptCalls).toHaveLength(1);
    expect(result.parsed?.promptCalls[0]?.body?.agent).toBe("my-orchestrator");
    expect(result.parsed?.promptCalls[0]?.body?.noReply).toBe(true);
  });

  it("marks the injected part as synthetic so it is not echoed into the transcript (follow-up to #239)", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      memories: [{ memory: "remember this", tags: ["t1"] }],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.promptCalls).toHaveLength(1);
    expect(result.parsed?.promptCalls[0]?.body?.parts?.[0]?.synthetic).toBe(true);
  });

  it("does not duplicate the Tags line when the stored memory already embeds one (regression from #131)", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      memories: [
        {
          memory: "We chose libSQL over sqlite3.\n\nTags: architecture, decision",
          tags: ["architecture", "decision"],
        },
      ],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    const text = result.parsed?.promptCalls[0]?.body?.parts?.[0]?.text ?? "";
    expect(text).toContain("We chose libSQL over sqlite3.");
    const tagsLines = text.match(/^Tags: .*/gm) ?? [];
    expect(tagsLines).toEqual(["Tags: architecture, decision"]);
  });

  it("still appends a single Tags line when the memory body has no embedded footer", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      memories: [{ memory: "Plain memory body without footer.", tags: ["decision"] }],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    const text = result.parsed?.promptCalls[0]?.body?.parts?.[0]?.text ?? "";
    const tagsLines = text.match(/^Tags: .*/gm) ?? [];
    expect(tagsLines).toEqual(["Tags: decision"]);
  });

  it("preserves a trailing Tags: line that does not match the structured tags", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      memories: [
        {
          memory: "Imported note from the API.\n\nTags: user-authored evidence",
          tags: ["canonical"],
        },
      ],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    const text = result.parsed?.promptCalls[0]?.body?.parts?.[0]?.text ?? "";
    expect(text).toContain("Imported note from the API.");
    const tagsLines = text.match(/^Tags: .*/gm) ?? [];
    expect(tagsLines).toEqual(["Tags: user-authored evidence", "Tags: canonical"]);
  });

  it("does not call session.prompt when there are no memories", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      memories: [],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.parsed?.promptCalls).toEqual([]);
  });

  it("does not inject memories when the active agent cannot be resolved", () => {
    const result = runCompactionScenario({
      memories: [{ memory: "remember this" }],
      messages: [{ info: { role: "assistant", mode: "compaction", summary: true } }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.parsed?.promptCalls).toEqual([]);
  });

  it("does nothing when compaction is disabled", () => {
    const result = runCompactionScenario({
      compactionEnabled: false,
      sessionAgent: "my-orchestrator",
      memories: [{ memory: "remember this" }],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.parsed?.promptCalls).toEqual([]);
  });
});

describe("session.compacted model preservation", () => {
  it("passes the session's current model and variant to session.prompt", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      sessionModel: { providerID: "deepseek", id: "deepseek-flash", variant: "max" },
      memories: [{ memory: "remember this", tags: ["t1"] }],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.promptCalls).toHaveLength(1);
    expect(result.parsed?.promptCalls[0]?.body?.model).toEqual({
      providerID: "deepseek",
      modelID: "deepseek-flash",
    });
    expect(result.parsed?.promptCalls[0]?.body?.variant).toBe("max");
  });

  it("leaves model unset when the session has no current model", () => {
    const result = runCompactionScenario({
      sessionAgent: "my-orchestrator",
      memories: [{ memory: "remember this", tags: ["t1"] }],
      messages: [{ info: { role: "user", agent: "my-orchestrator" } }],
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.promptCalls).toHaveLength(1);
    expect(result.parsed?.promptCalls[0]?.body?.model).toBeUndefined();
    expect(result.parsed?.promptCalls[0]?.body?.variant).toBeUndefined();
  });
});
