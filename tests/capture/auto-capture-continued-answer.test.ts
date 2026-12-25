import { describe, expect, it } from "bun:test";
import { runChild, u } from "./capture-child.js";

/**
 * Runs the real performAutoCapture for one session. `steps` writes the transcript (ask, say,
 * notice), queues what the model answers and lets the session go idle.
 */
function run(steps: string) {
  const r = runChild(`
const config = {
  autoCaptureMaxRetries: 1,
  autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
  autoCaptureLanguage: "en",
  opencodeProvider: "openai", opencodeModel: "gpt-test",
  memory: { defaultScope: "project" }, updateOnCaptureMaxCandidates: 5,
  showAutoCaptureToasts: false, showErrorToasts: false,
};
mock.module(${JSON.stringify(u("src/config.js"))}, () => ({ CONFIG: config }));

let prompts = [], saved = 0;
const save = (sessionId, messageId, projectPath, content) => {
  if (!prompts.some((p) => p.messageId === messageId))
    prompts.push({ id: "row" + ++saved, sessionId, messageId, projectPath, content, captured: 0, capture_attempts: 0 });
};
const row = (id) => prompts.find((p) => p.id === id) ?? {};
// Copies, like rows that are read from the store.
const rows = (matches) => prompts.filter(matches).map((p) => ({ ...p }));
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    savePrompt: async (...args) => save(...args),
    getPendingPromptForMessage: async (_s, messageId) => rows((p) => p.messageId === messageId && p.captured !== 1)[0] ?? null,
    getUncapturedPromptsForSession: async () => rows((p) => p.captured === 0 && p.capture_attempts < 1),
    claimPrompt: async (id) => { if (row(id).captured !== 0) return false; row(id).captured = 2; return true; },
    releaseClaim: async (id) => { if (row(id).captured === 2) row(id).captured = 0; return true; },
    recordFailedAttempt: async (id) => { row(id).capture_attempts++; },
    linkMemoryToPrompt: async (id, memoryId) => { row(id).memory = memoryId; },
    markAsCaptured: async (id) => { row(id).captured = 1; },
    deletePrompt: async (id) => { prompts = prompts.filter((p) => p.id !== id); },
  },
}));

const memories = {};
mock.module(${JSON.stringify(u("src/memory/client.js"))}, () => ({
  memoryClient: {
    listMemories: async () => ({ success: true, memories: Object.values(memories).map((m) => ({ summary: m.content })) }),
    searchMemories: async () => ({ success: true, results: Object.values(memories).map((m) => ({ ...m, memory: m.content, similarity: 1 })) }),
    // Capture ids are stable, so a second add for the same prompt keeps the stored memory.
    addMemory: async (content, _tag, { promptId }) => {
      const id = "memory-" + promptId;
      memories[id] ??= { id, content, isPinned: false, containerTag: _tag };
      return { success: true, id };
    },
    getMemoryById: async (id) => ({ success: id in memories, memory: memories[id] }),
    updateMemory: async (id, { content }) => { memories[id].content = content; return { success: true }; },
    close() {},
  },
}));
mock.module(${JSON.stringify(u("src/memory/tags.js"))}, () => ({ getTags: () => ({ project: { tag: "t" } }) }));

const answers = [], requests = [];
const feature = (summary) => ({ type: "feature", summary, tags: [] });
const skip = { type: "skip", summary: "", tags: [] };
mock.module(${JSON.stringify(u("src/ai/opencode-provider-loader.js"))}, () => ({
  loadOpencodeProvider: async () => ({
    ensureProviderConnected: async () => true,
    getV2Client: () => ({}),
    generateStructuredOutput: async ({ userPrompt }) => {
      requests.push(userPrompt);
      const answer = answers.shift();
      if (!answer) throw new Error("no answer");
      return answer;
    },
  }),
}));

const transcript = [];
const add = (role, text, synthetic) => {
  const id = "message" + (transcript.length + 1);
  transcript.push({ info: { id, role }, parts: [{ type: "text", text, synthetic }] });
  return id;
};
const ask = (text) => save("s", add("user", text), "/w", text);
const say = (text) => add("assistant", text);
const notice = (text) => add("user", '<background-result kind="shell">\\n' + text + "\\n</background-result>", true);
const ctx = {
  client: {
    session: { messages: async () => ({ data: structuredClone(transcript) }) },
    tui: { showToast: async () => ({}) },
  },
};
const { performAutoCapture } = await import(${JSON.stringify(u("src/capture/auto-capture.js"))});
const idle = () => performAutoCapture(ctx, "s", "/w");

${steps}

console.log(JSON.stringify({
  requests,
  memories: Object.fromEntries(Object.values(memories).map((m) => [m.id, m.content])),
  prompts: prompts.map(({ content, captured, memory }) => ({ content, captured, memory })),
}));
`);
  expect([r.exitCode, r.stderr]).toEqual([0, ""]);
  return r.parsed;
}

