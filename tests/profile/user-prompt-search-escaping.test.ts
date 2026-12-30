import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "../../src/config.js";
import { UserPromptManager } from "../../src/profile/user-prompt/user-prompt-manager.js";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";

describe("UserPromptManager.searchPrompts LIKE escaping", () => {
  let mgr: UserPromptManager;
  let previousPath: string;
  let sandbox: string;

  beforeEach(() => {
    previousPath = CONFIG.storagePath;
    sandbox = mkdtempSync(join(tmpdir(), "opencode-mem-prompt-like-"));
    CONFIG.storagePath = sandbox;
    mgr = new UserPromptManager();
  });

  afterEach(async () => {
    CONFIG.storagePath = previousPath;
    await cleanupTursoTestDirectory(sandbox);
  });

  async function saveCaptured(content: string, projectPath = "/workspace/app") {
    const id = await mgr.savePrompt(
      "session-like-test",
      `msg-${Date.now()}-${Math.random()}`,
      projectPath,
      content
    );
    await mgr.markAsCaptured(id);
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
