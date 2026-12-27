import { afterEach, describe, expect, it } from "bun:test";
import {
  cleanupDreaming,
  configUrl,
  dreamingLockUrl,
  dreamingServiceUrl,
  loggerUrl,
  opencodeProviderUrl,
  readyUrl,
  runFixture,
} from "./dreaming-fixture.js";

afterEach(cleanupDreaming);

const skill = {
  id: "verify-migration",
  description: "Check a migration before deployment",
  content: "Restore a snapshot in isolation. Apply the migration and compare row counts.",
};

function scenario(
  options: {
    agentSkills?: boolean;
    dreamSkills?: boolean;
    external?: boolean;
    applied?: boolean;
    reject?: boolean;
    proposal?: unknown;
    action?: string;
  } = {}
) {
  const src = (file: string) =>
    JSON.stringify(new URL(`../../src/${file}.js`, import.meta.url).href);
  const result = runFixture(`
import { mock } from "bun:test";
const options = ${JSON.stringify(options)};
const events = [];
const group = { representative: { id: "a", content: "Private migration note" }, duplicates: [{ id: "b", content: "Old migration note", similarity: 0.9 }] };
const decision = {action: options.action ?? "merge", keepId: "a", dropIds: ["b"], content: "Merged fact", skill: options.proposal ?? ${JSON.stringify(skill)}};
mock.module(${JSON.stringify(configUrl)}, () => ({CONFIG: {
  storagePath: import.meta.dir, dreaming: {maxGroupsPerRun: 1},
  agentSkills: options.agentSkills ?? true, dreamSkills: options.dreamSkills ?? true,
  opencodeProvider: "test", opencodeModel: "test", memoryModel: "test", memoryApiUrl: "https://example.invalid",
  autoCaptureProviderOrder: options.external ? "external-first" : "opencode-first",
}}));
mock.module(${JSON.stringify(loggerUrl)}, () => ({ log() {}, safeLog() {}, serializeError() {} }));
mock.module(${JSON.stringify(readyUrl)}, () => ({ ensureTursoReady: async () => {} }));
mock.module(${JSON.stringify(dreamingLockUrl)}, () => ({ tryAcquireDreamingLock: () => () => {} }));
mock.module(${src("memory/dreaming-groups")}, () => ({ findNearDuplicateGroupsForDreaming: async () => [group], isDreamingCrossProjectEnabled: () => false }));
mock.module(${src("skills/agent-skills")}, () => ({submitDreamSkill: async input => {
  events.push(input);
  if (options.reject) throw new Error("submission unavailable");
}}));
function record(channel, prompt, schema) {
  events.push([channel, prompt.includes("general reusable procedure"), Boolean(schema.properties.skill)]);
}
mock.module(${JSON.stringify(opencodeProviderUrl)}, () => ({
  getV2Client: () => ({}),
  generateStructuredOutput: async ({userPrompt, schema}) => {
    record("opencode", userPrompt, schema.toJSONSchema());
    return schema.parse(decision);
  },
}));
mock.module(${src("ai/provider-config")}, () => ({buildMemoryProviderConfig: () => ({})}));
mock.module(${src("ai/ai-provider-factory")}, () => ({AIProviderFactory: {createProvider: () => ({
  executeToolCall: async (_, prompt, tool) => {
    record("external", prompt, tool.function.parameters);
    return {success: true, data: decision};
  },
})}}));
const { DreamingService, decideDreamingAction } = await import(${JSON.stringify(dreamingServiceUrl)});
const service = new DreamingService();
service.applyDreamingAction = async () => {
  events.push("write");
  return {applied: options.applied ?? true, softDeleted: options.applied === false ? 0 : 1};
};
await decideDreamingAction(group);
const out = await service.run();
console.log(JSON.stringify({events, out}));
`);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  return result.parsed;
}

describe("dream skill proposals", () => {
  it.each([false, true])(
    "requests only on real runs and submits after success (external=%s)",
    (external) => {
      const channel = external ? "external" : "opencode";
      expect(scenario({ external, reject: external })).toMatchObject({
        events: [[channel, false, false], [channel, true, true], "write", skill],
        out: { groupsMerged: 1, groupsFailed: 0 },
      });
    }
  );
  it.each([{ agentSkills: false }, { dreamSkills: false }])(
    "requires both flags: %j",
    (options) => {
      expect(scenario(options)).toMatchObject({
        events: [["opencode", false, false], ["opencode", false, false], "write"],
      });
    }
  );
  it("does not submit skipped decisions or lost writes", () => {
    const prompts = [
      ["opencode", false, false],
      ["opencode", true, true],
    ];
    expect(scenario({ action: "keep" })).toMatchObject({ events: prompts });
    expect(scenario({ applied: false })).toMatchObject({ events: [...prompts, "write"] });
  });
  it.each([
    { id: "agent-test" },
    { id: "bad_Id" },
    { id: "a".repeat(59) },
    { description: " " },
    { content: "<private>secret</private>" },
    { content: "1. Old migration note" },
    { description: "Merged fact" },
  ])("ignores unsafe proposals without losing merges: %j", (patch) => {
    expect(scenario({ proposal: { ...skill, ...patch } })).toMatchObject({
      events: [["opencode", false, false], ["opencode", true, true], "write"],
      out: { groupsMerged: 1, groupsFailed: 0 },
    });
  });
});
