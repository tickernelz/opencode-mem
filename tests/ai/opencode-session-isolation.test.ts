import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  createV2Client,
  generateStructuredOutput,
  isInternalStructuredSession,
  noteStructuredOutputStep,
  setStructuredOutputTimeoutMsForTests,
  STRUCTURED_OUTPUT_MAX_STEPS,
  takeStructuredOutputStepAbortError,
} from "../../src/ai/opencode-provider.js";
import {
  resetStructuredOutputState,
  schema,
  type FetchCall,
  installFetchMock,
} from "./opencode-provider.fixtures.js";

describe("generateStructuredOutput tool isolation (issue #189)", () => {
  let mock: ReturnType<typeof installFetchMock> | undefined;

  beforeEach(() => {
    mock = undefined;
    resetStructuredOutputState();
  });

  afterEach(() => {
    mock?.restore();
    resetStructuredOutputState();
  });

  it("fails closed when structured output is missing and still deletes the session", async () => {
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_no_so" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_no_so/message")) {
        // Simulates a turn that used ordinary tools / no StructuredOutput result.
        return {
          body: {
            info: {},
            parts: [{ type: "tool", tool: "bash" }],
          },
        };
      }
      if (call.method === "DELETE" && call.url.endsWith("/session/ses_no_so")) {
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

    expect(mock.calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(isInternalStructuredSession("ses_no_so")).toBe(false);
  });

  it("times out, aborts, and deletes when the prompt never returns", async () => {
    setStructuredOutputTimeoutMsForTests(50);

    const original = globalThis.fetch;
    const calls: FetchCall[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req =
        input instanceof Request
          ? input
          : new Request(typeof input === "string" ? input : input.toString(), init);
      const url = req.url;
      const method = req.method.toUpperCase();
      let body: unknown = undefined;
      if (method !== "GET" && method !== "HEAD") {
        try {
          const text = await req.text();
          body = text ? JSON.parse(text) : undefined;
        } catch {
          body = undefined;
        }
      }
      calls.push({ url, method, body });
      if (method === "POST" && url.endsWith("/session")) {
        return new Response(JSON.stringify({ id: "ses_hang" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "POST" && url.includes("/session/ses_hang/message")) {
        // Never resolves — simulates an unbounded agent/tool loop.
        return await new Promise<Response>(() => {});
      }
      if (method === "POST" && url.includes("/session/ses_hang/abort")) {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "DELETE" && url.includes("/session/ses_hang")) {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;
    mock = {
      calls,
      restore: () => {
        globalThis.fetch = original;
      },
    };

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
    ).rejects.toThrow(/structured-output timed out after 50ms/);

    expect(calls.some((c) => c.method === "POST" && c.url.includes("/abort"))).toBe(true);
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(isInternalStructuredSession("ses_hang")).toBe(false);
  });

  it("uses the configured timeout (setStructuredOutputTimeoutConfig) with no test override", async () => {
    // No setStructuredOutputTimeoutMsForTests call: the value injected by the
    // plugin init (CONFIG.opencodeTimeoutMs) must drive the inner timeout.
    const { setStructuredOutputTimeoutConfig } = await import("../../src/ai/opencode-provider.js");
    setStructuredOutputTimeoutConfig(40);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req =
        input instanceof Request
          ? input
          : new Request(typeof input === "string" ? input : input.toString(), init);
      const url = req.url;
      const method = req.method.toUpperCase();
      if (method === "POST" && url.endsWith("/session")) {
        return new Response(JSON.stringify({ id: "ses_config_timeout" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "POST" && url.includes("/session/ses_config_timeout/message")) {
        return await new Promise<Response>(() => {});
      }
      if (method === "POST" && url.includes("/abort")) {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "DELETE") {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;
    mock = {
      calls: [],
      restore: () => {
        globalThis.fetch = originalFetch;
      },
    };

    try {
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
      ).rejects.toThrow(/structured-output timed out after 40ms/);
    } finally {
      setStructuredOutputTimeoutConfig(90_000);
    }
  });

  it("includes actionable provider-loop guidance in the timeout error", async () => {
    setStructuredOutputTimeoutMsForTests(20);

    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req =
        input instanceof Request
          ? input
          : new Request(typeof input === "string" ? input : input.toString(), init);
      const url = req.url;
      const method = req.method.toUpperCase();
      if (method === "POST" && url.endsWith("/session")) {
        return new Response(JSON.stringify({ id: "ses_timeout_msg" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "POST" && url.includes("/session/ses_timeout_msg/message")) {
        return await new Promise<Response>(() => {});
      }
      if (method === "POST" && url.includes("/abort")) {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "DELETE") {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;
    mock = {
      calls: [],
      restore: () => {
        globalThis.fetch = original;
      },
    };

    const client = createV2Client("http://127.0.0.1:9999");
    await expect(
      generateStructuredOutput({
        client,
        providerID: "anthropic",
        modelID: "claude-haiku-4-5-20251001",
        systemPrompt: "s",
        userPrompt: "u",
        schema,
      })
    ).rejects.toThrow(/memoryModel \+ memoryApiUrl fallback/);
  });

  it("noteStructuredOutputStep aborts after STRUCTURED_OUTPUT_MAX_STEPS on a live session (#278)", async () => {
    setStructuredOutputTimeoutMsForTests(5_000);

    let releasePrompt!: (value: Response) => void;
    const promptGate = new Promise<Response>((resolve) => {
      releasePrompt = resolve;
    });

    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req =
        input instanceof Request
          ? input
          : new Request(typeof input === "string" ? input : input.toString(), init);
      const url = req.url;
      const method = req.method.toUpperCase();
      if (method === "POST" && url.endsWith("/session")) {
        return new Response(JSON.stringify({ id: "ses_steps" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "POST" && url.includes("/session/ses_steps/message")) {
        return await promptGate;
      }
      if (method === "POST" && url.includes("/abort")) {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "DELETE") {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;
    mock = {
      calls: [],
      restore: () => {
        globalThis.fetch = original;
      },
    };

    const client = createV2Client("http://127.0.0.1:9999");
    const pending = generateStructuredOutput({
      client,
      providerID: "anthropic",
      modelID: "claude-haiku-4-5-20251001",
      systemPrompt: "s",
      userPrompt: "u",
      schema,
    });

    // Wait until the internal session is marked.
    for (let i = 0; i < 50 && !isInternalStructuredSession("ses_steps"); i++) {
      await Bun.sleep(10);
    }
    expect(isInternalStructuredSession("ses_steps")).toBe(true);

    expect(noteStructuredOutputStep("ses_steps")).toEqual({
      tracked: true,
      steps: 1,
      shouldAbort: false,
    });
    expect(noteStructuredOutputStep("ses_steps")).toEqual({
      tracked: true,
      steps: 2,
      shouldAbort: false,
    });
    expect(noteStructuredOutputStep("ses_steps")).toEqual({
      tracked: true,
      steps: 3,
      shouldAbort: true,
    });
    expect(STRUCTURED_OUTPUT_MAX_STEPS).toBe(2);

    releasePrompt(
      new Response(
        JSON.stringify({
          info: { error: { name: "AbortError", data: { message: "Aborted" } } },
          parts: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    await expect(pending).rejects.toThrow(/aborted after 3 steps/);
    expect(takeStructuredOutputStepAbortError("ses_steps")).toBeUndefined();
  });

  it("tracks internal session IDs only while the prompt is in flight", async () => {
    let sawDuringPrompt = false;
    mock = installFetchMock((call) => {
      if (call.method === "POST" && call.url.endsWith("/session")) {
        return { body: { id: "ses_track" } };
      }
      if (call.method === "POST" && call.url.includes("/session/ses_track/message")) {
        sawDuringPrompt = isInternalStructuredSession("ses_track");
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
    });

    expect(sawDuringPrompt).toBe(true);
    expect(isInternalStructuredSession("ses_track")).toBe(false);
  });
});
