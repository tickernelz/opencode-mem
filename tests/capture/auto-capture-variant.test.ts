import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const autoCaptureUrl = new URL("../../src/capture/auto-capture.js", import.meta.url).href;
const clientUrl = new URL("../../src/memory/client.js", import.meta.url).href;
const configUrl = new URL("../../src/config.js", import.meta.url).href;
const tagsUrl = new URL("../../src/memory/tags.js", import.meta.url).href;
const promptManagerUrl = new URL(
  "../../src/profile/user-prompt/user-prompt-manager.js",
  import.meta.url
).href;
const loggerUrl = new URL("../../src/shared/logger.js", import.meta.url).href;
const languageUrl = new URL("../../src/shared/language-detector.js", import.meta.url).href;
const opencodeProviderLoaderUrl = new URL(
  "../../src/ai/opencode-provider-loader.js",
  import.meta.url
).href;

function runVariantScenario(opencodeModel: string, opencodeVariant?: string, update = false) {
  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-auto-capture-variant-"));
  tempDirs.push(dir);
  const scriptPath = join(dir, "scenario.mjs");

  const script = `
import { mock } from "bun:test";

const generateCalls = [];

const prompts = [
  {
    id: "prompt-1",
    sessionId: "session-1",
    messageId: "msg-1",
    projectPath: "/workspace",
    content: "First request",
    createdAt: 1,
    captured: false,
    claimed: false,
    capture_attempts: 0,
    // Recorded via chat.params so "inherit" resolves to this model.
    providerId: "newapi",
    modelId: "recorded-model",
  },
];

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    autoCaptureMaxRetries: 1,
    updateOnCaptureEnabled: ${update},
    updateOnCaptureMaxCandidates: 3,
    updateOnCaptureSimilarityThreshold: 0.8,
    memory: { defaultScope: "project" },
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureLanguage: "en",
    opencodeProvider: "newapi",
    opencodeModel: ${JSON.stringify(opencodeModel)},
    ${opencodeVariant === undefined ? "" : `opencodeVariant: ${JSON.stringify(opencodeVariant)},`}
    showAutoCaptureToasts: false,
    showErrorToasts: false,
  },
}));

mock.module(${JSON.stringify(clientUrl)}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: [] }),
    searchMemories: async () => ({ success: true, results: [{ id: "old", memory: "previous", similarity: 0.95 }] }),
    addMemory: async () => ({ success: true, id: "mem-variant" }),
    close() {},
  },
}));

mock.module(${JSON.stringify(tagsUrl)}, () => ({
  getTags: () => ({
    project: {
      tag: "opencode_project_test",
      displayName: "Test Project",
      userName: "Test User",
      userEmail: "test@example.com",
      projectPath: "/workspace",
      projectName: "workspace",
      gitRepoUrl: undefined,
    },
  }),
}));

mock.module(${JSON.stringify(promptManagerUrl)}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    getLastUncapturedPrompt: (sessionId) =>
      prompts.find((p) => p.sessionId === sessionId && !p.captured && !p.claimed) ?? null,
    getUncapturedPromptsForSession: (sessionId) =>
      prompts.filter((p) => p.sessionId === sessionId && !p.captured && !p.claimed),
    claimPrompt(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (!prompt || prompt.captured || prompt.claimed) return false;
      prompt.claimed = true;
      return true;
    },
    recordFailedAttempt() {},
    releaseClaim(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (prompt) prompt.claimed = false;
      return true;
    },
    linkMemoryToPrompt() {},
    markAsCaptured(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (prompt) {
        prompt.captured = true;
        prompt.claimed = false;
      }
    },
    deletePrompt(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (prompt) prompt.captured = true;
    },
  },
}));

mock.module(${JSON.stringify(loggerUrl)}, () => ({ log: () => {}, safeLog: () => {}, serializeError: (error) => ({ error: error instanceof Error ? error.message : String(error) }) }));
mock.module(${JSON.stringify(languageUrl)}, () => ({
  detectLanguage: () => "en",
  getLanguageName: () => "English",
}));
mock.module(${JSON.stringify(opencodeProviderLoaderUrl)}, () => ({
  loadOpencodeProvider: async () => ({
    ensureProviderConnected: async () => true,
    getV2Client: () => ({}),
    generateStructuredOutput: async (args) => {
      generateCalls.push({
        providerID: args.providerID,
        modelID: args.modelID,
        variant: args.variant,
        directory: args.directory,
      });
      if (generateCalls.length === 2) return { action: "add" };
      return { summary: "variant-summary", type: "discussion", tags: [] };
    },
  }),
}));

const { performAutoCapture } = await import(${JSON.stringify(autoCaptureUrl)});
await performAutoCapture(
  {
    client: {
      session: {
        messages: async () => ({
          data: [
            { info: { id: "msg-1", role: "user" }, parts: [{ type: "text", text: "First request" }] },
            { info: { id: "assistant-1", role: "assistant" }, parts: [{ type: "text", text: "First response" }] },
          ],
        }),
      },
      tui: { showToast: async () => ({}) },
    },
  },
  "session-1",
  "/workspace"
);

console.log(JSON.stringify({ generateCalls }));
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

describe("auto-capture model settings", () => {
  it("scopes both the summary and update decision to the capture directory", () => {
    const result = runVariantScenario("grok-4.7", undefined, true);
    expect(result.exitCode).toBe(0);
    expect(result.parsed?.generateCalls).toEqual([
      expect.objectContaining({ directory: "/workspace" }),
      expect.objectContaining({ directory: "/workspace" }),
    ]);
  });

  it("forwards CONFIG.opencodeVariant to the structured-output helper for a configured model", () => {
    const result = runVariantScenario("grok-4.7", "xhigh");

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.generateCalls).toHaveLength(1);
    expect(result.parsed?.generateCalls[0]).toEqual({
      directory: "/workspace",
      providerID: "newapi",
      modelID: "grok-4.7",
      variant: "xhigh",
    });
  });

  it("forwards opencodeVariant even when opencodeModel is inherit", () => {
    const result = runVariantScenario("inherit", "xhigh");

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.generateCalls).toHaveLength(1);
    expect(result.parsed?.generateCalls[0]).toEqual({
      directory: "/workspace",
      providerID: "newapi",
      modelID: "recorded-model",
      variant: "xhigh",
    });
  });

  it("omits variant when opencodeVariant is unset under inherit", () => {
    const result = runVariantScenario("inherit");

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.generateCalls).toHaveLength(1);
    expect(result.parsed?.generateCalls[0]).toEqual({
      directory: "/workspace",
      providerID: "newapi",
      modelID: "recorded-model",
      variant: undefined,
    });
  });
});
