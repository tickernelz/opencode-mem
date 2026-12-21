import { describe, expect, it } from "bun:test";
import { normalizePath, useConfigFiles } from "./config-fixture.js";
import type * as fs from "node:fs";
import { buildMemoryProviderConfig } from "../../src/ai/provider-config.js";
import { CONFIG, initConfig } from "../../src/config.js";

// Compatibility expectations are independent of the production defaults.
const legacyMemoryProviders = [
  ["orcarouter", "https://api.orcarouter.ai/v1", "orcarouter/auto", undefined],
  [
    "atlas-cloud",
    "https://api.atlascloud.ai/v1",
    "deepseek-ai/deepseek-v4-pro",
    "ATLASCLOUD_API_KEY",
  ],
  [
    "cheaper-inference",
    "https://api.cheaperinference.com/v1",
    "gpt-5.4-mini",
    "CHEAPER_INFERENCE_API_KEY",
  ],
  ["api-route", "https://global.api-route.com/v1", "gpt-6.1-sol", "API_ROUTE_API_KEY"],
  ["runcrate", "https://api.runcrate.ai/v1", "deepseek-ai/DeepSeek-V4.1-Flash", "RUNCRATE_API_KEY"],
  ["cloudgpu", "https://cloudgpu.app/v1", "deepseek-v4.1-flash", "CLOUDGPU_API_KEY"],
  ["standardcompute", "https://api.stdcmpt.com/v1", "StandardCompute", "STANDARDCOMPUTE_API_KEY"],
  ["martllm", "https://api.martllm.com/v1", "deepseek/deepseek-v4-flash", "MARTLLM_API_KEY"],
  ["aigrow", "https://aigrow.gg/v1", "claude-haiku-5.5", "AIGROW_API_KEY"],
  ["teamorouter", "https://api.teamorouter.com/v1", "deepseek-v4-flash", "TEAMOROUTER_API_KEY"],
  ["onomeo", "https://onomeo.com/v1", "deepseek-v4.1-flash", "ONOMEO_API_KEY"],
  ["llmtr", "https://llmtr.com/v1", "qwen/qwen3.8-flash", "LLMTR_API_KEY"],
  ["morse", "https://inference.trymorse.ai/v1", "deepseek/deepseek-v4.1-flash", "MORSE_API_KEY"],
  [
    "worldrouter",
    "https://inference-api.worldrouter.ai/v1",
    "deepseek-v4-flash",
    "WORLDROUTER_API_KEY",
  ],
  ["requesty", "https://router.requesty.ai/v1", "openai/gpt-4o-mini", "REQUESTY_API_KEY"],
] as const satisfies readonly (readonly [string, string, string, string | undefined])[];

function withEnv(key: string, value: string | undefined, run: () => void) {
  const original = process.env[key];
  const set = (next: string | undefined) => {
    if (next === undefined) delete process.env[key];
    else process.env[key] = next;
  };
  try {
    set(value);
    run();
  } finally {
    set(original);
  }
}

