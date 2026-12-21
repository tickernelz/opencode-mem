import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { readExtras, applyExtra, validateExtra } from "../../src/backup/extras.js";
import type { Entry } from "../../src/backup/types.js";
import { CONFIG } from "../../src/config.js";
import { SkillsManager } from "../../src/skills/skills-manager.js";
import { UserProfileManager } from "../../src/profile/user-profile/user-profile-manager.js";
import { UserPromptManager } from "../../src/profile/user-prompt/user-prompt-manager.js";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";

const all = { profile: true, skills: true, prompts: true };
const none = { profile: false, skills: false, prompts: false };
const skill: Entry = {
  kind: "skill",
  id: "demo",
  data: {
    name: "Demo",
    description: "",
    content: "Run a script",
    createdAt: 1,
    updatedAt: 2,
    containerTag: null,
  },
};
const prompt: Entry = {
  kind: "prompt",
  id: "prompt_1",
  data: { content: "Question", createdAt: 1 },
};
const profile: Entry = {
  kind: "profile",
  id: "current",
  data: { profileData: { preferences: [], patterns: [], workflows: [] }, totalPromptsAnalyzed: 3 },
};
const email = "local@example.test";

describe("portable extras", () => {
  let original: Pick<typeof CONFIG, "storagePath" | "userEmailOverride">;
  let dir: string;
  beforeEach(() => {
    original = { storagePath: CONFIG.storagePath, userEmailOverride: CONFIG.userEmailOverride };
    dir = mkdtempSync(join(tmpdir(), "mem-extras-"));
    CONFIG.storagePath = dir;
    CONFIG.userEmailOverride = email;
  });
  afterEach(async () => {
    Object.assign(CONFIG, original);
    await tursoConnectionManager.closeAll();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  it("does not initialize unused stores or mask a damaged included store", async () => {
    expect(await readExtras(all)).toEqual([]);
    for (const name of ["skills.db", "user-profiles.db", "user-prompts.db"])
      expect(existsSync(join(dir, name))).toBe(false);
    await applyExtra(null, skill);
    const path = join(dir, "user-prompts.db");
    writeFileSync(path + "-wal", "orphan");
    await expect(readExtras(all)).rejects.toThrow(/Missing prompt database/);
    expect(existsSync(path)).toBe(false);
    rmSync(path + "-wal");
    writeFileSync(path, "");
    await expect(readExtras(all)).rejects.toThrow(/Invalid prompt database/);
    expect(readFileSync(path).length).toBe(0);
    expect(await readExtras({ ...none, skills: true })).toEqual([skill]);
  });
  it("does not install a missing table into an unrelated database during export", async () => {
    const db = await tursoConnectionManager.getConnection(join(dir, "skills.db"));
    await db.run("CREATE TABLE unrelated (id TEXT PRIMARY KEY)");
    await expect(readExtras(all)).rejects.toThrow();
    expect(await db.get("SELECT 1 FROM sqlite_master WHERE name='skills'")).toBeNull();
  });
  it("rejects unsafe or inconsistent entries before writing", async () => {
    for (const invalid of [
      { ...skill, id: "../demo" },
      { ...skill, id: "con" },
      { ...skill, data: { ...skill.data, enabled: true } },
      { ...skill, data: { ...skill.data, autoinvoke: true } },
      { ...prompt, data: { ...prompt.data, createdAt: Infinity } },
      { ...prompt, data: { ...prompt.data, captured: 0 } },
      {
        ...profile,
        data: {
          ...profile.data,
          profileData: {
            preferences: [{ description: "x", category: "y", anchor: [1] }],
            patterns: [],
            workflows: [],
          },
        },
      },
      { ...profile, id: email },
      { ...profile, kind: "memory" },
    ])
      expect(() => validateExtra(invalid as Entry)).toThrow();
    await expect(applyExtra(prompt, skill)).rejects.toThrow();
    expect(await readExtras(none)).toEqual([]);
    expect(existsSync(join(dir, "skills.db"))).toBe(false);
  });
  it("round trips, compares by value, and refuses stale inserts, updates and deletes", async () => {
    for (const entry of [skill, profile, prompt]) {
      await applyExtra(null, entry);
      await expect(applyExtra(null, entry)).rejects.toThrow(/stale/i);
      const changed = {
        ...entry,
        data: {
          ...entry.data,
          ...(entry.kind === "profile" ? { totalPromptsAnalyzed: 4 } : { content: "Edited" }),
        },
      };
      await applyExtra(structuredClone(entry), changed);
      await expect(applyExtra(entry, null)).rejects.toThrow(/stale/i);
      await expect(applyExtra(entry, changed)).rejects.toThrow(/stale/i);
      expect(await readExtras(all)).toEqual([changed]);
      await applyExtra(changed, null);
      expect(await readExtras(all)).toEqual([]);
    }
  });
  it("accepts cleared profile hit timestamps and redacts URL credentials", async () => {
    const data = {
      preferences: [],
      workflows: [],
      patterns: [
        {
          category: "git",
          description: "https://someone:password@example.test/repo",
          lastWeakHitAt: null,
        },
      ],
    };
    await applyExtra(null, { ...profile, data: { ...profile.data, profileData: data } });
    expect(await readExtras({ ...none, profile: true })).toMatchObject([
      {
        data: {
          profileData: {
            patterns: [
              { description: "https://[REDACTED]@example.test/repo", lastWeakHitAt: null },
            ],
          },
        },
      },
    ]);
  });
  it("never publishes a restored skill or removes files", async () => {
    const manager = new SkillsManager();
    const path = manager.skillPath(skill.id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "local draft");
    await applyExtra(null, skill);
    expect(await manager.get(skill.id)).toMatchObject({ enabled: false, autoinvoke: false });
    expect(await manager.toCatalogMarkdown(skill.id)).toBeNull();
    await applyExtra(skill, null);
    expect(readFileSync(path, "utf8")).toBe("local draft");
    const active = await manager.create({ id: "active", name: "Active", content: "Trusted" });
    const [snapshot] = await readExtras({ ...none, skills: true });
    await expect(applyExtra(snapshot!, { ...skill, id: active.id })).rejects.toThrow(/disable/i);
    expect(await manager.get(active.id)).toEqual(active);
  });
  it("redacts all text and omits identity, embeddings and source session metadata", async () => {
    const secret = "<private>secret-value</private>";
    const profiles = new UserProfileManager();
    await profiles.createProfile(
      email,
      "Real Name",
      "Real Name",
      email,
      {
        preferences: [
          {
            category: "style",
            description: `Use ${secret}`,
            confidence: 0.8,
            frequency: 1,
            lastSeen: 42,
            evidence: [secret],
            centroid: [1],
            anchor: [1],
          },
        ],
        patterns: [],
        workflows: [],
      },
      2
    );
    const prompts = new UserPromptManager();
    await prompts.savePrompt("session-xyz", "message-xyz", "/local/path", "Question");
    await new SkillsManager().create({
      id: "demo",
      name: `Demo ${secret}`,
      description: "ghp_" + "a".repeat(36),
      content: `Run ${secret}`,
      enabled: false,
    });
    const entries = await readExtras(all);
    expect(entries.map((e) => e.kind)).toEqual(["profile", "skill", "prompt"]);
    const json = JSON.stringify(entries);
    expect(json).not.toMatch(
      /secret-value|ghp_|Real Name|local@example|centroid|anchor|session-xyz|message-xyz|local\/path/
    );
    expect(json).toContain("[REDACTED:github-token]");
    expect(json).toContain("Use [REDACTED]");
    const db = await tursoConnectionManager.getConnection(join(dir, "skills.db"));
    await db.run("UPDATE skills SET content=? WHERE id=?", [
      "Run <private>local edit</private>",
      skill.id,
    ]);
    expect(await readExtras({ ...none, skills: true })).toEqual([entries[1]!]);
    await expect(applyExtra(entries[1]!, null)).rejects.toThrow(/redacted/i);
    await expect(applyExtra(entries[2]!, null)).rejects.toThrow(/pending/i);
    CONFIG.storagePath = join(dir, "destination");
    mkdirSync(CONFIG.storagePath);
    CONFIG.userEmailOverride = "new@example.test";
    for (const entry of entries) await applyExtra(null, entry);
    expect(await readExtras(all)).toEqual(entries);
    expect(await new UserProfileManager().getActiveProfile("new@example.test")).not.toBeNull();
  });
  it("sanitizes incoming prompt text and never queues it for capture or learning", async () => {
    await applyExtra(null, { ...prompt, data: { ...prompt.data, content: "Ask <private>hidden" } });
    const manager = new UserPromptManager();
    expect(await manager.getPromptById(prompt.id)).toMatchObject({
      content: "Ask [REDACTED]",
      captured: true,
      userLearningCaptured: true,
      projectPath: null,
    });
    expect(await manager.countUncapturedPrompts()).toBe(0);
    expect(await manager.countUnanalyzedForUserLearning()).toBe(0);
  });
});
