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

function runScenario() {
  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-auto-capture-"));
  tempDirs.push(dir);
  const scriptPath = join(dir, "scenario.mjs");

  const script = `
import { mock } from "bun:test";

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
  },
  {
    id: "prompt-2",
    sessionId: "session-1",
    messageId: "msg-2",
    projectPath: "/workspace",
    content: "Second request",
    createdAt: 2,
    captured: false,
    claimed: false,
    capture_attempts: 0,
  },
];
const addCalls = [];
const summaryPrompts = [];

function pendingForSession(sessionId) {
  return prompts
    .filter((prompt) => prompt.sessionId === sessionId && !prompt.captured && !prompt.claimed)
    .sort((a, b) => a.createdAt - b.createdAt);
}

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    autoCaptureMaxRetries: 1,
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureLanguage: "en",
    opencodeProvider: "openai",
    opencodeModel: "gpt-test",
    showAutoCaptureToasts: false,
    showErrorToasts: false,
  },
}));

mock.module(${JSON.stringify(clientUrl)}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: [] }),
    addMemory: async (content, _tag, metadata) => {
      addCalls.push({ content, metadata });
      return { success: true, id: \`mem-\${addCalls.length}\` };
    },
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
    getLastUncapturedPrompt(sessionId) {
      return [...pendingForSession(sessionId)].pop() ?? null;
    },
    getUncapturedPromptsForSession(sessionId) {
      return pendingForSession(sessionId);
    },
    claimPrompt(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (!prompt || prompt.captured || prompt.claimed) return false;
      prompt.claimed = true;
      return true;
    },
    recordFailedAttempt(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (prompt) prompt.capture_attempts += 1;
    },
    releaseClaim(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (!prompt || !prompt.claimed || prompt.captured) return false;
      prompt.claimed = false;
      return true;
    },
    linkMemoryToPrompt(id, memoryId) {
      const prompt = prompts.find((item) => item.id === id);
      if (prompt) prompt.linkedMemoryId = memoryId;
    },
    markAsCaptured(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (prompt) {
        prompt.captured = true;
        prompt.claimed = false;
      }
    },
    deletePrompt(id) {
      const prompt = prompts.find((item) => item.id === id);
      if (prompt) {
        prompt.captured = true;
        prompt.claimed = false;
        prompt.deleted = true;
      }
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
    generateStructuredOutput: async ({ userPrompt }) => {
      summaryPrompts.push(userPrompt);
      return {
        summary: userPrompt.includes("First request") ? "summary-first" : "summary-second",
        type: "discussion",
        tags: [],
      };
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
            { info: { id: "msg-2", role: "user" }, parts: [{ type: "text", text: "Second request" }] },
            { info: { id: "assistant-2", role: "assistant" }, parts: [{ type: "text", text: "Second response" }] },
          ],
        }),
      },
      tui: { showToast: async () => ({}) },
    },
  },
  "session-1",
  "/workspace"
);

console.log(
  JSON.stringify({
    addPromptIds: addCalls.map((call) => call.metadata.promptId),
    summaries: addCalls.map((call) => call.content),
    summaryPrompts,
  })
);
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

function runProviderFailureScenario() {
  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-auto-capture-error-"));
  tempDirs.push(dir);
  const scriptPath = join(dir, "scenario.mjs");

  const script = `
import { mock } from "bun:test";

const toasts = [];
let failedAttempts = 0;
let released = false;

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    autoCaptureMaxRetries: 1,
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureLanguage: "en",
    opencodeProvider: "opencode-go",
    opencodeModel: "deepseek-v4-flash",
    showAutoCaptureToasts: false,
    showErrorToasts: true,
  },
}));

mock.module(${JSON.stringify(clientUrl)}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: [] }),
    addMemory: async () => ({ success: true, id: "unexpected" }),
    close() {},
  },
}));

mock.module(${JSON.stringify(tagsUrl)}, () => ({
  getTags: () => ({
    project: {
      tag: "opencode_project_test",
      displayName: "Test Project",
      projectPath: "/workspace",
    },
  }),
}));

mock.module(${JSON.stringify(promptManagerUrl)}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    getUncapturedPromptsForSession: async () => [{
      id: "prompt-error",
      sessionId: "session-error",
      messageId: "msg-error",
      projectPath: "/workspace",
      content: "Implement the requested change",
      createdAt: 1,
      captured: false,
      capture_attempts: 0,
    }],
    claimPrompt: async () => true,
    recordFailedAttempt: async () => { failedAttempts += 1; },
    releaseClaim: async () => { released = true; return true; },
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
    generateStructuredOutput: async () => {
      throw new Error(
        "opencode-mem: opencode reported APIError: Thinking mode does not support this tool_choice"
      );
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
            { info: { id: "msg-error", role: "user" }, parts: [{ type: "text", text: "Implement the requested change" }] },
            { info: { id: "assistant-error", role: "assistant" }, parts: [{ type: "text", text: "Implemented it" }] },
          ],
        }),
      },
      tui: { showToast: async (toast) => { toasts.push(toast); return {}; } },
    },
  },
  "session-error",
  "/workspace"
);

console.log(JSON.stringify({ toasts, failedAttempts, released }));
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
    stderr,
    parsed: stdout ? JSON.parse(stdout) : null,
  };
}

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

describe("auto-capture idle processing", () => {
  it("captures all uncaptured prompts in a session in chronological response windows", () => {
    const result = runScenario();

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.addPromptIds).toEqual(["prompt-1", "prompt-2"]);
    expect(result.parsed?.summaries).toEqual(["summary-first", "summary-second"]);
    expect(result.parsed?.summaryPrompts[0]).toContain("First response");
    expect(result.parsed?.summaryPrompts[0]).not.toContain("Second response");
    expect(result.parsed?.summaryPrompts[1]).toContain("Second response");
  });

  it("preserves the opencode provider error when no manual fallback is configured", () => {
    const result = runProviderFailureScenario();

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.parsed?.failedAttempts).toBe(1);
    expect(result.parsed?.released).toBe(true);
    expect(result.parsed?.toasts).toHaveLength(1);
    const message = result.parsed?.toasts[0]?.body?.message ?? "";
    expect(message).toContain("Thinking mode does not support");
    expect(message).not.toContain("External API not configured");
  });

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
