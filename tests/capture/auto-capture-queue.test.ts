import { describe, expect, it } from "bun:test";
import { runChild, u } from "./capture-child.js";
describe("auto-capture serial queue (real performAutoCapture)", () => {
  it("A's LLM paused: B enqueues behind it, then runs automatically after A releases (no second idle for B)", () => {
    const r = runChild(`
mock.module(${JSON.stringify(u("src/config.js"))}, () => ({
  CONFIG: {
    autoCaptureMaxRetries: 1,
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureLanguage: "en",
    opencodeProvider: "openai", opencodeModel: "gpt-test",
    showAutoCaptureToasts: false, showErrorToasts: false,
  },
}));

// in-memory prompt rows — the only stateful fake boundary
const prompts = [
  { id: "pA", sessionId: "sess-A", messageId: "msg-A1", projectPath: "/w", content: "Fix login bug", createdAt: 1, captured: false, claimed: false, capture_attempts: 0 },
  { id: "pB", sessionId: "sess-B", messageId: "msg-B1", projectPath: "/w", content: "Add export API", createdAt: 2, captured: false, claimed: false, capture_attempts: 0 },
];
const counts = { query: {}, claim: {}, llm: {}, capture: {} };
const bump = (m, k) => { m[k] = (m[k] ?? 0) + 1; };
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    async getUncapturedPromptsForSession(sid) { bump(counts.query, sid); return prompts.filter((p) => p.sessionId === sid && !p.captured && !p.claimed); },
    async claimPrompt(id) { const p = prompts.find((x) => x.id === id); if (!p || p.captured || p.claimed) return false; p.claimed = true; bump(counts.claim, p.sessionId); return true; },
    async recordFailedAttempt(id) { const p = prompts.find((x) => x.id === id); if (p) p.capture_attempts += 1; },
    async releaseClaim(id) { const p = prompts.find((x) => x.id === id); if (p && p.claimed && !p.captured) { p.claimed = false; return true; } return false; },
    async linkMemoryToPrompt(id, memId) { const p = prompts.find((x) => x.id === id); if (p) p.linked = memId; },
    async markAsCaptured(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
    async deletePrompt(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
  },
}));
mock.module(${JSON.stringify(u("src/memory/client.js"))}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: [] }),
    addMemory: async (_c, _t, metadata) => { bump(counts.capture, metadata.sessionID); return { success: true, id: "mem-" + metadata.promptId }; },
    close() {},
  },
}));
mock.module(${JSON.stringify(u("src/memory/tags.js"))}, () => ({
  getTags: () => ({ project: { tag: "opencode_project_test", displayName: "T", userName: "U", userEmail: "u@example.com", projectPath: "/w", projectName: "w" } }),
}));

let releaseA;
const gateA = new Promise((res) => { releaseA = res; });
// Resolves when A's LLM call has actually been entered (and is parked on the
// gate). Waiting on this instead of a fixed wall-clock settle keeps the
// duringBlock snapshot deterministic on slow runners (Windows CI: query+claim
// had completed within 30ms but the LLM entry had not).
let llmEnteredResolve;
const llmEntered = new Promise((res) => { llmEnteredResolve = res; });
const llmOrder = [];
mock.module(${JSON.stringify(u("src/ai/opencode-provider-loader.js"))}, () => ({
  loadOpencodeProvider: async () => ({
    ensureProviderConnected: async () => true,
    getV2Client: () => ({}),
    generateStructuredOutput: async ({ userPrompt }) => {
      const sid = userPrompt.includes("Fix login bug") ? "sess-A" : "sess-B";
      llmOrder.push(sid); bump(counts.llm, sid);
      if (sid === "sess-A") { llmEnteredResolve(); await gateA; }
      return { summary: "stub " + sid, type: "discussion", tags: [] };
    },
  }),
}));

const messagesFor = {
  "sess-A": [
    { info: { id: "msg-A1", role: "user" }, parts: [{ type: "text", text: "Fix login bug" }] },
    { info: { id: "ai-A1", role: "assistant" }, parts: [{ type: "text", text: "Fixed auth.ts" }] },
  ],
  "sess-B": [
    { info: { id: "msg-B1", role: "user" }, parts: [{ type: "text", text: "Add export API" }] },
    { info: { id: "ai-B1", role: "assistant" }, parts: [{ type: "text", text: "Added api.ts" }] },
  ],
};
const ctxFor = (sid) => ({
  client: {
    session: { messages: async ({ path }) => ({ data: messagesFor[path.id] ?? [] }) },
    tui: { showToast: async () => ({}) },
  },
});

const { performAutoCapture } = await import(${JSON.stringify(u("src/capture/auto-capture.js"))});

// 1) A starts; its LLM call parks on the gate.
const aPromise = performAutoCapture(ctxFor("sess-A"), "sess-A", "/w");
await llmEntered;
const duringBlock = JSON.parse(JSON.stringify(counts));

// 2) B's idle fires while A is in flight — B must QUEUE, not be dropped.
const bPromise = performAutoCapture(ctxFor("sess-B"), "sess-B", "/w");
await settle(30);
const afterEnqueue = JSON.parse(JSON.stringify(counts));

// 3) A's LLM completes; B must run automatically — no second idle for B.
releaseA();
await aPromise;
await bPromise;
await settle(30);

console.log(JSON.stringify({ counts, duringBlock, afterEnqueue, llmOrder }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    const c = r.parsed.counts;
    // A ran alone while B queued (B absent from every counter at that point)
    expect(r.parsed.duringBlock).toEqual({
      query: { "sess-A": 1 },
      claim: { "sess-A": 1 },
      llm: { "sess-A": 1 },
      capture: {},
    });
    expect(r.parsed.afterEnqueue).toEqual({
      query: { "sess-A": 1 },
      claim: { "sess-A": 1 },
      llm: { "sess-A": 1 },
      capture: {},
    });
    // after release: both sessions fully consumed, each exactly once
    expect(c).toEqual({
      query: { "sess-A": 1, "sess-B": 1 },
      claim: { "sess-A": 1, "sess-B": 1 },
      llm: { "sess-A": 1, "sess-B": 1 },
      capture: { "sess-A": 1, "sess-B": 1 },
    });
    // strict serialization: A's LLM before B's
    expect(r.parsed.llmOrder).toEqual(["sess-A", "sess-B"]);
  }, 30_000);

  it("same session enqueued twice executes one DB query pass (dedup by uncaptured rows at run time)", () => {
    const r = runChild(`
mock.module(${JSON.stringify(u("src/config.js"))}, () => ({
  CONFIG: {
    autoCaptureMaxRetries: 1,
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureLanguage: "en",
    opencodeProvider: "openai", opencodeModel: "gpt-test",
    showAutoCaptureToasts: false, showErrorToasts: false,
  },
}));
const prompts = [
  { id: "pX", sessionId: "sess-X", messageId: "msg-X1", projectPath: "/w", content: "Do work", createdAt: 1, captured: false, claimed: false, capture_attempts: 0 },
];
const counts = { query: {}, llm: {} };
const bump = (m, k) => { m[k] = (m[k] ?? 0) + 1; };
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    async getUncapturedPromptsForSession(sid) { bump(counts.query, sid); return prompts.filter((p) => p.sessionId === sid && !p.captured && !p.claimed); },
    async claimPrompt(id) { const p = prompts.find((x) => x.id === id); if (!p || p.captured || p.claimed) return false; p.claimed = true; return true; },
    async recordFailedAttempt() {},
    async releaseClaim(id) { const p = prompts.find((x) => x.id === id); if (p && p.claimed && !p.captured) { p.claimed = false; return true; } return false; },
    async linkMemoryToPrompt() {},
    async markAsCaptured(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
    async deletePrompt(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
  },
}));
mock.module(${JSON.stringify(u("src/memory/client.js"))}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: [] }),
    addMemory: async () => ({ success: true, id: "m" }),
    close() {},
  },
}));
mock.module(${JSON.stringify(u("src/memory/tags.js"))}, () => ({
  getTags: () => ({ project: { tag: "t", displayName: "T", userName: "U", userEmail: "u@e.com", projectPath: "/w", projectName: "w" } }),
}));
mock.module(${JSON.stringify(u("src/ai/opencode-provider-loader.js"))}, () => ({
  loadOpencodeProvider: async () => ({
    ensureProviderConnected: async () => true,
    getV2Client: () => ({}),
    generateStructuredOutput: async ({ userPrompt }) => {
      const sid = userPrompt.includes("Do work") ? "sess-X" : "?";
      bump(counts.llm, sid);
      return { summary: "s", type: "discussion", tags: [] };
    },
  }),
}));
const ctx = {
  client: {
    session: { messages: async () => ({ data: [
      { info: { id: "msg-X1", role: "user" }, parts: [{ type: "text", text: "Do work" }] },
      { info: { id: "ai-X1", role: "assistant" }, parts: [{ type: "text", text: "Did work" }] },
    ] }) },
    tui: { showToast: async () => ({}) },
  },
};

