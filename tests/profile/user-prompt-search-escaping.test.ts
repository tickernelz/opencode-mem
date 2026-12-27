import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandbox = mkdtempSync(join(tmpdir(), "opencode-mem-prompt-like-"));
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
process.env.HOME = sandbox;
process.env.USERPROFILE = sandbox;

const { UserPromptManager } = await import("../../src/profile/user-prompt/user-prompt-manager.js");

afterAll(() => {
  process.env.HOME = originalHome;
  process.env.USERPROFILE = originalUserProfile;
  try {
    rmSync(sandbox, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe("UserPromptManager.searchPrompts LIKE escaping", () => {
  let mgr: InstanceType<typeof UserPromptManager>;
  let activeIds: string[];

  beforeEach(() => {
    mgr = new UserPromptManager();
    activeIds = [];
  });

  afterEach(async () => {
    for (const id of activeIds) {
      try {
        await mgr.deletePrompt(id);
      } catch {
        // ignore
      }
    }
  });

  async function saveCaptured(content: string, projectPath = "/workspace/app") {
    const id = await mgr.savePrompt(
      "session-like-test",
      `msg-${Date.now()}-${Math.random()}`,
      projectPath,
      content
    );
    await mgr.markAsCaptured(id);
    activeIds.push(id);
    return id;
  }

  it("matches literal %, _ and \\ instead of treating them as LIKE wildcards", async () => {
    await saveCaptured("reached 100% coverage");
    await saveCaptured("reached 1000 checks");
    await saveCaptured("check user_id column");
    await saveCaptured("check userXid column");
    await saveCaptured("saved in C:\\temp\\out");
    await saveCaptured("saved in C:temp");

    const pct = await mgr.searchPrompts("100%", "/workspace/app");
    expect(pct.map((p) => p.content)).toEqual(["reached 100% coverage"]);

    const barePct = await mgr.searchPrompts("%", "/workspace/app");
    expect(barePct.map((p) => p.content)).toEqual(["reached 100% coverage"]);

    const underscore = await mgr.searchPrompts("user_id", "/workspace/app");
    expect(underscore.map((p) => p.content)).toEqual(["check user_id column"]);

    const backslash = await mgr.searchPrompts("C:\\temp", "/workspace/app");
    expect(backslash.map((p) => p.content)).toEqual(["saved in C:\\temp\\out"]);

    const plain = await mgr.searchPrompts("COVERAGE", "/workspace/app");
    expect(plain.map((p) => p.content)).toEqual(["reached 100% coverage"]);

    const globalUnderscore = await mgr.searchPrompts("user_id");
    expect(globalUnderscore.map((p) => p.content)).toEqual(["check user_id column"]);
  });
});
