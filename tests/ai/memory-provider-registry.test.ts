import { afterEach, describe, expect, it } from "bun:test";
import { AIProviderFactory } from "../../src/ai/ai-provider-factory.js";
import { PresetOpenAIChatProvider } from "../../src/ai/providers/preset-openai-chat.js";
import { buildMemoryProviderConfig } from "../../src/ai/provider-config.js";
import {
  isKeyOnlyMemoryProvider,
  normalizeMemoryProviders,
  resolveMemoryProviderPresetDefaults,
  setMemoryProviderUserRegistry,
} from "../../src/ai/memory-provider-presets.js";

describe("memoryProviders user registry", () => {
  afterEach(() => {
    setMemoryProviderUserRegistry({});
  });

  it("normalizes a custom openai-chat entry", () => {
    const registry = normalizeMemoryProviders({
      "my-gateway": {
        apiUrl: "https://llm.example.com/v1/",
        model: "vendor/fast",
        envKeys: ["MY_GATEWAY_API_KEY"],
      },
    });
    expect(registry["my-gateway"]).toEqual({
      protocol: undefined,
      apiUrl: "https://llm.example.com/v1/",
      model: "vendor/fast",
      envKeys: ["MY_GATEWAY_API_KEY"],
      label: undefined,
      requiresNamespacedModel: undefined,
    });
  });

  it("rejects reserved built-in ids", () => {
    expect(() =>
      normalizeMemoryProviders({
        martllm: { apiUrl: "https://x.example/v1", model: "m" },
      })
    ).toThrow(/reserved/);
    expect(() =>
      normalizeMemoryProviders({
        "openai-chat": { apiUrl: "https://x.example/v1", model: "m" },
      })
    ).toThrow(/reserved/);
  });

  it("resolves key-only defaults and factory for a registered vendor", () => {
    setMemoryProviderUserRegistry(
      normalizeMemoryProviders({
        "my-gateway": {
          protocol: "openai-chat",
          apiUrl: "https://llm.example.com/v1",
          model: "vendor/fast",
          envKeys: ["MY_GATEWAY_API_KEY"],
        },
      })
    );

    expect(isKeyOnlyMemoryProvider("my-gateway")).toBe(true);
    expect(resolveMemoryProviderPresetDefaults("my-gateway")).toEqual({
      apiUrl: "https://llm.example.com/v1",
      model: "vendor/fast",
      envKeys: ["MY_GATEWAY_API_KEY"],
      label: undefined,
      requiresNamespacedModel: undefined,
    });

    const providerConfig = buildMemoryProviderConfig({
      memoryProvider: "my-gateway",
      memoryApiKey: "sk-custom",
    });
    expect(providerConfig.apiKey).toBe("sk-custom");

    const provider = AIProviderFactory.createProvider("my-gateway", providerConfig);
    if (!(provider instanceof PresetOpenAIChatProvider)) {
      throw new Error("Expected the registered OpenAI Chat provider");
    }
    expect(provider.getProviderName()).toBe("my-gateway");
    expect(provider.resolveEndpoint()).toBe("https://llm.example.com/v1");
    expect(provider.resolveModel()).toBe("vendor/fast");
  });
});
