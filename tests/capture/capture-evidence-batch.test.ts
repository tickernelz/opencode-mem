import { expect, it } from "bun:test";
import { runChild, u } from "./capture-child.js";

it("retries failed parts in order without losing later writes or blocking the checkpoint", () => {
  const result = runChild(`
const writes = [], logs = [];
mock.module(${JSON.stringify(u("src/shared/logger.js"))}, () => ({safeLog: (...args) => logs.push(args), log: () => {}}));
mock.module(${JSON.stringify(u("src/profile/user-prompt/user-prompt-manager.js"))}, () => ({
  userPromptManager: {
    getPendingPromptForMessage: async () => ({id:"p", content:"request"}),
    saveCaptureEvidence: async (_, directory, key) => {
      writes.push(key);
      if (writes.length === 1 || key.endsWith(":broken")) throw new Error("sensitive content");
      return !key.endsWith(":skipped");
    },
    markCaptureEvidenceReady: async () => {writes.push("ready");},
  }
}));
const {CaptureEvidenceRecorder} = await import(${JSON.stringify(u("src/capture/capture-evidence.js"))});
const recorder = new CaptureEvidenceRecorder("/project");
const emit = (type, data) => recorder.observe({type,properties:{sessionID:"s",assistantMessageID:"a",...data}});
await emit("session.inbox.delivered", {inboxID:"m"});
await emit("session.step.started");
await emit("session.text.ended", {ordinal:0, text:"response"});
for (const id of ["first", "broken", "skipped", "last"]) await emit("session.tool.success", {id});
await emit("session.deleted");
await recorder.drain();
console.log(JSON.stringify({writes, logs}));
`);
  expect(result.stderr).toBe("");
  expect(result.parsed.writes).toEqual([
    "a:text",
    "a:text",
    "a:tool:first",
    "a:tool:broken",
    "a:tool:broken",
    "a:tool:skipped",
    "a:tool:last",
    "ready",
  ]);
  expect(result.parsed.logs).toHaveLength(3);
  expect(JSON.stringify(result.parsed.logs)).not.toContain("sensitive content");
});