describe("auto-capture of work that goes on after the capture", () => {
  it("rewrites the memory when a background result arrives later", () => {
    const { requests, memories, prompts } = run(`
answers.push(feature("Started the migration"), feature("Migrated 42 rows"));
ask("Run the migration");
say("It runs in the background");
await idle();
notice("42 rows moved");
say("All rows are migrated");
await idle();
await idle();
`);

    expect(memories).toEqual({ "memory-row1": "Migrated 42 rows" });
    expect(prompts).toEqual([{ content: "Run the migration", captured: 1, memory: "memory-row1" }]);
    // The last idle found nothing new.
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain("Run the migration");
    expect(requests[1]).toContain("It runs in the background");
    expect(requests[1]).toContain("42 rows moved");
    expect(requests[1]).toContain("All rows are migrated");
    // The memory that is about to be rewritten is not older context.
    expect(requests[1]).not.toContain("Started the migration");
  }, 30_000);

  it("completes the earlier answer before it captures the next prompt", () => {
    const { requests, memories } = run(`
answers.push(feature("Started the build"), feature("Fixed the build"), feature("Wrote the docs"));
ask("Build it");
say("Building");
await idle();
notice("build failed");
say("Fixed it");
ask("Write the docs");
say("Written");
await idle();
`);

    expect(memories).toEqual({ "memory-row1": "Fixed the build", "memory-row2": "Wrote the docs" });
    expect(requests).toHaveLength(3);
    expect(requests[1]).not.toContain("Written");
    expect(requests[2]).not.toContain("build failed");
  }, 30_000);

  it("captures a skipped prompt when its later work is worth keeping", () => {
    const { memories, prompts } = run(`
answers.push(skip, feature("Found the leak"));
ask("Look into it");
say("Waiting for the profiler");
await idle();
if (prompts.length) throw new Error("the skipped prompt was kept");
notice("profile written");
say("The cache leaks");
await idle();
`);

    expect(memories).toEqual({ "memory-row2": "Found the leak" });
    expect(prompts).toEqual([{ content: "Look into it", captured: 1, memory: "memory-row2" }]);
  }, 30_000);

  it("keeps the memory when the longer answer is skipped, and tries again after a failure", () => {
    const { requests, memories, prompts } = run(`
answers.push(feature("First"), skip, undefined, feature("Second"));
ask("Do it");
say("Working");
await idle();
notice("a");
say("Nothing new");
await idle();
if (memories["memory-row1"].content !== "First") throw new Error("a skip changed the memory");
notice("b");
say("Done");
await idle();
if (memories["memory-row1"].content !== "First") throw new Error("a failure changed the memory");
await idle();
`);

    expect(requests).toHaveLength(4);
    expect(memories).toEqual({ "memory-row1": "Second" });
    expect(prompts).toEqual([{ content: "Do it", captured: 1, memory: "memory-row1" }]);
  }, 30_000);

  it("never re-adds a purged memory or edits an ID belonging to another project", () => {
    for (const change of [
      'delete memories["memory-row1"]',
      'memories["memory-row1"].containerTag = "other"',
    ]) {
      const { memories } = run(`
answers.push(feature("First"), feature("Second"));
ask("Do it");
say("Working");
await idle();
${change};
notice("a");
say("Done");
await idle();
`);
      expect(memories).toEqual(change.startsWith("delete") ? {} : { "memory-row1": "First" });
    }
  }, 30_000);

  it("leaves a memory alone that was pinned since", () => {
    const { memories } = run(`
answers.push(feature("First"), feature("Second"));
ask("Do it");
say("Working");
await idle();
memories["memory-row1"].isPinned = true;
notice("a");
say("Done");
await idle();
`);

    expect(memories).toEqual({ "memory-row1": "First" });
  }, 30_000);

  it("leaves a memory alone that update-on-capture took over from another prompt", () => {
    const { requests, memories } = run(`
config.updateOnCaptureEnabled = true;
memories.other = { id: "other", content: "Old fact", isPinned: false };
answers.push(feature("New fact"), { action: "update", targetId: "other", content: "Merged fact" });
ask("Do it");
say("Working");
await idle();
notice("a");
say("Done");
await idle();
`);

    expect(requests).toHaveLength(2);
    expect(memories).toEqual({ other: "Merged fact" });
  }, 30_000);
});
