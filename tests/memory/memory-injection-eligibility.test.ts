import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = mkdtempSync(join(tmpdir(), "opencode-mem-injection-eligibility-"));
let result: {
  loaded: string[];
  failedRecallLoaded: string;
  failedRecallCaptured: string;
  failedRecallSearchCalls: number;
  thrownRecallEligible: string[];
  thrownRecallOtherSession: string[];
  captured: string[];
  readSizes: number[];
  ordinaryList: string[];
  unfiltered: string[];
  multishard: string[];
  multishardReadSizes: number[];
  ageFiltered: string[];
  ageDisabled: string[];
  pinned: string[];
  crossPinned: string[];
  metadata: string[];
  fewer: string[];
  zero: string;
  none: string;
};

afterAll(() => rmSync(directory, { recursive: true, force: true }));
beforeAll(() => {
  // Keep module mocks and native connections isolated from the rest of the suite.
  const child = Bun.spawnSync([
    process.execPath,
    fileURLToPath(new URL("../fixtures/memory-injection-eligibility.mjs", import.meta.url)),
    directory,
  ]);
  expect(child.stderr.toString()).toBe("");
  expect(child.exitCode).toBe(0);
  result = JSON.parse(child.stdout.toString().trim());
});

describe("memory injection eligibility", () => {
  it("fills the V2 context limit with older eligible memories", () => {
    expect(result.loaded).toEqual(["eligible-0", "eligible-1", "eligible-2"]);
  });

  it("fills the loaded context after capturePrompt with the same eligible memories", () => {
    expect(result.captured).toEqual(["eligible-0", "eligible-1", "eligible-2"]);
  });

  it("recovers recall through real eligible recent listing after capture and load", () => {
    for (const context of [result.failedRecallLoaded, result.failedRecallCaptured]) {
      expect(context).toContain('selection="recent" id="eligible-0"');
      expect(context).toContain('selection="recent" id="eligible-1"');
      expect(context).toContain('selection="recent" id="eligible-2"');
      expect(context).not.toContain('id="excluded-');
      expect(context).not.toContain("retrieval_score=");
    }
    expect(result.failedRecallSearchCalls).toBe(2);
  });

  it("preserves project, age, and session isolation after a thrown semantic failure", () => {
    expect(result.thrownRecallEligible).toEqual(["eligible-a", "eligible-c", "eligible-b"]);
    expect(result.thrownRecallOtherSession).toEqual(["current-pinned", "eligible-a", "eligible-c"]);
  });

  it("leaves ordinary listing and disabled session exclusion unchanged", () => {
    expect(result.ordinaryList).toEqual(["excluded-0", "excluded-1", "excluded-2"]);
    expect(result.unfiltered).toEqual(result.ordinaryList);
  });

  it("filters each shard before limiting and merges only the current project", () => {
    expect(result.multishard).toEqual(["eligible-a", "eligible-c", "eligible-b"]);
    expect(result.readSizes.length).toBeGreaterThan(0);
    expect(result.multishardReadSizes.length).toBe(2);
    for (const count of [...result.readSizes, ...result.multishardReadSizes]) {
      expect(count).toBeLessThanOrEqual(3);
    }
  });

  it("preserves the strict age cutoff and permits disabling it", () => {
    expect(result.ageFiltered).toEqual(["recent"]);
    expect(result.ageDisabled).toEqual(["recent", "cutoff", "too-old-pinned"]);
  });

  it("preserves existing pinned selection and recency ordering", () => {
    expect(result.pinned).toEqual(["recent-0", "recent-1", "pinned"]);
  });

  it("keeps pinned memories when merging shard limits", () => {
    expect(result.crossPinned).toEqual(["shard1-newest", "shard1-newer", "cross-pinned"]);
  });

  it("excludes by indexed session_id only", () => {
    // session_id column excludes; metadata.sessionID is ignored. Null/malformed
    // session_id stays eligible (including legacy rows that never backfilled).
    expect(result.metadata).toEqual(["legacy-current", "malformed", "different-session"]);
  });

  it("returns fewer memories when fewer are eligible", () => {
    expect(result.fewer).toEqual(["only-eligible"]);
  });

  it("preserves profile-only context when the limit is zero or all memories are excluded", () => {
    for (const text of [result.zero, result.none]) {
      expect(text).toContain("<user_profile>");
      expect(text).toContain("Synthetic profile preference");
      expect(text).not.toContain("<project_knowledge>");
    }
  });
});
