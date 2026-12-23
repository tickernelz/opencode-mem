import { describe, expect, it } from "bun:test";
import {
  distanceToSimilarity,
  escapeLikePattern,
  formatTagsForEmbedding,
  parseSessionIdFromMetadata,
  tokenizeChatQuery,
  tokenizeQueryText,
} from "../../src/storage/turso/vector-utils.js";

describe("turso vector utils", () => {
  it("clamps cosine distance float artifacts into [0, 1] similarity", () => {
    expect(distanceToSimilarity(0)).toBe(1);
    expect(distanceToSimilarity(1)).toBe(0);
    expect(distanceToSimilarity(-1e-14)).toBe(1);
    expect(distanceToSimilarity(2)).toBe(0);
    expect(distanceToSimilarity(Number.NaN)).toBe(0);
  });

  it("formats tag embedding text consistently", () => {
    expect(formatTagsForEmbedding(["auth", "jwt"])).toBe("Topics: auth, jwt");
  });

  it("keeps literal identifiers and deduplicates technical parts before limiting chat tokens", () => {
    const tokens = tokenizeChatQuery(
      "`HTTPServerId()` http_server_id http-server-id src/client.ts C++ C# ERR_42"
    );
    expect(tokens).toEqual(
      expect.arrayContaining([
        "httpserverid",
        "http_server_id",
        "http-server-id",
        "http",
        "server",
        "id",
        "src/client.ts",
        "client",
        "ts",
        "c++",
        "c#",
        "err_42",
      ])
    );
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(tokenizeChatQuery("same ".repeat(32) + "readFile")).toEqual([
      "readfile",
      "same",
      "read",
      "file",
    ]);
    expect(tokenizeChatQuery("x".repeat(500))).toEqual([]);
    expect(tokenizeChatQuery("why does the local build fail with ECONNREFUSED?")[0]).toBe(
      "econnrefused"
    );
    expect(
      tokenizeChatQuery(Array.from({ length: 50 }, (_, i) => `arg${i}`).join(" "))
    ).toHaveLength(16);
  });

  it("tokenizes query text and escapes LIKE wildcards", () => {
    expect(tokenizeQueryText("Hello, world_test")).toEqual(["hello", "world", "test"]);
    expect(tokenizeQueryText("目前mem 跳过捕获的原因是否正常")).toEqual([
      "目前",
      "mem",
      "跳过捕获的原因是否正常",
    ]);
    expect(tokenizeQueryText("How does the `useAuth()` hook work?")).toEqual([
      "how",
      "does",
      "the",
      "useauth",
      "hook",
      "work",
    ]);
    expect(tokenizeQueryText('"rate limit" (Redis): C++ C#!')).toEqual([
      "rate",
      "limit",
      "redis",
      "c++",
      "c#",
    ]);
    expect(escapeLikePattern("100%_done")).toBe("100\\%\\_done");
    expect(parseSessionIdFromMetadata(JSON.stringify({ sessionID: "s1" }))).toBe("s1");
    expect(parseSessionIdFromMetadata("{bad")).toBeNull();
  });
});
