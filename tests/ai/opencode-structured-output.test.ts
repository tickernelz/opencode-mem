import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  createV2Client,
  generateStructuredOutput,
  isInternalStructuredSession,
  shouldUseOpencodeTextJson,
  STRUCTURED_OUTPUT_AGENT,
  STRUCTURED_OUTPUT_DEFAULT_RETRY_COUNT,
  STRUCTURED_OUTPUT_METADATA,
  STRUCTURED_OUTPUT_PERMISSIONS,
  STRUCTURED_OUTPUT_TOOLS,
} from "../../src/ai/opencode-provider.js";
import {
  resetStructuredOutputState,
  schema,
  installFetchMock,
} from "./opencode-provider.fixtures.js";

describe("generateStructuredOutput", () => {
  let mock: ReturnType<typeof installFetchMock> | undefined;

  beforeEach(() => {
    mock = undefined;
    resetStructuredOutputState();
  });

  afterEach(() => {
    mock?.restore();
    resetStructuredOutputState();
  });

  it("posts schema without noReply and returns parsed structured output", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_test_1" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_test_1/message")) {
        return {
          body: {
            info: { structured_output: { topic: "auth", count: 3 } },
            parts: [],
          },
        };
      }
      if (call.method === "DELETE" && call.url.endsWith("/session/ses_test_1")) {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    const result = await generateStructuredOutput({
      client,
      providerID: "github-copilot",
      modelID: "gpt-4o-mini",
      systemPrompt: "system",
      userPrompt: "user",
      schema,
    });

    expect(result).toEqual({ topic: "auth", count: 3 });

    const createCall = mock.calls.find((c) => c.method === "POST" && c.url.endsWith("/session"));
    expect(createCall).toBeDefined();
    const createBody = createCall!.body as Record<string, unknown>;
    expect(createBody.permission).toEqual(STRUCTURED_OUTPUT_PERMISSIONS);
    expect(createBody.metadata).toEqual(STRUCTURED_OUTPUT_METADATA);

    const promptCall = mock.calls.find((c) => c.url.includes("/session/ses_test_1/message"));
    expect(promptCall).toBeDefined();
    const promptBody = promptCall!.body as Record<string, unknown>;
    expect(promptBody.model).toEqual({
      providerID: "github-copilot",
      modelID: "gpt-4o-mini",
    });
    expect(promptBody.system).toBe("system");
    expect(promptBody.agent).toBe(STRUCTURED_OUTPUT_AGENT);
    expect(promptBody.tools).toEqual(STRUCTURED_OUTPUT_TOOLS);
    expect(promptBody).not.toHaveProperty("noReply");
    const format = promptBody.format as Record<string, unknown>;
    expect(format.type).toBe("json_schema");
    expect(format.schema).toBeDefined();
    expect(format.retryCount).toBe(STRUCTURED_OUTPUT_DEFAULT_RETRY_COUNT);

    const deleteCall = mock.calls.find((c) => c.method === "DELETE");
    expect(deleteCall).toBeDefined();
    expect(deleteCall!.url.endsWith("/session/ses_test_1")).toBe(true);
    expect(isInternalStructuredSession("ses_test_1")).toBe(false);
  });

  it("uses text-JSON (no format:json_schema) for anthropic / claude-auth (#278)", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_anthropic_text" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_anthropic_text/message")) {
        return {
          body: {
            info: {},
            parts: [
              {
                type: "text",
                text: '```json\n{"topic":"claude-auth","count":2}\n```',
              },
            ],
          },
        };
      }
      if (call.method === "DELETE") {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    const result = await generateStructuredOutput({
      client,
      providerID: "anthropic",
      modelID: "claude-haiku-4-5-20251001",
      systemPrompt: "system",
      userPrompt: "user",
      schema,
    });

    expect(result).toEqual({ topic: "claude-auth", count: 2 });
    expect(shouldUseOpencodeTextJson("anthropic")).toBe(true);
    expect(shouldUseOpencodeTextJson("google")).toBe(true);
    expect(shouldUseOpencodeTextJson("google/gemini-3.8-flash")).toBe(true);
    expect(shouldUseOpencodeTextJson("github-copilot")).toBe(false);

    const promptCall = mock.calls.find((c) =>
      c.url.includes("/session/ses_anthropic_text/message")
    );
    expect(promptCall).toBeDefined();
    const promptBody = promptCall!.body as Record<string, unknown>;
    expect(promptBody.format).toBeUndefined();
    expect(promptBody.tools).toEqual({ "*": false });
    expect(promptBody.noReply).toBe(false);
    expect(String(promptBody.system)).toContain("JSON Schema");
  });

  it("forwards variant inside format:json_schema path", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_variant_1" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_variant_1/message")) {
        return {
          body: {
            info: { structured_output: { topic: "auth", count: 3 } },
            parts: [],
          },
        };
      }
      if (call.method === "DELETE" && call.url.endsWith("/session/ses_variant_1")) {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await generateStructuredOutput({
      client,
      providerID: "newapi",
      modelID: "grok-4.7",
      variant: "xhigh",
      systemPrompt: "system",
      userPrompt: "user",
      schema,
    });

    const promptCall = mock.calls.find((c) => c.url.includes("/session/ses_variant_1/message"));
    const promptBody = promptCall!.body as Record<string, unknown>;
    // V1 SDK SessionPromptData.body: model has no variant; a sibling
    // top-level `variant` field carries it.
    expect(promptBody.model).toEqual({ providerID: "newapi", modelID: "grok-4.7" });
    expect(promptBody.variant).toBe("xhigh");
  });

  it("omits the variant key when not provided (json_schema and text-json paths)", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_novariant" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_novariant/message")) {
        return {
          body: {
            info: { structured_output: { topic: "auth", count: 3 } },
            parts: [],
          },
        };
      }
      if (call.method === "DELETE" && call.url.endsWith("/session/ses_novariant")) {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await generateStructuredOutput({
      client,
      providerID: "newapi",
      modelID: "grok-4.7",
      systemPrompt: "system",
      userPrompt: "user",
      schema,
    });

    const promptCall = mock.calls.find((c) => c.url.includes("/session/ses_novariant/message"));
    const promptBody = promptCall!.body as Record<string, unknown>;
    expect(promptBody).not.toHaveProperty("variant");
    expect(promptBody.model).toEqual({ providerID: "newapi", modelID: "grok-4.7" });
  });

  it("forwards variant on the anthropic text-json path as a top-level body field", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_anthropic_variant" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_anthropic_variant/message")) {
        return {
          body: {
            info: {},
            parts: [{ type: "text", text: '{"topic":"auth","count":3}' }],
          },
        };
      }
      if (call.method === "DELETE" && call.url.endsWith("/session/ses_anthropic_variant")) {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await generateStructuredOutput({
      client,
      providerID: "anthropic",
      modelID: "claude-haiku-4-5",
      variant: "high",
      systemPrompt: "system",
      userPrompt: "user",
      schema,
    });

    const promptCall = mock.calls.find((c) =>
      c.url.includes("/session/ses_anthropic_variant/message")
    );
    const promptBody = promptCall!.body as Record<string, unknown>;
    expect(promptBody.model).toEqual({ providerID: "anthropic", modelID: "claude-haiku-4-5" });
    expect(promptBody.variant).toBe("high");
  });

  it("rejects with full info.error details when opencode reports an assistant error", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_err" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_err/message")) {
        return {
          body: {
            info: {
              error: {
                name: "StructuredOutputError",
                data: {
                  message: "schema validation failed",
                  statusCode: 400,
                  providerID: "anthropic",
                  prompt: "secret prompt fragment",
                },
              },
            },
            parts: [],
          },
        };
      }
      if (call.method === "DELETE") {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await expect(
      generateStructuredOutput({
        client,
        providerID: "anthropic",
        modelID: "claude-haiku-4-5",
        systemPrompt: "s",
        userPrompt: "u",
        schema,
      })
    ).rejects.toThrow(
      /StructuredOutputError: schema validation failed; details=.*"statusCode":400.*"providerID":"anthropic"/
    );

    await generateStructuredOutput({
      client,
      providerID: "anthropic",
      modelID: "claude-haiku-4-5",
      systemPrompt: "s",
      userPrompt: "u",
      schema,
    }).catch((error: unknown) => {
      expect(String(error)).not.toContain("secret prompt fragment");
    });

    expect(mock.calls.find((c) => c.method === "DELETE")).toBeDefined();
  });

  it("rejects when info.structured is missing", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_empty" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_empty/message")) {
        return { body: { info: {}, parts: [] } };
      }
      if (call.method === "DELETE") {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await expect(
      generateStructuredOutput({
        client,
        providerID: "github-copilot",
        modelID: "gpt-4o-mini",
        systemPrompt: "s",
        userPrompt: "u",
        schema,
      })
    ).rejects.toThrow(/no structured output/);
  });

  it("rejects when session.create returns no id", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: {} };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await expect(
      generateStructuredOutput({
        client,
        providerID: "anthropic",
        modelID: "claude-haiku-4-5",
        systemPrompt: "s",
        userPrompt: "u",
        schema,
      })
    ).rejects.toThrow(/session\.create returned no session id/);
  });

  it("swallows session.delete failure and still returns success", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_delfail" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_delfail/message")) {
        return {
          body: {
            info: { structured_output: { topic: "x", count: 1 } },
            parts: [],
          },
        };
      }
      if (call.method === "DELETE") {
        return { status: 500, body: { error: "boom" } };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    const result = await generateStructuredOutput({
      client,
      providerID: "github-copilot",
      modelID: "gpt-4o-mini",
      systemPrompt: "s",
      userPrompt: "u",
      schema,
    });
    expect(result).toEqual({ topic: "x", count: 1 });
  });

  it("attempts session.delete even when prompt fails", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_promptfail" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_promptfail/message")) {
        return {
          body: {
            info: {
              error: {
                name: "ProviderAuthError",
                data: { message: "not authenticated" },
              },
            },
            parts: [],
          },
        };
      }
      if (call.method === "DELETE") {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await expect(
      generateStructuredOutput({
        client,
        providerID: "anthropic",
        modelID: "claude-haiku-4-5",
        systemPrompt: "s",
        userPrompt: "u",
        schema,
      })
    ).rejects.toThrow(/ProviderAuthError/);

    expect(mock.calls.find((c) => c.method === "DELETE")).toBeDefined();
  });

  it("forwards retryCount inside format when provided", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_retry" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_retry/message")) {
        return {
          body: {
            info: { structured_output: { topic: "x", count: 1 } },
            parts: [],
          },
        };
      }
      if (call.method === "DELETE") {
        return { body: true };
      }
      throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
    });

    const client = createV2Client("http://127.0.0.1:9999");
    await generateStructuredOutput({
      client,
      providerID: "github-copilot",
      modelID: "gpt-4o-mini",
      systemPrompt: "s",
      userPrompt: "u",
      schema,
      retryCount: 2,
    });

    const promptCall = mock.calls.find((c) => c.url.includes("/session/ses_retry/message"));
    const format = (promptCall!.body as Record<string, unknown>).format as
      Record<string, unknown> | undefined;
    expect(format?.retryCount).toBe(2);
  });
});
