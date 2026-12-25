import { describe, expect, it } from "bun:test";
import {
  buildBoundedSummaryPrompt,
  buildMarkdownContext,
  extractAIContent,
  getAutoCaptureMarkdownBudget,
} from "../../src/capture/auto-capture.js";
import { getPromptResponse } from "../../src/capture/capture-context.js";
import { CONFIG } from "../../src/config.js";
import { utf8ByteLength } from "../../src/shared/utils/context-limit.js";

describe("buildMarkdownContext budgeting (#232)", () => {
  it("leaves small contexts unchanged", () => {
    const context = buildMarkdownContext(
      "Fix the bug",
      ["Done. Updated the handler."],
      [{ name: "edit", input: "file.ts" }],
      "Prior memory",
      131072
    );

    expect(context).toContain("## User Request");
    expect(context).toContain("Fix the bug");
    expect(context).toContain("Done. Updated the handler.");
    expect(context).toContain("## Tools Used");
    expect(context).not.toContain("truncated to autoCaptureMaxContextBytes");
  });

  it("truncates oversized AI responses within the total budget", () => {
    const hugeAi = "A".repeat(50_000);
    const maxBytes = 8_192;
    const context = buildMarkdownContext("short request", [hugeAi], [], null, maxBytes);

    expect(utf8ByteLength(context)).toBeLessThanOrEqual(maxBytes);
    expect(context).toContain("short request");
    expect(context).toContain("truncated to autoCaptureMaxContextBytes");
  });

  it("prefers newer AI responses when multiple turns exceed the budget", () => {
    const older = "OLD-" + "x".repeat(4_000);
    const newer = "NEW-" + "y".repeat(4_000);
    const maxBytes = 3_000;
    const context = buildMarkdownContext("q", [older, newer], [], null, maxBytes);

    expect(utf8ByteLength(context)).toBeLessThanOrEqual(maxBytes);
    expect(context).toContain("NEW-");
    // Older content may be dropped entirely once the newest turn fills the budget.
    expect(context.includes("OLD-") && !context.includes("NEW-")).toBe(false);
  });

  it("preserves section order: memory, user, AI, tools", () => {
    const context = buildMarkdownContext(
      "request",
      ["response"],
      [{ name: "bash", input: "ls" }],
      "memory",
      131072
    );

    const memoryIdx = context.indexOf("## Previous Memory Context");
    const userIdx = context.indexOf("## User Request");
    const aiIdx = context.indexOf("## AI Response");
    const toolsIdx = context.indexOf("## Tools Used");

    expect(memoryIdx).toBeGreaterThanOrEqual(0);
    expect(userIdx).toBeGreaterThan(memoryIdx);
    expect(aiIdx).toBeGreaterThan(userIdx);
    expect(toolsIdx).toBeGreaterThan(aiIdx);
  });

  it("guarantees the total UTF-8 size never exceeds the configured limit", () => {
    const context = buildMarkdownContext(
      "U".repeat(20_000),
      ["A".repeat(40_000), "B".repeat(40_000)],
      [{ name: "read", input: "x".repeat(100) }],
      "M".repeat(500),
      10_000
    );

    expect(utf8ByteLength(context)).toBeLessThanOrEqual(10_000);
  });

  it("reserves request space for prompts, schemas, and model output", () => {
    const totalBudget = 131_072;
    const markdownBudget = getAutoCaptureMarkdownBudget(totalBudget);
    const context = buildMarkdownContext(
      "request",
      ["A".repeat(totalBudget)],
      [],
      null,
      markdownBudget
    );
    const systemPrompt = "system instructions";
    const schema = { type: "object", properties: { summary: { type: "string" } } };
    const userPrompt = buildBoundedSummaryPrompt(context, systemPrompt, schema, totalBudget);

    expect(markdownBudget).toBeLessThan(totalBudget);
    expect(utf8ByteLength(userPrompt)).toBeLessThan(totalBudget);
    expect(userPrompt).toContain("truncated to autoCaptureMaxContextBytes");
  });
});

describe("extractAIContent tool calls", () => {
  it("extracts tool names from v2-shaped parts", () => {
    const { toolCalls } = extractAIContent([
      {
        info: { role: "assistant" },
        parts: [
          {
            type: "tool",
            id: "t1",
            name: "bash",
            state: { status: "completed", input: { command: "ls" } },
          },
        ],
      },
    ]);

    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]?.name).toBe("bash");
    expect(toolCalls[0]?.input).toContain('command: "ls"');
  });

  it("keeps extracting tool names from v1-shaped parts", () => {
    const { toolCalls } = extractAIContent([
      {
        info: { role: "assistant" },
        parts: [
          {
            type: "tool",
            callID: "call_1",
            tool: "read",
            state: { input: { path: "/tmp/x" } },
          },
        ],
      },
    ]);

    expect(toolCalls[0]?.name).toBe("read");
  });

  it("falls back to unknown when a tool part has no name", () => {
    const { toolCalls } = extractAIContent([
      {
        info: { role: "assistant" },
        parts: [{ type: "tool", state: { input: {} } }],
      },
    ]);

    expect(toolCalls[0]?.name).toBe("unknown");
  });
});

describe("getPromptResponse", () => {
  const user = (id: string, text: string, synthetic = false) => ({
    info: { id, role: "user" },
    parts: [{ type: "text", text, synthetic }],
  });
  const assistant = (id: string, text: string) => ({
    info: { id, role: "assistant" },
    parts: [{ type: "text", text }],
  });

  it("ends an answer at the next prompt of the user, not at a notice of the host", () => {
    const messages = [
      user("1", "first"),
      assistant("2", "a"),
      user("3", "New skills are available", true),
      assistant("4", "b"),
      user("5", "<system-reminder>Go on</system-reminder>"),
      assistant("6", "c"),
      user("7", "second"),
      assistant("8", "d"),
    ];

    expect(getPromptResponse(messages, "1")?.textResponses).toEqual(["a", "b", "c"]);
    expect(getPromptResponse(messages, "7")?.textResponses).toEqual(["d"]);
  });

  it("ends an answer at injected prompts when those are recorded as prompts", () => {
    const messages = [
      user("1", "first"),
      assistant("2", "a"),
      user("3", "New skills are available", true),
      assistant("4", "b"),
      user("5", "<system-reminder>Go on</system-reminder>"),
      assistant("6", "c"),
    ];
    const original = CONFIG.chatMessage.filterInjectedPrompts;
    CONFIG.chatMessage.filterInjectedPrompts = false;
    try {
      expect(getPromptResponse(messages, "1")?.textResponses).toEqual(["a", "b"]);
      expect(getPromptResponse(messages, "5")?.textResponses).toEqual(["c"]);
    } finally {
      CONFIG.chatMessage.filterInjectedPrompts = original;
    }
  });

  it("reads a background result as a tool outcome, but not as an answer of its own", () => {
    const result = user(
      "3",
      '<background-result kind="shell">\n2 tests failed\n</background-result>',
      true
    );
    const answer = getPromptResponse(
      [user("1", "test it"), assistant("2", "Started"), result],
      "1"
    );

    expect(answer?.toolCalls).toHaveLength(1);
    expect(answer?.toolCalls[0]).toMatchObject({ name: "background result", status: "completed" });
    expect(answer?.toolCalls[0]?.output).toContain("2 tests failed");
    expect(getPromptResponse([user("1", "test it"), result], "1")).toBeUndefined();
  });
});
