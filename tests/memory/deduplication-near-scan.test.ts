import { describe, expect, it } from "bun:test";
import {
  findNearDuplicateGroups,
  prepareMemoriesForNearDuplicateScan,
} from "../../src/memory/deduplication-service.js";

function vec(...values: number[]): string {
  return JSON.stringify(values);
}

describe("deduplication near-duplicate scan prep", () => {
  it("parses each vector once and groups by container tag", () => {
    const byTag = prepareMemoriesForNearDuplicateScan([
      {
        id: "a",
        content: "alpha",
        container_tag: "tag_a",
        created_at: 1,
        vector_json: vec(1, 0, 0),
      },
      {
        id: "b",
        content: "beta",
        container_tag: "tag_a",
        created_at: 2,
        vector_json: vec(0.99, 0.1, 0),
      },
      {
        id: "c",
        content: "gamma",
        container_tag: "tag_b",
        created_at: 3,
        vector_json: vec(0, 1, 0),
      },
      {
        id: "bad",
        content: "nope",
        container_tag: "tag_a",
        created_at: 4,
        vector_json: "not-json",
      },
    ]);

    expect([...byTag.keys()].sort()).toEqual(["tag_a", "tag_b"]);
    expect(byTag.get("tag_a")?.map((m) => m.id)).toEqual(["a", "b"]);
    expect(byTag.get("tag_b")?.map((m) => m.id)).toEqual(["c"]);
    expect(byTag.get("tag_a")?.[0]?.vector).toBeInstanceOf(Float32Array);
  });

  it("finds near-duplicates without re-parsing and yields during long scans", async () => {
    const byTag = prepareMemoriesForNearDuplicateScan([
      {
        id: "a",
        content: "alpha",
        container_tag: "tag_a",
        created_at: 1,
        vector_json: vec(1, 0, 0),
      },
      {
        id: "b",
        content: "beta",
        container_tag: "tag_a",
        created_at: 2,
        vector_json: vec(0.999, 0.01, 0),
      },
      {
        id: "c",
        content: "other-tag",
        container_tag: "tag_b",
        created_at: 3,
        vector_json: vec(0.999, 0.01, 0),
      },
    ]);

    const groups = await findNearDuplicateGroups(byTag, 0.9, { yieldEvery: 1 });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.representative.id).toBe("a");
    expect(groups[0]?.duplicates.map((d) => d.id)).toEqual(["b"]);
  });
});
