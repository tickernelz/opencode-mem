import { describe, expect, it } from "bun:test";
import {
  applyProjectBoost,
  filterRecallResults,
  mergeBoth,
  resolveRecallScope,
  selectRecallHits,
  type RecallMemory,
} from "../../src/memory/memory-recall.js";
import { normalizeChatMessageRecall, normalizeChatMessageRecallScope } from "../../src/config.js";

function mem(partial: Partial<RecallMemory> & { id: string }): RecallMemory {
  return {
    memory: partial.memory ?? `content-${partial.id}`,
    similarity: partial.similarity ?? 0.8,
    ...partial,
  };
}

describe("memory-recall helpers", () => {
  it("resolves recallScope default from memory.defaultScope", () => {
    expect(resolveRecallScope("default", "project")).toBe("project");
    expect(resolveRecallScope("default", "all-projects")).toBe("all-projects");
    expect(resolveRecallScope("project", "all-projects")).toBe("project");
    expect(resolveRecallScope("all-projects", "project")).toBe("all-projects");
  });

  it("normalizes recall config with safe fallbacks", () => {
    expect(normalizeChatMessageRecall("both")).toBe("both");
    expect(normalizeChatMessageRecall("recent")).toBe("relevant");
    expect(normalizeChatMessageRecall("nope")).toBe("relevant");
    expect(normalizeChatMessageRecallScope("all-projects")).toBe("all-projects");
    expect(normalizeChatMessageRecallScope(42)).toBe("default");
  });

  it("boosts current-project hits then re-sorts", () => {
    const tag = "opencode_project_abc";
    const boosted = applyProjectBoost(
      [
        mem({ id: "other", similarity: 0.9, containerTag: "opencode_project_other" }),
        mem({ id: "cur", similarity: 0.88, containerTag: tag }),
      ],
      tag
    );
    expect(boosted[0]!.id).toBe("cur");
    expect(boosted[0]!.similarity).toBeCloseTo(0.93);
    expect(boosted[1]!.similarity).toBe(0.9);
  });

  it("filters by session and age", () => {
    const now = Date.now();
    const filtered = filterRecallResults(
      [
        mem({ id: "a", sessionId: "sess-1", createdAt: now }),
        mem({ id: "b", metadata: { sessionID: "sess-2" }, createdAt: now }),
        mem({ id: "c", createdAt: now - 10 * 86400000 }),
      ],
      { excludeSessionId: "sess-1", createdAfter: now - 5 * 86400000 }
    );
    expect(filtered.map((m) => m.id)).toEqual(["b"]);
  });

  it("selects complementary evidence ahead of paraphrases, without modifying scores", () => {
    const hits = [
      {
        id: "bun",
        memory: "Run tests with Bun",
        similarity: 0.9,
        recallVector: Float32Array.of(1, 0),
      },
      { id: "same", memory: " Run tests with Bun ", similarity: 0.89 },
      {
        id: "again",
        memory: "Bun runs the tests",
        similarity: 0.88,
        recallVector: Float32Array.of(1, 0.01),
      },
      {
        id: "check",
        memory: "Check types before opening a PR",
        similarity: 0.81,
        recallVector: Float32Array.of(0, 1),
      },
    ];
    expect(selectRecallHits(hits, 2).map((h) => h.id)).toEqual(["bun", "check"]);
    expect(selectRecallHits(hits, 4).map((h) => h.id)).toEqual(["bun", "check", "again"]);
    expect(hits[2]!.similarity).toBe(0.88);
    expect(mergeBoth([hits[0]!], [hits[1]!, hits[3]!], 2).map((h) => h.id)).toEqual([
      "bun",
      "check",
    ]);
  });

  it("uses updated time and pinning only for close matches; invalid dates get no bonus", () => {
    const now = Date.UTC(2026, 10, 1);
    const older = { id: "old", memory: "Old", similarity: 0.85, createdAt: now - 365 * 86400000 };
    const newer = {
      id: "new",
      memory: "New",
      similarity: 0.82,
      createdAt: older.createdAt,
      updatedAt: now,
    };
    expect(selectRecallHits([older, newer], 1, now)[0]).toBe(newer);
    expect(selectRecallHits([{ ...older, isPinned: 1 }, newer], 1, now)[0]?.id).toBe("old");
    for (const updatedAt of [NaN, now + 1, now - 30 * 86400000]) {
      expect(selectRecallHits([older, { ...newer, updatedAt }], 1, now)[0]).toBe(older);
    }
    expect(selectRecallHits([older, { ...newer, similarity: 0.78 }], 1, now)[0]).toBe(older);
  });

  it("keeps user limits beyond the bounded diversity pool", () => {
    const hits = Array.from({ length: 80 }, (_, i) => ({
      id: String(i),
      memory: `fact ${i}`,
      similarity: 0.8,
    }));
    expect(selectRecallHits(hits, 60)).toEqual(hits.slice(0, 60));
  });

  it("merges both: relevant first then recent with id dedupe", () => {
    const merged = mergeBoth(
      [mem({ id: "r1", similarity: 0.9 }), mem({ id: "shared", similarity: 0.85 })],
      [mem({ id: "shared", similarity: 1 }), mem({ id: "n1", similarity: 1 }), mem({ id: "n2" })],
      3
    );
    expect(merged.map((m) => m.id)).toEqual(["r1", "shared", "n1"]);
    expect(merged[1]!.similarity).toBe(0.85);
  });
});
