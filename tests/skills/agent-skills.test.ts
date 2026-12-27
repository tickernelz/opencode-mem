import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "../../src/config.js";
import { skillsManager } from "../../src/skills/skills-manager.js";
import { skillMemoryTool, submitDreamSkill } from "../../src/skills/agent-skills.js";
import { reviewRequest, drafts } from "../../src/skills/skill-review.js";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";

const id = "agent-check-mqtt";
const proposal = {
  id,
  description: "Diagnose MQTT disconnects",
  content: "Inspect Wi-Fi signal and MQTT keepalive.",
};
async function tool(input: unknown) {
  return JSON.parse((await skillMemoryTool.execute(input)).content);
}
async function review(action: string, revision: number, extra = {}) {
  const path = `/api/v2/skill-drafts/${id}`;
  return reviewRequest(
    new Request("http://localhost" + path, {
      method: "POST",
      body: JSON.stringify({ action, revision, ...extra }),
    }),
    path
  );
}
const original = {
  storagePath: CONFIG.storagePath,
  agentSkills: CONFIG.agentSkills,
  dreamSkills: CONFIG.dreamSkills,
};
let dir: string;
describe("reviewed skills", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "managed-skills-"));
    Object.assign(CONFIG, { storagePath: dir, agentSkills: true, dreamSkills: true });
    skillsManager.reset();
  });
  afterEach(async () => {
    Object.assign(CONFIG, original);
    skillsManager.reset();
    await tursoConnectionManager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  it("only publishes reviewed versions and preserves history across deletion", async () => {
    expect(await tool({ mode: "create", ...proposal })).toMatchObject({ revision: 1 });
    expect(await skillsManager.list()).toEqual([]);
    expect(existsSync(skillsManager.skillPath(id))).toBe(false);
    expect(await tool({ mode: "search", query: "keepalive" })).toEqual({
      items: [{ id, revision: 1, deleted: false, publishedRevision: null }],
    });
    expect((await review("publish", 1)).success).toBe(true);
    expect(await skillsManager.get(id)).toMatchObject({
      ...proposal,
      autoinvoke: false,
      containerTag: null,
    });
    expect(existsSync(skillsManager.skillPath(id))).toBe(true);
    expect(
      await tool({ mode: "update", ...proposal, revision: 1, content: "Inspect logs." })
    ).toMatchObject({ revision: 2 });
    expect((await review("publish", 1)).success).toBe(false);
    expect((await skillsManager.get(id))?.content).toBe(proposal.content);
    expect((await review("edit", 2, { ...proposal, content: "Reviewed." })).success).toBe(true);
    expect((await review("publish", 3)).success).toBe(true);
    expect((await skillsManager.get(id))?.content).toBe("Reviewed.");
    expect(await tool({ mode: "delete", id, revision: 3 })).toMatchObject({ revision: 4 });
    expect(await skillsManager.get(id)).not.toBeNull();
    expect((await review("publish", 4)).success).toBe(true);
    expect(existsSync(skillsManager.skillPath(id))).toBe(false);
    expect((await review("restore", 1)).success).toBe(true);
    expect(await skillsManager.get(id)).toBeNull();
    expect((await review("publish", 5)).success).toBe(true);
    expect(await drafts(id)).toHaveLength(5);
    expect(await skillsManager.get(id)).toMatchObject(proposal);
  });
  it("rejects private data, disabled writes, foreign IDs and agent publication", async () => {
    CONFIG.agentSkills = false;
    expect(await tool({ mode: "create", ...proposal })).toHaveProperty("error");
    CONFIG.agentSkills = true;
    for (const input of [
      { id: "other" },
      { id: "agent-../escape" },
      { content: "<private>secret</private>" },
      { mode: "publish" },
      { content: "x".repeat(16001) },
    ])
      expect(await tool({ mode: "create", ...proposal, ...input })).toHaveProperty("error");
    await skillsManager.create({ ...proposal, name: "Mine" });
    expect(await tool({ mode: "create", ...proposal })).toHaveProperty("error");
    expect(await drafts()).toEqual([]);
  });
  it("deduplicates and never lets dreaming replace a pending edit", async () => {
    const dream = { ...proposal, id: "check-mqtt" };
    await submitDreamSkill(dream);
    await submitDreamSkill({ ...dream, content: "New proposal" });
    expect(await drafts()).toMatchObject([{ ...proposal, source: "dreaming" }]);
    expect(await tool({ mode: "create", ...proposal, id: "agent-another" })).toHaveProperty(
      "error"
    );
    expect((await review("publish", 1)).success).toBe(true);
    await submitDreamSkill(dream);
    expect(await drafts(id)).toHaveLength(1);
    await submitDreamSkill({ ...dream, content: "New proposal" });
    expect(await drafts(id)).toHaveLength(2);
    expect((await skillsManager.get(id))?.content).toBe(proposal.content);
    await expect(skillsManager.delete(id)).rejects.toThrow("review");
  });
});