describe("memory provider resolution", () => {
  const files = useConfigFiles();

  function loadGlobalMemoryConfig(config: Record<string, string>) {
    files.exists().mockReturnValue(true);
    files
      .read()
      .mockImplementation(((p: unknown) =>
        normalizePath(p).includes(".opencode/opencode-mem")
          ? JSON.stringify({ autoCaptureEnabled: true })
          : JSON.stringify(config)) as unknown as typeof fs.readFileSync);
    initConfig("/my/project");
  }

  it.each(legacyMemoryProviders)(
    "normalizes legacy %s file config to openai-chat with compatible defaults",
    (id, apiUrl, model, envKey) => {
      const apiKey = "legacy-test-key";
      const checkConfig = () => {
        expect(CONFIG.memoryProvider).toBe("openai-chat");
        expect(CONFIG.memoryApiUrl).toBe(apiUrl);
        expect(CONFIG.memoryModel).toBe(model);
        expect(CONFIG.memoryApiKey).toBe(apiKey);
        expect(CONFIG.autoCaptureProviderStatus).toEqual({
          ready: true,
          mode: "manual",
          issues: [],
        });
        expect(buildMemoryProviderConfig(CONFIG)).toMatchObject({ apiUrl, model, apiKey });
      };

      if (envKey) {
        withEnv(envKey, apiKey, () => {
          loadGlobalMemoryConfig({ memoryProvider: id });
          checkConfig();
        });
      } else {
        loadGlobalMemoryConfig({ memoryProvider: id, memoryApiKey: apiKey });
        checkConfig();
      }
    }
  );

  it("prefers explicit URL, model, and key over legacy defaults and env fallback", () => {
    withEnv("ATLASCLOUD_API_KEY", "atlas-env-key", () => {
      const apiUrl = "https://proxy.example.com/v1";
      const model = "custom-model";
      const apiKey = "explicit-key";
      loadGlobalMemoryConfig({
        memoryProvider: "atlas-cloud",
        memoryApiUrl: apiUrl,
        memoryModel: model,
        memoryApiKey: apiKey,
      });

      expect(CONFIG.memoryProvider).toBe("openai-chat");
      expect(buildMemoryProviderConfig(CONFIG)).toMatchObject({ apiUrl, model, apiKey });
    });
  });

  it("does not borrow a generic OpenAI key when the legacy env fallback is unset", () => {
    withEnv("OPENAI_API_KEY", "unrelated-openai-key", () => {
      withEnv("ATLASCLOUD_API_KEY", undefined, () => {
        loadGlobalMemoryConfig({ memoryProvider: "atlas-cloud" });

        expect(CONFIG.memoryProvider).toBe("openai-chat");
        expect(CONFIG.memoryApiKey).toBeUndefined();
        expect(CONFIG.autoCaptureProviderStatus.ready).toBe(false);
        expect(CONFIG.autoCaptureProviderStatus.issues).toContain("memoryApiKey is not configured");
        expect(() => buildMemoryProviderConfig(CONFIG)).toThrow("missing memoryApiKey");
      });
    });
  });

  it("refuses a project config that switches memoryProvider to Atlas Cloud", () => {
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({ memoryProvider: "atlas-cloud" }) as any;
      }
      return JSON.stringify({
        memoryProvider: "openai-chat",
        memoryModel: "gpt-global",
        memoryApiUrl: "https://api.openai.com/v1",
        memoryApiKey: "global-openai-secret",
      }) as any;
    });

    expect(() => initConfig("/my/project")).toThrow(
      /Project config cannot set remote provider fields: memoryProvider/
    );
  });

  it("resolves a user memoryProviders registry entry into key-only defaults", () => {
    const originalKey = process.env.MY_GATEWAY_API_KEY;
    process.env.MY_GATEWAY_API_KEY = "gateway-secret";

    try {
      files.exists().mockReturnValue(true);
      files.read().mockImplementation((p: unknown) => {
        const path = normalizePath(p);
        if (path.includes(".opencode/opencode-mem")) {
          return JSON.stringify({ autoCaptureEnabled: true }) as any;
        }
        return JSON.stringify({
          memoryProviders: {
            "my-gateway": {
              protocol: "openai-chat",
              apiUrl: "https://llm.example.com/v1",
              model: "vendor/fast",
              envKeys: ["MY_GATEWAY_API_KEY"],
            },
          },
          memoryProvider: "my-gateway",
        }) as any;
      });

      initConfig("/my/project");

      expect(CONFIG.memoryProvider).toBe("my-gateway");
      expect(CONFIG.memoryApiUrl).toBe("https://llm.example.com/v1");
      expect(CONFIG.memoryModel).toBe("vendor/fast");
      expect(CONFIG.memoryApiKey).toBe("gateway-secret");
      expect(CONFIG.memoryProviders["my-gateway"]?.apiUrl).toBe("https://llm.example.com/v1");
      expect(CONFIG.autoCaptureProviderStatus).toEqual({
        ready: true,
        mode: "manual",
        issues: [],
      });
    } finally {
      if (originalKey === undefined) {
        delete process.env.MY_GATEWAY_API_KEY;
      } else {
        process.env.MY_GATEWAY_API_KEY = originalKey;
      }
    }
  });
});
