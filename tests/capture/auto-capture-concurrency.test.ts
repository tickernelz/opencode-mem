import { describe, expect, it } from "bun:test";
import { runChild, u } from "./capture-child.js";
/**
 * Auto-capture scheduling liveness: two independent finished sessions must
 * each get their capture consumed, without needing a future idle event.
 *
 * Drives the REAL plugin event handler and the REAL performAutoCapture in
 * isolated Bun children (module-mocked external boundaries only — config,
 * memory client, prompt manager, LLM loader), following the established
 * tests/profile-learning-idle.test.ts child-process pattern. Idle debounce
 * timers are captured and fired deterministically (no 10s wall sleeps).
 */

/** Common plugin-level mocks for scenarios that import the real index.ts. */
const PLUGIN_MOCKS = `
mock.module(${JSON.stringify(u("src/config.js"))}, () => ({
  CONFIG: {
    autoCaptureEnabled: true,
    compaction: { enabled: false },
    chatMessage: { enabled: false },
    webServerEnabled: false,
    storagePath: process.env.LANE_TEMP_DIR,
    autoCaptureProviderStatus: { ready: true, issues: [] },
  },
  initConfig: () => {}, isConfigured: () => true,
}));
mock.module(${JSON.stringify(u("src/memory/tags.js"))}, () => ({
  getTags: () => ({ project: { tag: "opencode_project_test", displayName: "T", userName: "U", userEmail: "u@example.com", projectPath: "/w", projectName: "w" } }),
}));
const captureSIDs = [];
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    savePrompt() {},
    async getUncapturedPromptsForSession(sid) { captureSIDs.push(sid + ":query"); return []; },
  },
}));
const { startMemoryRuntime } = await import(${JSON.stringify(u("src/index.js"))});
const titles = new Map();
const mockClient = {
  session: {
    get: async ({ path }) => ({ data: { title: titles.get(path.id) ?? "regular work" } }),
    messages: async () => ({ data: [] }),
  },
  tui: { showToast: async () => ({}) },
};
const runtime = await startMemoryRuntime({ directory: "/w", client: mockClient });
await settle();
const emitIdle = (sid, title) => {
  if (title) titles.set(sid, title);
  return runtime.handleEvent({ event: { type: "session.execution.succeeded", properties: { sessionID: sid } } });
};
`;

describe("auto-capture scheduling liveness (per-session timers + serial queue)", () => {
  it("A then B (same directory, before A's deadline): both sessions capture exactly once", () => {
    const r = runChild(`
${PLUGIN_MOCKS}

// Real index.ts event handler arming per-session timers. NOTE: index.ts calls
// the REAL performAutoCapture (auto-capture.js is not module-mocked here); its
// getUncapturedPromptsForSession is the instrumented prompt-manager above, and
// empty prompts => early return, which is the boundary this test asserts on:
// which session IDs the scheduler actually dispatches work for.
await emitIdle("sess-A");
await settle(20);
await emitIdle("sess-B");   // must NOT cancel A's pending timer anymore
await settle(20);

const armedCount = armed.length;
await fireIdleTimers();     // both sessions finished — no future idle events
await settle();

console.log(JSON.stringify({ captureSIDs, armedCount }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    const captureSIDs: string[] = r.parsed.captureSIDs;
    const queries = captureSIDs.filter((s) => s.endsWith(":query"));
    expect(queries.filter((s) => s.startsWith("sess-A"))).toHaveLength(1);
    expect(queries.filter((s) => s.startsWith("sess-B"))).toHaveLength(1);
    // two distinct sessions => two independent timers armed before flush
    expect(r.parsed.armedCount).toBe(2);
  }, 30_000);

  it("same session x3 rapid idles still debounce to exactly one capture", () => {
    const r = runChild(`
${PLUGIN_MOCKS}

for (let i = 0; i < 3; i++) {
  await emitIdle("sess-X");
  await settle(10);
}
const armedCount = armed.length;
await fireIdleTimers();
await settle();

console.log(JSON.stringify({ captureSIDs, armedCount }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    const captureSIDs: string[] = r.parsed.captureSIDs;
    const queries = captureSIDs.filter((s) => s.startsWith("sess-X:"));
    expect(queries).toHaveLength(1);
    expect(r.parsed.armedCount).toBe(1);
  }, 30_000);

  it("dispose clears all pending per-session timers; no capture fires afterwards", () => {
    const r = runChild(`
${PLUGIN_MOCKS}

await emitIdle("sess-A");
await settle(10);
await emitIdle("sess-B");
await settle(10);

const beforeDispose = armed.length;
await runtime.dispose();
const afterDispose = armed.length;
// nothing may dispatch even if we wait real time
await settle(80);

console.log(JSON.stringify({ captureSIDs, beforeDispose, afterDispose }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    expect(r.parsed.beforeDispose).toBe(2);
    expect(r.parsed.afterDispose).toBe(0);
    expect(r.parsed.captureSIDs).toHaveLength(0);
  }, 30_000);

  it("post-dispose late idle event does not arm a new timer (cleanedUp gate)", () => {
    const r = runChild(`
${PLUGIN_MOCKS}

await runtime.dispose();
await emitIdle("sess-LATE");
await settle(50);

console.log(JSON.stringify({ captureSIDs, armed: armed.length }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    // cleanedUp was set by dispose; the handler must not schedule new work.
    // (internal-capture check runs first, but a "regular work" title passes it;
    //  the guard we assert on is: no timer armed + no capture dispatched)
    expect(r.parsed.armed).toBe(0);
    expect(r.parsed.captureSIDs).toHaveLength(0);
  }, 30_000);
});
