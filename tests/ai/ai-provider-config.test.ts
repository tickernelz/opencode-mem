import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMemoryProviderConfig } from "../../src/ai/provider-config.js";
import { applySafeExtraParams } from "../../src/ai/providers/base-provider.js";
import { OpenAIChatCompletionProvider } from "../../src/ai/providers/openai-chat-completion.js";
import { OpenAIResponsesProvider } from "../../src/ai/providers/openai-responses.js";
import type { ChatCompletionTool } from "../../src/ai/tools/tool-schema.js";

const toolSchema: ChatCompletionTool = {
  type: "function",
  function: {
    name: "save_memory",
    description: "Save memory",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
};

class FakeSessionManager {
  private readonly session = { id: "session-1" };
  private readonly messages: any[] = [];

  getSession(): null {
    return null;
  }

  createSession(): { id: string } {
    return this.session;
  }

  getMessages(): any[] {
    return this.messages;
  }

  getLastSequence(): number {
    return this.messages.length - 1;
  }

  addMessage(message: any): void {
    this.messages.push(message);
  }

  updateSession(): void {}
}

describe("AI provider config", () => {
  const originalFetch = globalThis.fetch;
  const originalLogFileEnv = process.env.OPENCODE_MEM_LOG_FILE;
  const logDir = mkdtempSync(join(tmpdir(), "opencode-mem-logs-"));
  const logFile = join(logDir, "opencode-mem.log");

  process.env.OPENCODE_MEM_LOG_FILE = logFile;

  beforeEach(() => {
    rmSync(logFile, { force: true });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterAll(() => {
    if (originalLogFileEnv === undefined) {
      delete process.env.OPENCODE_MEM_LOG_FILE;
    } else {
      process.env.OPENCODE_MEM_LOG_FILE = originalLogFileEnv;
    }
    rmSync(logDir, { recursive: true, force: true });
  });

  it("builds provider config with memoryTemperature from runtime config", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryModel: "gpt-5-nano",
      memoryApiUrl: "https://api.openai.com/v1",
      memoryApiKey: "sk-test",
      memoryTemperature: false,
      autoCaptureMaxIterations: 7,
      autoCaptureIterationTimeout: 1234,
    });

    expect(providerConfig).toEqual({
      model: "gpt-5-nano",
      apiUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
      memoryTemperature: false,
      forceToolChoice: undefined,
      maxIterations: 7,
      iterationTimeout: 1234,
    });
  });

  it("builds provider config with forceToolChoice from runtime config", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryModel: "deepseek-v4-flash",
      memoryApiUrl: "https://openrouter.ai/api/v1",
      memoryApiKey: "sk-test",
      forceToolChoice: false,
    });

    expect(providerConfig.forceToolChoice).toBe(false);
  });

  it("rejects placeholder API keys before a provider request is built", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryModel: "gpt-4o-mini",
        memoryApiUrl: "https://api.openai.com/v1",
        memoryApiKey: "sk-...",
      })
    ).toThrow("replace the placeholder memoryApiKey value");
  });

  it("reports each missing manual provider field before a provider request is built", () => {
    expect(() => buildMemoryProviderConfig({})).toThrow(
      "missing memoryModel; missing memoryApiUrl; missing memoryApiKey"
    );
  });

  it("reports missing fields and placeholder API key together", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryApiKey: "sk-...",
      })
    ).toThrow(
      "missing memoryModel; missing memoryApiUrl; replace the placeholder memoryApiKey value"
    );
  });

  it("requires an API key for manual provider endpoints", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryModel: "gpt-4o-mini",
        memoryApiUrl: "https://api.openai.com/v1",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds orcarouter config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "orcarouter",
      memoryApiKey: "sk-orca-test",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "sk-orca-test",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the orcarouter provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "orcarouter",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds atlas-cloud config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "atlas-cloud",
      memoryApiKey: "atlas-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "atlas-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the atlas-cloud provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "atlas-cloud",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds cheaper-inference config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "cheaper-inference",
      memoryApiKey: "ci-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "ci-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the cheaper-inference provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "cheaper-inference",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds api-route config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "api-route",
      memoryApiKey: "route-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "route-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the api-route provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "api-route",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds runcrate config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "runcrate",
      memoryApiKey: "runcrate-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "runcrate-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the runcrate provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "runcrate",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds cloudgpu config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "cloudgpu",
      memoryApiKey: "cloudgpu-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "cloudgpu-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the cloudgpu provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "cloudgpu",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds standardcompute config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "standardcompute",
      memoryApiKey: "standardcompute-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "standardcompute-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the standardcompute provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "standardcompute",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds martllm config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "martllm",
      memoryApiKey: "martllm-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "martllm-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the martllm provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "martllm",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds aigrow config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "aigrow",
      memoryApiKey: "aigrow-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "aigrow-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("builds teamorouter config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "teamorouter",
      memoryApiKey: "teamorouter-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "teamorouter-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the aigrow provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "aigrow",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("still requires an API key for the teamorouter provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "teamorouter",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds onomeo config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "onomeo",
      memoryApiKey: "onomeo-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "onomeo-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the onomeo provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "onomeo",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds llmtr config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "llmtr",
      memoryApiKey: "llmtr-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "llmtr-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the llmtr provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "llmtr",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds morse config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "morse",
      memoryApiKey: "morse-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "morse-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the morse provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "morse",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds worldrouter config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "worldrouter",
      memoryApiKey: "worldrouter-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "worldrouter-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the worldrouter provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "worldrouter",
      })
    ).toThrow("missing memoryApiKey");
  });

  it("builds requesty config from only an API key, defaulting model and endpoint", () => {
    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "requesty",
      memoryApiKey: "requesty-test-key",
    });

    expect(providerConfig).toEqual({
      model: "",
      apiUrl: "",
      apiKey: "requesty-test-key",
      forceToolChoice: undefined,
      maxIterations: undefined,
      iterationTimeout: undefined,
    });
  });

  it("still requires an API key for the requesty provider", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "requesty",
      })
    ).toThrow("missing memoryApiKey");
  });

  it.each([undefined, "   "])("omits Authorization for a loopback key of %j", async (key) => {
    let headers: Headers | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      headers = new Headers(init?.headers);
      return new Response("Bad request", { status: 400 });
    }) as typeof fetch;
    const config = buildMemoryProviderConfig({
      memoryProvider: "openai-chat",
      memoryModel: "default",
      memoryApiUrl: "http://127.0.0.1:8000/v1",
      memoryApiKey: key,
    });
    const provider = new OpenAIChatCompletionProvider(config, new FakeSessionManager() as any);

    await provider.executeToolCall("system", "user", toolSchema, "session-id");

    expect(headers?.has("Authorization")).toBe(false);
  });

  it.each([undefined, "   "])("requires a nonblank key for remote openai-chat (%j)", (key) => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "openai-chat",
        memoryModel: "gpt-4o-mini",
        memoryApiUrl: "https://api.openai.com/v1",
        memoryApiKey: key,
      })
    ).toThrow("missing memoryApiKey");
  });

  it("rejects a placeholder API key for openai-chat on a loopback server", () => {
    expect(() =>
      buildMemoryProviderConfig({
        memoryProvider: "openai-chat",
        memoryModel: "default",
        memoryApiUrl: "http://localhost:8000/v1",
        memoryApiKey: "sk-...",
      })
    ).toThrow("replace the placeholder memoryApiKey value");
  });

  it("omits temperature for openai-chat when memoryTemperature is false", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return {
        ok: false,
        status: 400,
        statusText: "Bad Request",
        text: async () => "bad request",
      } as Response;
    }) as typeof fetch;

    const provider = new OpenAIChatCompletionProvider(
      {
        model: "gpt-5-nano",
        apiUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        memoryTemperature: false,
      },
      new FakeSessionManager() as any
    );

    await provider.executeToolCall("system", "user", toolSchema, "session-id");

    expect(capturedBody).toBeDefined();
    expect(capturedBody?.temperature).toBeUndefined();
  });

  it("uses provided temperature for openai-chat when explicitly configured", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return {
        ok: false,
        status: 400,
        statusText: "Bad Request",
        text: async () => "bad request",
      } as Response;
    }) as typeof fetch;

    const provider = new OpenAIChatCompletionProvider(
      {
        model: "gpt-4.1-mini",
        apiUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        memoryTemperature: 1,
      },
      new FakeSessionManager() as any
    );

    await provider.executeToolCall("system", "user", toolSchema, "session-id");

    expect(capturedBody?.temperature).toBe(1);
  });

  it("logs provider and model context for openai-chat API errors", async () => {
    globalThis.fetch = (async () => {
      return {
        ok: false,
        status: 400,
        statusText: "Bad Request",
        text: async () => "bad request",
      } as Response;
    }) as unknown as typeof fetch;

    const beforeLog = existsSync(logFile) ? readFileSync(logFile, "utf-8") : "";

    const provider = new OpenAIChatCompletionProvider(
      {
        model: "gpt-5-nano",
        apiUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        memoryTemperature: false,
      },
      new FakeSessionManager() as any
    );

    await provider.executeToolCall("system", "user", toolSchema, "session-id");

    const afterLog = readFileSync(logFile, "utf-8");
    const appendedLog = afterLog.slice(beforeLog.length);

    expect(appendedLog).toContain('"provider":"openai-chat"');
    expect(appendedLog).toContain('"model":"gpt-5-nano"');
  });

  it("logs provider and model context for response-body API errors", async () => {
    globalThis.fetch = (async () => {
      return {
        ok: true,
        json: async () => ({ status: 500, msg: "body failure" }),
      } as Response;
    }) as unknown as typeof fetch;

    const beforeLog = existsSync(logFile) ? readFileSync(logFile, "utf-8") : "";

    const provider = new OpenAIChatCompletionProvider(
      {
        model: "gpt-5-nano",
        apiUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        memoryTemperature: false,
      },
      new FakeSessionManager() as any
    );

    await provider.executeToolCall("system", "user", toolSchema, "session-id");

    const afterLog = readFileSync(logFile, "utf-8");
    const appendedLog = afterLog.slice(beforeLog.length);

    expect(appendedLog).toContain('"provider":"openai-chat"');
    expect(appendedLog).toContain('"model":"gpt-5-nano"');
  });

  it("never sends temperature for openai-responses", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return {
        ok: false,
        status: 400,
        statusText: "Bad Request",
        text: async () => "bad request",
      } as Response;
    }) as typeof fetch;

    const provider = new OpenAIResponsesProvider(
      {
        model: "gpt-5-nano",
        apiUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        memoryTemperature: false,
      },
      new FakeSessionManager() as any
    );

    await provider.executeToolCall("system", "user", toolSchema, "session-id");

    expect(capturedBody).toBeDefined();
    expect(capturedBody?.temperature).toBeUndefined();
  });

  describe("applySafeExtraParams", () => {
    it("copies allowable extra parameters to request body", () => {
      const body: Record<string, unknown> = { model: "gpt-5-nano" };
      applySafeExtraParams(body, {
        top_p: 0.8,
        enable_thinking: false,
        custom_header: "val",
      });

      expect(body).toEqual({
        model: "gpt-5-nano",
        top_p: 0.8,
        enable_thinking: false,
        custom_header: "val",
      });
    });

    it("blocks protected keys from overriding core request structure", () => {
      const body: Record<string, unknown> = {
        model: "gpt-5-nano",
        messages: [{ role: "system", content: "hi" }],
      };
      applySafeExtraParams(body, {
        model: "override-model",
        messages: [{ role: "user", content: "override" }],
        tools: ["fake-tool"],
        tool_choice: "none",
        temperature: 0.9,
        input: "override-input",
        instructions: "override-instructions",
        conversation: "override-convo",
        stream: true,
      });

      expect(body).toEqual({
        model: "gpt-5-nano",
        messages: [{ role: "system", content: "hi" }],
      });
      expect(body.stream).toBeUndefined();
    });
  });
});
