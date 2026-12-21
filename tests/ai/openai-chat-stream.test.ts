import { afterEach, describe, expect, it } from "bun:test";
import {
  isStreamRequiredError,
  parseChatCompletionStream,
} from "../../src/ai/providers/openai-chat-completion.js";
import { toolSchema, makeProvider } from "./openai-chat.fixtures.js";

describe("OpenAIChatCompletionProvider", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("detects non-stream-required API errors", () => {
    expect(isStreamRequiredError(400, "Non-stream chat request is currently not supported")).toBe(
      true
    );
    expect(isStreamRequiredError(400, "endpoint only supports streaming")).toBe(true);
    expect(isStreamRequiredError(400, "unsupported_value temperature")).toBe(false);
    expect(isStreamRequiredError(401, "Non-stream chat request is currently not supported")).toBe(
      false
    );
  });

  it("parses SSE tool-call deltas into a non-streaming response shape", async () => {
    const validArguments = JSON.stringify({
      preferences: [],
      patterns: [],
      workflows: [],
      codingStyle: {},
      domainKnowledge: [],
    });
    const sse = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-1",
                  type: "function",
                  function: { name: "save_memories", arguments: "" },
                },
              ],
            },
          },
        ],
      })}`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: validArguments.slice(0, 20) } }],
            },
          },
        ],
      })}`,
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: validArguments.slice(20) } }],
            },
          },
        ],
      })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
      "data: [DONE]",
    ].join("\n");

    const parsed = (await parseChatCompletionStream({
      text: async () => sse,
    } as Response)) as {
      choices: Array<{ message: { tool_calls?: Array<{ function: { arguments: string } }> } }>;
    };

    expect(parsed.choices[0]?.message.tool_calls?.[0]?.function.arguments).toBe(validArguments);
  });

  it("retries with stream:true when non-streaming chat is rejected", async () => {
    const validArguments = JSON.stringify({
      preferences: [],
      patterns: [],
      workflows: [],
      codingStyle: {},
      domainKnowledge: [],
    });
    const requestBodies: Array<Record<string, unknown>> = [];
    const sse = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-1",
                  type: "function",
                  function: { name: "save_memories", arguments: validArguments },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      })}`,
      "data: [DONE]",
    ].join("\n");

    let callCount = 0;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      requestBodies.push(body);
      callCount++;
      if (callCount === 1) {
        return {
          ok: false,
          status: 400,
          statusText: "Bad Request",
          text: async () => "Non-stream chat request is currently not supported",
          json: async () => ({}),
        } as Response;
      }
      return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;

    const result = await makeProvider({ apiUrl: "https://api.example.com/v1" }).executeToolCall(
      "system",
      "user",
      toolSchema,
      "session-id"
    );

    expect(result.success).toBe(true);
    expect(callCount).toBe(2);
    expect(requestBodies[0]?.stream).toBeUndefined();
    expect(requestBodies[1]?.stream).toBe(true);
  });
});
