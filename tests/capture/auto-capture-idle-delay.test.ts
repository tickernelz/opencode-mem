import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
});

const indexUrl = new URL("../../src/index.js", import.meta.url).href;
const clientUrl = new URL("../../src/memory/client.js", import.meta.url).href;
const configUrl = new URL("../../src/config.js", import.meta.url).href;
const tagsUrl = new URL("../../src/memory/tags.js", import.meta.url).href;
const contextUrl = new URL("../../src/memory/context.js", import.meta.url).href;
const privacyUrl = new URL("../../src/memory/privacy.js", import.meta.url).href;
const autoCaptureUrl = new URL("../../src/capture/auto-capture.js", import.meta.url).href;
const learningUrl = new URL("../../src/profile/user-memory-learning.js", import.meta.url).href;
const cleanupUrl = new URL("../../src/memory/cleanup-service.js", import.meta.url).href;
const promptManagerUrl = new URL(
  "../../src/profile/user-prompt/user-prompt-manager.js",
  import.meta.url
).href;
const webServerUrl = new URL("../../src/server/web-server.js", import.meta.url).href;
const loggerUrl = new URL("../../src/shared/logger.js", import.meta.url).href;
const languageUrl = new URL("../../src/shared/language-detector.js", import.meta.url).href;
const tursoReadyUrl = new URL("../../src/storage/turso/ready.js", import.meta.url).href;

/** A step on the synthetic timeline of one scenario. */
type Step = { atMs: number; kind: "idle" } | { atMs: number; kind: "prompt"; text?: string };

/**
 * Drives the real plugin's idle auto-capture debounce in an isolated Bun process
 * (its module mocks must not leak into sibling test files) and reports which
 * background jobs actually ran after the scripted timeline.
 */
function runIdleDelayScenario(opts: {
  /** Value for CONFIG.autoCaptureIdleDelayMs; `undefined` omits the key. */
  idleDelayMs?: number;
  resetOnPrompt?: boolean;
  steps?: Step[];
  /** How long to keep the process alive after the last step. */
  settleMs?: number;
}) {
  const idleDelayMs = opts.idleDelayMs;
  const resetOnPrompt = opts.resetOnPrompt ?? false;
  const steps = opts.steps ?? [{ atMs: 0, kind: "idle" }];
  const settleMs = opts.settleMs ?? 400;

  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-idle-delay-"));
  tempDirs.push(dir);
  const scriptPath = join(dir, "scenario.mjs");

  const sortedSteps = [...steps].sort((a, b) => a.atMs - b.atMs);
  const timeline: string[] = [];
  let elapsed = 0;
  for (const step of sortedSteps) {
    timeline.push(`await new Promise((resolve) => setTimeout(resolve, ${step.atMs - elapsed}));`);
    elapsed = step.atMs;
    if (step.kind === "idle") {
      timeline.push(
        `await runtime.handleEvent({ event: { type: "session.execution.succeeded", properties: { sessionID: "user-session" } } });`
      );
    } else {
      timeline.push(
        `await runtime.memoryContext.capturePrompt({ sessionID: "user-session" }, ` +
          `{ message: { id: "msg-prompt-${step.atMs}" }, parts: [{ type: "text", text: ${JSON.stringify(
            step.text ?? "back to work"
          )} }] });`
      );
    }
  }

  const script = `
import { mock } from "bun:test";

const calls = [];

mock.module(${JSON.stringify(clientUrl)}, () => ({
  memoryClient: {
    warmup: async () => {},
    isReady: async () => true,
    close() {},
  },
}));

mock.module(${JSON.stringify(configUrl)}, () => ({
  CONFIG: {
    autoCaptureEnabled: true,
    ${idleDelayMs === undefined ? "" : `autoCaptureIdleDelayMs: ${idleDelayMs},`}
    autoCaptureIdleResetOnPrompt: ${resetOnPrompt},
    compaction: { enabled: false, memoryLimit: 10 },
    chatMessage: { enabled: false },
    webServerEnabled: false,
    storagePath: ${JSON.stringify(dir)},
    autoCaptureProviderStatus: { ready: true, issues: [] },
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
mock.module(${JSON.stringify(promptManagerUrl)}, () => ({ userPromptManager: { savePrompt() {} } }));
mock.module(${JSON.stringify(loggerUrl)}, () => ({ log: () => {}, safeLog: () => {}, serializeError: (error) => ({ error: error instanceof Error ? error.message : String(error) }) }));
mock.module(${JSON.stringify(languageUrl)}, () => ({ getLanguageName: () => "English" }));
// The web server only starts once the Turso readiness gate passes, and that
// gate is what decides whether an owner exists at all.
mock.module(${JSON.stringify(tursoReadyUrl)}, () => ({ ensureTursoReady: async () => {} }));
mock.module(${JSON.stringify(webServerUrl)}, () => ({
  startWebServer: async () => null,
  WebServer: class {},
}));
mock.module(${JSON.stringify(autoCaptureUrl)}, () => ({
  performAutoCapture: async () => { calls.push("capture"); },
  awaitCaptureDrain: async () => {},
}));
mock.module(${JSON.stringify(learningUrl)}, () => ({
  performUserProfileLearning: async () => { calls.push("learn"); },
}));
mock.module(${JSON.stringify(cleanupUrl)}, () => ({
  cleanupService: {
    shouldRunCleanup: async () => true,
    runCleanup: async () => { calls.push("cleanup"); },
  },
}));

const mockClient = {
  session: {
    get: async () => ({ data: { title: "regular work" } }),
    messages: async () => ({ data: [] }),
  },
  tui: { showToast: async () => ({}) },
};

const { startMemoryRuntime } = await import(${JSON.stringify(indexUrl)});
const runtime = await startMemoryRuntime({ directory: "/active-project", client: mockClient });

// Let the plugin's async bootstrap settle before the first step.
await new Promise((resolve) => setTimeout(resolve, 50));

${timeline.join("\n")}

await new Promise((resolve) => setTimeout(resolve, ${settleMs}));

console.log(JSON.stringify({ calls }));
`;

  writeFileSync(scriptPath, script);
  const result = Bun.spawnSync({
    cmd: [process.execPath, scriptPath],
    stdout: "pipe",
    stderr: "pipe",
  });

  const stdout = Buffer.from(result.stdout).toString("utf8").trim();
  return {
    exitCode: result.exitCode,
    stderr: Buffer.from(result.stderr).toString("utf8").trim(),
    calls: stdout ? (JSON.parse(stdout).calls as string[]) : null,
  };
}

