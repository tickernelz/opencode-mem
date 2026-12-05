import { afterEach, describe, expect, it } from "bun:test";
import { AIProviderFactory } from "../../src/ai/ai-provider-factory.js";
import { PresetOpenAIChatProvider } from "../../src/ai/providers/preset-openai-chat.js";
import { OpenAIChatCompletionProvider } from "../../src/ai/providers/openai-chat-completion.js";
import {
  MEMORY_PROVIDER_PRESET_DEFAULTS,
  MEMORY_PROVIDER_PRESET_IDS,
  type MemoryProviderPresetId,
} from "../../src/ai/memory-provider-presets.js";
import type { ChatCompletionTool } from "../../src/ai/tools/tool-schema.js";

const toolSchema: ChatCompletionTool = {
  type: "function",
  function: {
    name: "save_memories",
    description: "Save memories",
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
  lastCreateSessionArgs: any;

  getSession(): any {
    return null;
  }

  createSession(args: any): any {
    this.lastCreateSessionArgs = args;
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
}

function makeProvider(presetId: MemoryProviderPresetId, overrides: Record<string, unknown> = {}) {
  const sessionManager = new FakeSessionManager();
  const provider = new PresetOpenAIChatProvider(
    presetId,
    {
      model: "",
      apiUrl: "",
      apiKey: "sk-preset-test",
      ...overrides,
    },
    sessionManager as any
  );
  return { provider, sessionManager };
}

describe("preset OpenAI chat providers", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  for (const presetId of MEMORY_PROVIDER_PRESET_IDS) {
    const defaults = MEMORY_PROVIDER_PRESET_DEFAULTS[presetId];

    it(`resolves ${presetId} name, endpoint, and model from the registry`, () => {
      const { provider } = makeProvider(presetId);
      expect(provider).toBeInstanceOf(PresetOpenAIChatProvider);
      expect(provider).toBeInstanceOf(OpenAIChatCompletionProvider);
      expect(provider.getProviderName()).toBe(presetId);
      expect(provider.supportsSession()).toBe(true);
      expect(provider.resolveEndpoint()).toBe(defaults.apiUrl);
      expect(provider.resolveModel()).toBe(defaults.model);
    });

    it(`strips a trailing slash and keeps a configured model for ${presetId}`, () => {
      const { provider } = makeProvider(presetId, {
        apiUrl: "https://proxy.example.com/v1/",
        model: defaults.requiresNamespacedModel ? "vendor/custom-model" : "custom-model",
      });
      expect(provider.resolveEndpoint()).toBe("https://proxy.example.com/v1");
      expect(provider.resolveModel()).toBe(
        defaults.requiresNamespacedModel ? "vendor/custom-model" : "custom-model"
      );
    });

    it(`factory-creates ${presetId} and lists it as supported`, () => {
      const provider = AIProviderFactory.createProvider(presetId, {
        model: "",
        apiUrl: "",
        apiKey: "sk-preset-test",
      });
      expect(provider).toBeInstanceOf(PresetOpenAIChatProvider);
      expect(provider.getProviderName()).toBe(presetId);
      expect(AIProviderFactory.getSupportedProviders()).toContain(presetId);
    });

    it(`tags ${presetId} sessions and calls the preset chat completions endpoint`, async () => {
      let capturedUrl: string | undefined;
      let capturedHeaders: Record<string, string> | undefined;
      let capturedBody: Record<string, unknown> | undefined;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedHeaders = init?.headers as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "save_memories",
                        arguments: JSON.stringify({ memory: "captured fact" }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }),
        } as Response;
      }) as typeof fetch;

      const apiKey = defaults.apiKeyOptional ? "" : "sk-preset-test";
      const { provider, sessionManager } = makeProvider(presetId, { apiKey });
      const result = await provider.executeToolCall("system", "user", toolSchema, "session-id");

      expect(sessionManager.lastCreateSessionArgs?.provider).toBe(presetId);
      expect(capturedUrl).toBe(`${defaults.apiUrl}/chat/completions`);
      expect(capturedHeaders?.["Authorization"]).toBe(apiKey ? `Bearer ${apiKey}` : undefined);
      expect(capturedBody?.model).toBe(defaults.model);
      expect(capturedBody?.tool_choice).toBe("required");
      expect(result.success).toBe(true);
      expect((result.data as any).memory).toBe("captured fact");
    });
  }

  it("rejects a bare OrcaRouter model name", () => {
    const { provider } = makeProvider("orcarouter", { model: "gpt-4o-mini" });
    expect(() => provider.resolveModel()).toThrow(/namespaced memoryModel/);
  });

  it("keeps protocol providers as their own factory cases", () => {
    const supported = AIProviderFactory.getSupportedProviders();
    for (const id of ["openai-chat", "openai-responses", "anthropic", "minimax"]) {
      expect(supported).toContain(id);
    }
    const chat = AIProviderFactory.createProvider("openai-chat", {
      model: "gpt-4o-mini",
      apiUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
    });
    expect(chat).toBeInstanceOf(OpenAIChatCompletionProvider);
    expect(chat).not.toBeInstanceOf(PresetOpenAIChatProvider);
    expect(chat.getProviderName()).toBe("openai-chat");
  });
});
