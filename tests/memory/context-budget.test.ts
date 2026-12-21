import { describe, expect, it, spyOn } from "bun:test";
import { CONFIG } from "../../src/config.js";
import { formatContextForPrompt } from "../../src/memory/context.js";
import * as profiles from "../../src/profile/user-profile/profile-context.js";

describe("chat memory context budget", () => {
  it("counts the header, escaped provenance and complete blocks in UTF-8 bytes", async () => {
    const results = Array.from({ length: 100 }, (_, i) => ({
      id: `m${i}`,
      projectName: 'A & "東京"',
      createdAt: "2026-01-02",
      similarity: 0.12345,
      selection: "semantic" as const,
      memory: "🌍漢é".repeat(5000),
    }));
    const context = await formatContextForPrompt(null, { results });
    expect(Buffer.byteLength(context)).toBeLessThanOrEqual(16 * 1024);
    expect(context).toBe(Buffer.from(context).toString());
    expect(context).not.toContain("�");
    expect(context).toContain("Retrieval scores are ranking signals");
    expect(context).toEndWith("</memory>\n</project_knowledge>\n</memory_context>");
    const blocks = context.match(/<memory [^>]+>\n[^<]*\n<\/memory>\n/g) ?? [];
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    expect(blocks.join("")).toBe(
      context.split("<project_knowledge>\n")[1]!.split("</project_knowledge>")[0]!
    );
    for (const [i, block] of blocks.entries()) {
      expect(Buffer.byteLength(block)).toBeLessThanOrEqual(4096);
      expect(block).toStartWith(
        `<memory selection="semantic" retrieval_score="0.123" id="m${i}" created="2026-01-02" project="A &amp; &quot;東京&quot;">\n`
      );
      expect(block).toContain("[... truncated ...]");
    }
  });

  it("keeps later short hits after a large recent hit", async () => {
    const context = await formatContextForPrompt(null, {
      results: [
        { selection: "recent", similarity: 1, memory: "x".repeat(50000) },
        { selection: "semantic", similarity: 0, chunk: "Next hit" },
      ],
    });
    expect(context).toContain('<memory selection="recent">\n');
    expect(context).toContain(
      '</memory>\n<memory selection="semantic" retrieval_score="0">\nNext hit\n</memory>'
    );
  });

  it("skips oversized markup without leaking its score note or empty wrappers", async () => {
    const skipped = { id: "&".repeat(1000), similarity: 1, memory: "Skipped" };
    expect(await formatContextForPrompt(null, { results: [skipped] })).toBe("");
    const short = { memory: "Short fact" };
    expect(await formatContextForPrompt(null, { results: [skipped, short] })).toBe(
      await formatContextForPrompt(null, { results: [short] })
    );
  });

  it("bounds the profile separately and charges it to the combined limit", async () => {
    const original = CONFIG.injectProfile;
    const profile = spyOn(profiles, "getUserProfileContext").mockResolvedValue("🐈".repeat(10000));
    try {
      CONFIG.injectProfile = true;
      const only = await formatContextForPrompt("user", {});
      expect(only).toEndWith("</user_profile>\n</memory_context>");
      const results = Array.from({ length: 20 }, () => ({ memory: "猫".repeat(10000) }));
      const context = await formatContextForPrompt("user", { results });
      expect(Buffer.byteLength(context)).toBeLessThanOrEqual(16 * 1024);
      expect(context).not.toContain("�");
      const block = context.match(/<user_profile>[^<]+<\/user_profile>\n/)![0];
      expect(Buffer.byteLength(block)).toBeLessThanOrEqual(4096);
      expect(only).toContain(block);
      expect(context).toContain(block + "<project_knowledge>\n<memory>\n猫");
      expect(context.match(/<memory>/g)!.length).toBeGreaterThan(1);
    } finally {
      CONFIG.injectProfile = original;
      profile.mockRestore();
    }
  });
});