describe("auto-capture idle delay (autoCaptureIdleDelayMs / autoCaptureIdleResetOnPrompt)", () => {
  it("runs the capture after the configured idle delay", () => {
    const result = runIdleDelayScenario({ idleDelayMs: 120 });

    expect([result.exitCode, result.stderr]).toEqual([0, ""]);
    expect(result.calls).toEqual(["capture", "learn"]);
  }, 30_000);

  it("keeps idle work out of the way until the delay elapses", () => {
    // Same idle event, but the process stops watching before the 300 ms delay:
    // an early report must show that nothing has run yet.
    const result = runIdleDelayScenario({
      idleDelayMs: 300,
      steps: [{ atMs: 0, kind: "idle" }],
      settleMs: 120,
    });

    expect([result.exitCode, result.stderr]).toEqual([0, ""]);
    expect(result.calls).toEqual([]);
  }, 30_000);

  it("collapses repeated idles of one session into a single capture", () => {
    const result = runIdleDelayScenario({
      idleDelayMs: 120,
      steps: [
        { atMs: 0, kind: "idle" },
        { atMs: 60, kind: "idle" },
      ],
    });

    expect([result.exitCode, result.stderr]).toEqual([0, ""]);
    expect(result.calls?.filter((call) => call === "capture")).toHaveLength(1);
  }, 30_000);

  it("drops the pending capture when the user returns, when opted in", () => {
    const result = runIdleDelayScenario({
      idleDelayMs: 120,
      resetOnPrompt: true,
      steps: [
        { atMs: 0, kind: "idle" },
        { atMs: 40, kind: "prompt" },
      ],
    });

    expect([result.exitCode, result.stderr]).toEqual([0, ""]);
    expect(result.calls).toEqual([]);
  }, 30_000);

  it("re-arms on the next idle after an opt-in drop", () => {
    const result = runIdleDelayScenario({
      idleDelayMs: 120,
      resetOnPrompt: true,
      steps: [
        { atMs: 0, kind: "idle" },
        { atMs: 40, kind: "prompt" },
        { atMs: 200, kind: "idle" },
      ],
    });

    expect([result.exitCode, result.stderr]).toEqual([0, ""]);
    expect(result.calls).toEqual(["capture", "learn"]);
  }, 30_000);

  it("captures after a prompt by default, keeping the existing behaviour", () => {
    const result = runIdleDelayScenario({
      idleDelayMs: 120,
      resetOnPrompt: false,
      steps: [
        { atMs: 0, kind: "idle" },
        { atMs: 40, kind: "prompt" },
      ],
    });

    expect([result.exitCode, result.stderr]).toEqual([0, ""]);
    expect(result.calls).toEqual(["capture", "learn"]);
  }, 30_000);
});
