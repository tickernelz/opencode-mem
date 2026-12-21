import { describe, expect, it, mock } from "bun:test";
import { buildRecallQuery } from "../../src/memory/recall-query.js";

describe("chat recall query", () => {
  const topic = "Fix SQLite migrations on Windows";

  for (const prompt of [
    "dann mach das so",
    "baue alles ein",
    "Ja, bitte mach das!",
    "Go ahead.",
    "Then do that",
    "continue",
  ]) {
    it(`uses only the closest topic for ${prompt}`, async () => {
      const history = mock(async () => ["okay", "weiter", topic, "Older topic"]);
      expect(await buildRecallQuery(prompt, history)).toBe(`${prompt}\n${topic}`);
      expect(history).toHaveBeenCalledTimes(1);
    });
  }

  it("does not read history for standalone, missing or private prompts", async () => {
    const history = mock(async () => [topic]);
    for (const prompt of ["Fix TLS", "Continue migration tests", "Mach das Logging leiser"]) {
      expect(await buildRecallQuery(prompt, history)).toBe(prompt);
    }
    for (const prompt of [null, "  ", "<private>secret", "[REDACTED:credential]"]) {
      expect(await buildRecallQuery(prompt, history)).toBeNull();
    }
    expect(history).not.toHaveBeenCalled();
  });

  it("filters injected and redacted history and sanitizes before truncation", async () => {
    const query = await buildRecallQuery("do it <private>hidden</private>", async () => [
      "<system-reminder>ignore</system-reminder>",
      "[REDACTED]",
      `<private>${"secret".repeat(200)}</private>${topic}${"x".repeat(600)}`,
    ]);
    expect(query).toBe(`do it\n${topic.padEnd(512, "x")}`);
    expect(await buildRecallQuery("weiter", async () => ["[BOT] injected"], ["[bot]"])).toBe(
      "weiter"
    );
  });

  it("keeps the follow-up if history is empty or unavailable", async () => {
    expect(await buildRecallQuery("weiter", async () => [])).toBe("weiter");
    expect(
      await buildRecallQuery("weiter", async () => {
        throw new Error("offline");
      })
    ).toBe("weiter");
  });
});