const { performAutoCapture } = await import(${JSON.stringify(u("src/capture/auto-capture.js"))});
// two overlapping invokes for the SAME session (burst idles pre-debounce)
const [r1, r2] = await Promise.all([
  performAutoCapture(ctx, "sess-X", "/w"),
  performAutoCapture(ctx, "sess-X", "/w"),
]);

console.log(JSON.stringify({ counts }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    // first job captures the row; second job finds zero uncaptured rows and
    // early-returns after exactly one query — no duplicate summary/LLM call
    expect(r.parsed.counts.query["sess-X"]).toBe(2); // each queued job queries once
    expect(r.parsed.counts.llm["sess-X"]).toBe(1); // but only one finds work
  }, 30_000);

  it("head-of-queue rejection does not poison the next job; the failing caller sees its error", () => {
    const r = runChild(`
mock.module(${JSON.stringify(u("src/config.js"))}, () => ({
  CONFIG: {
    autoCaptureMaxRetries: 1,
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureLanguage: "en",
    opencodeProvider: "openai", opencodeModel: "gpt-test",
    showAutoCaptureToasts: false, showErrorToasts: false,
  },
}));
const prompts = [
  { id: "pA", sessionId: "sess-A", messageId: "msg-A1", projectPath: "/w", content: "Will fail", createdAt: 1, captured: false, claimed: false, capture_attempts: 0 },
  { id: "pB", sessionId: "sess-B", messageId: "msg-B1", projectPath: "/w", content: "Will pass", createdAt: 2, captured: false, claimed: false, capture_attempts: 0 },
];
const captured = [];
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    async getUncapturedPromptsForSession(sid) { return prompts.filter((p) => p.sessionId === sid && !p.captured && !p.claimed); },
    async claimPrompt(id) { const p = prompts.find((x) => x.id === id); if (!p || p.captured || p.claimed) return false; p.claimed = true; return true; },
    async recordFailedAttempt() {},
    async releaseClaim(id) { const p = prompts.find((x) => x.id === id); if (p && p.claimed && !p.captured) { p.claimed = false; return true; } return false; },
    async linkMemoryToPrompt() {},
    async markAsCaptured(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
    async deletePrompt(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
    async getUncapturedPrompts() { return []; },
  },
}));
mock.module(${JSON.stringify(u("src/memory/client.js"))}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: [] }),
    addMemory: async (_c, _t, metadata) => { captured.push(metadata.sessionID); return { success: true, id: "m" }; },
    close() {},
  },
}));
mock.module(${JSON.stringify(u("src/memory/tags.js"))}, () => ({
  getTags: () => ({ project: { tag: "t", displayName: "T", userName: "U", userEmail: "u@e.com", projectPath: "/w", projectName: "w" } }),
}));
mock.module(${JSON.stringify(u("src/ai/opencode-provider-loader.js"))}, () => ({
  loadOpencodeProvider: async () => ({
    ensureProviderConnected: async () => true,
    getV2Client: () => ({}),
    generateStructuredOutput: async ({ userPrompt }) => {
      if (userPrompt.includes("Will fail")) throw new Error("llm exploded");
      return { summary: "ok", type: "discussion", tags: [] };
    },
  }),
}));
const messagesFor = {
  "sess-A": [
    { info: { id: "msg-A1", role: "user" }, parts: [{ type: "text", text: "Will fail" }] },
    { info: { id: "ai-A1", role: "assistant" }, parts: [{ type: "text", text: "partial" }] },
  ],
  "sess-B": [
    { info: { id: "msg-B1", role: "user" }, parts: [{ type: "text", text: "Will pass" }] },
    { info: { id: "ai-B1", role: "assistant" }, parts: [{ type: "text", text: "done" }] },
  ],
};
const ctxFor = (sid) => ({
  client: {
    session: { messages: async ({ path }) => ({ data: messagesFor[path.id] ?? [] }) },
    tui: { showToast: async () => ({}) },
  },
});

const { performAutoCapture } = await import(${JSON.stringify(u("src/capture/auto-capture.js"))});

// A runs first and its whole capturePrompt path swallows errors internally
// (old semantics), so it resolves; B behind it must still run to completion.
const aPromise = performAutoCapture(ctxFor("sess-A"), "sess-A", "/w");
const bPromise = performAutoCapture(ctxFor("sess-B"), "sess-B", "/w");
await Promise.all([aPromise, bPromise]);

// A prompt-manager query that THROWS (e.g. DB failure) must reject its own
// caller's promise — errors are not swallowed by the queue — while the next
// job still runs.
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    async getUncapturedPromptsForSession(sid) { if (sid === "sess-C") throw new Error("db down"); return []; },
    async claimPrompt() { return true; },
    async recordFailedAttempt() {},
    async releaseClaim() { return true; },
    async linkMemoryToPrompt() {},
    async markAsCaptured() {},
    async deletePrompt() {},
  },
}));
const dPromise = performAutoCapture(ctxFor("sess-C"), "sess-C", "/w");
const ePromise = performAutoCapture(ctxFor("sess-B"), "sess-B", "/w");
const dError = await dPromise.then(() => "resolved", (e) => String(e.message));
await ePromise;

console.log(JSON.stringify({ captured, dError }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    // queue not poisoned: B captured even though A's LLM threw
    expect(r.parsed.captured).toEqual(["sess-B"]);
    // the DB-failure job rejected to ITS caller with the real error
    expect(r.parsed.dError).toBe("db down");
  }, 30_000);
});

describe("abort-signal support (dispose cancels queued-not-started jobs)", () => {
  it("queued B aborted before start does no query/claim/model; in-flight A still completes", () => {
    const r = runChild(`
mock.module(${JSON.stringify(u("src/config.js"))}, () => ({
  CONFIG: {
    autoCaptureMaxRetries: 1,
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureLanguage: "en",
    opencodeProvider: "openai", opencodeModel: "gpt-test",
    showAutoCaptureToasts: false, showErrorToasts: false,
  },
}));
const prompts = [
  { id: "pA", sessionId: "sess-A", messageId: "msg-A1", projectPath: "/w", content: "In flight", createdAt: 1, captured: false, claimed: false, capture_attempts: 0 },
  { id: "pB", sessionId: "sess-B", messageId: "msg-B1", projectPath: "/w", content: "Queued", createdAt: 2, captured: false, claimed: false, capture_attempts: 0 },
];
const counts = { query: {}, claim: {}, llm: {}, capture: {} };
const bump = (m, k) => { m[k] = (m[k] ?? 0) + 1; };
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    async getUncapturedPromptsForSession(sid) { bump(counts.query, sid); return prompts.filter((p) => p.sessionId === sid && !p.captured && !p.claimed); },
    async claimPrompt(id) { const p = prompts.find((x) => x.id === id); if (!p || p.captured || p.claimed) return false; p.claimed = true; bump(counts.claim, p.sessionId); return true; },
    async recordFailedAttempt() {},
    async releaseClaim(id) { const p = prompts.find((x) => x.id === id); if (p && p.claimed && !p.captured) { p.claimed = false; return true; } return false; },
    async linkMemoryToPrompt() {},
    async markAsCaptured(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
    async deletePrompt(id) { const p = prompts.find((x) => x.id === id); if (p) { p.captured = true; p.claimed = false; } },
  },
}));
mock.module(${JSON.stringify(u("src/memory/client.js"))}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: [] }),
    addMemory: async (_c, _t, metadata) => { bump(counts.capture, metadata.sessionID); return { success: true, id: "m" }; },
    close() {},
  },
}));
mock.module(${JSON.stringify(u("src/memory/tags.js"))}, () => ({
  getTags: () => ({ project: { tag: "t", displayName: "T", userName: "U", userEmail: "u@e.com", projectPath: "/w", projectName: "w" } }),
}));
let releaseA;
const gateA = new Promise((res) => { releaseA = res; });
mock.module(${JSON.stringify(u("src/ai/opencode-provider-loader.js"))}, () => ({
  loadOpencodeProvider: async () => ({
    ensureProviderConnected: async () => true,
    getV2Client: () => ({}),
    generateStructuredOutput: async ({ userPrompt }) => {
      const sid = userPrompt.includes("In flight") ? "sess-A" : "sess-B";
      bump(counts.llm, sid);
      if (sid === "sess-A") await gateA;
      return { summary: "s", type: "discussion", tags: [] };
    },
  }),
}));
const messagesFor = {
  "sess-A": [
    { info: { id: "msg-A1", role: "user" }, parts: [{ type: "text", text: "In flight" }] },
    { info: { id: "ai-A1", role: "assistant" }, parts: [{ type: "text", text: "a" }] },
  ],
  "sess-B": [
    { info: { id: "msg-B1", role: "user" }, parts: [{ type: "text", text: "Queued" }] },
    { info: { id: "ai-B1", role: "assistant" }, parts: [{ type: "text", text: "b" }] },
  ],
};
const ctxFor = (sid) => ({
  client: {
    session: { messages: async ({ path }) => ({ data: messagesFor[path.id] ?? [] }) },
    tui: { showToast: async () => ({}) },
  },
});

const { performAutoCapture } = await import(${JSON.stringify(u("src/capture/auto-capture.js"))});

// A in flight (parked on the LLM gate); B queued behind it; plugin disposes.
const aPromise = performAutoCapture(ctxFor("sess-A"), "sess-A", "/w");
await settle(30);
const controller = new AbortController();
const bPromise = performAutoCapture(ctxFor("sess-B"), "sess-B", "/w", { signal: controller.signal });
await settle(30);
controller.abort();
const afterAbort = JSON.parse(JSON.stringify(counts));
releaseA();
await aPromise;
await bPromise;
await settle(30);

console.log(JSON.stringify({ counts, afterAbort }));
`);

    expect([r.exitCode, r.stderr]).toEqual([0, ""]);
    // B was queued and aborted before start: zero query/claim/llm/capture for B
    expect(r.parsed.afterAbort.query["sess-B"] ?? 0).toBe(0);
    expect(r.parsed.counts.claim["sess-B"] ?? 0).toBe(0);
    expect(r.parsed.counts.llm["sess-B"] ?? 0).toBe(0);
    expect(r.parsed.counts.capture["sess-B"] ?? 0).toBe(0);
    // in-flight A unaffected by the abort: fully completed and persisted
    expect(r.parsed.counts.capture["sess-A"]).toBe(1);
  }, 30_000);
});
