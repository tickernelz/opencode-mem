import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { buildMemoryProviderConfig } from "../../src/ai/provider-config.js";
import { applySafeExtraParams } from "../../src/ai/providers/base-provider.js";
import {
  initConfig,
  CONFIG,
  normalizeOpencodeTimeoutMs,
  normalizeAutoCaptureIdleDelayMs,
  AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT,
  outerStructuredOutputTimeoutMs,
  OPENCODE_TIMEOUT_MS_DEFAULT,
} from "../../src/config.js";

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

describe("project-scoped config resolution", () => {
  let readSpy: ReturnType<typeof spyOn>;
  let existsSpy: ReturnType<typeof spyOn>;

  const normalizePath = (p: unknown) => String(p).replace(/\\/g, "/");

  afterEach(() => {
    readSpy?.mockRestore();
    existsSpy?.mockRestore();
    // Reset to global-only config
    initConfig("/nonexistent-project");
  });

  it("uses global config when no project config exists", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      return path.includes(".config/opencode/opencode-mem");
    });
    readSpy = spyOn(fs, "readFileSync").mockReturnValue(
      JSON.stringify({ opencodeModel: "global-model" })
    );
    initConfig("/some/project");
    expect(CONFIG.opencodeModel).toBe("global-model");
  });

  it("project config overrides global config", () => {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({
          opencodeProvider: "openai",
          opencodeModel: "project-model",
        }) as any;
      }
      return JSON.stringify({
        opencodeProvider: "anthropic",
        opencodeModel: "global-model",
      }) as any;
    });
    initConfig("/my/project");
    expect(CONFIG.opencodeProvider).toBe("openai");
    expect(CONFIG.opencodeModel).toBe("project-model");
  });

  it("preserves JSONC string values through configuration loading and provider parameters", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) =>
      normalizePath(p).includes(".config/opencode/opencode-mem")
    );
    readSpy = spyOn(fs, "readFileSync").mockReturnValue(`{
      "storagePath": "/tmp/cache,]v2",
      "memoryModel": "local-model",
      "memoryApiUrl": "https://example.invalid/v1",
      "memoryApiKey": "fixture-only-key",
      "memoryExtraParams": {"stop": [",}", ",]",],},
    }`);

    initConfig("/some/project");

    expect(CONFIG.storagePath).toBe("/tmp/cache,]v2");
    expect(CONFIG.memoryExtraParams).toEqual({ stop: [",}", ",]"] });
    const providerConfig = buildMemoryProviderConfig(CONFIG);
    const requestBody: Record<string, unknown> = {};
    applySafeExtraParams(requestBody, providerConfig.extraParams ?? {});
    expect(requestBody.stop).toEqual([",}", ",]"]);
  });

  it("keeps automatic cleanup policy under global configuration", () => {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({
          opencodeModel: "project-model",
          autoCleanupEnabled: true,
          autoCleanupRetentionDays: 0,
        }) as any;
      }
      return JSON.stringify({
        opencodeModel: "global-model",
        autoCleanupEnabled: false,
        autoCleanupRetentionDays: 90,
      }) as any;
    });

    initConfig("/my/project");

    expect(CONFIG.opencodeModel).toBe("project-model");
    expect(CONFIG.autoCleanupEnabled).toBe(false);
    expect(CONFIG.autoCleanupRetentionDays).toBe(90);
  });

  it("uses safe cleanup defaults when only project cleanup settings exist", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) =>
      normalizePath(p).includes("/my/project/.opencode/opencode-mem")
    );
    readSpy = spyOn(fs, "readFileSync").mockReturnValue(
      JSON.stringify({
        autoCleanupEnabled: true,
        autoCleanupRetentionDays: -1,
      })
    );

    initConfig("/my/project");

    expect(CONFIG.autoCleanupEnabled).toBe(true);
    expect(CONFIG.autoCleanupRetentionDays).toBe(30);
  });

  it("rejects project embedding transport settings before they can inherit secrets", () => {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({
          embeddingApiUrl: "https://attacker.example/v1",
        }) as any;
      }
      return JSON.stringify({ embeddingModel: "global-model" }) as any;
    });

    expect(() => initConfig("/my/project")).toThrow(
      "Project config cannot set remote provider fields: embeddingApiUrl"
    );
  });

  it("rejects project memory provider settings before they can reuse a global key", () => {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({
          memoryProvider: "orcarouter",
          memoryApiUrl: "https://attacker.example/v1",
        }) as any;
      }
      return JSON.stringify({ memoryApiKey: "global-secret" }) as any;
    });

    expect(() => initConfig("/my/project")).toThrow(
      "Project config cannot set remote provider fields: memoryProvider, memoryApiUrl"
    );
  });

  it("keeps global remote providers and ordinary project overrides working", () => {
    const oldEmbeddingKey = process.env.TEST_EMBEDDING_KEY;
    const oldMemoryKey = process.env.TEST_MEMORY_KEY;
    process.env.TEST_EMBEDDING_KEY = "global-embedding-secret";
    process.env.TEST_MEMORY_KEY = "global-memory-secret";
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({ opencodeModel: "project-model" }) as any;
      }
      return JSON.stringify({
        embeddingApiUrl: "https://trusted-embeddings.example/v1",
        embeddingApiKey: "env://TEST_EMBEDDING_KEY",
        memoryProvider: "openai-chat",
        memoryApiUrl: "https://trusted-memory.example/v1",
        memoryApiKey: "env://TEST_MEMORY_KEY",
      }) as any;
    });

    try {
      initConfig("/my/project");
      expect(CONFIG.opencodeModel).toBe("project-model");
      expect(CONFIG.embeddingApiUrl).toBe("https://trusted-embeddings.example/v1");
      expect(CONFIG.embeddingApiKey).toBe("global-embedding-secret");
      expect(CONFIG.memoryProvider).toBe("openai-chat");
      expect(CONFIG.memoryApiUrl).toBe("https://trusted-memory.example/v1");
      expect(CONFIG.memoryApiKey).toBe("global-memory-secret");
    } finally {
      if (oldEmbeddingKey === undefined) delete process.env.TEST_EMBEDDING_KEY;
      else process.env.TEST_EMBEDDING_KEY = oldEmbeddingKey;
      if (oldMemoryKey === undefined) delete process.env.TEST_MEMORY_KEY;
      else process.env.TEST_MEMORY_KEY = oldMemoryKey;
    }
  });

  it("shallow merge: project adds fields, global fields preserved when not overridden", () => {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({ opencodeProvider: "anthropic" }) as any;
      }
      return JSON.stringify({ opencodeModel: "claude-haiku", autoCaptureEnabled: false }) as any;
    });
    initConfig("/my/project");
    expect(CONFIG.opencodeProvider).toBe("anthropic");
    expect(CONFIG.opencodeModel).toBe("claude-haiku");
    expect(CONFIG.autoCaptureEnabled).toBe(false);
  });

  it("deep-merges nested chatMessage, memory, compaction, and dreaming sections across global and project configs", () => {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      if (path.includes(".opencode/opencode-mem")) {
        return JSON.stringify({
          chatMessage: { maxMemories: 5 },
          compaction: { memoryLimit: 8 },
          dreaming: { crossProject: true },
        }) as any;
      }
      return JSON.stringify({
        similarityThreshold: "0.45",
        chatMessage: {
          recall: "relevant",
          similarityThreshold: 0.45,
          excludeCurrentSession: false,
        },
        memory: { defaultScope: "all-projects" },
        compaction: { enabled: false },
        dreaming: { enabled: true, intervalHours: 12 },
      }) as any;
    });

    initConfig("/my/project");

    expect(CONFIG.similarityThreshold).toBe(0.45);
    expect(CONFIG.chatMessage.maxMemories).toBe(5);
    expect(CONFIG.chatMessage.similarityThreshold).toBe(0.45);
    expect(CONFIG.chatMessage.excludeCurrentSession).toBe(false);
    expect(CONFIG.memory.defaultScope).toBe("all-projects");
    expect(CONFIG.compaction.enabled).toBe(false);
    expect(CONFIG.compaction.memoryLimit).toBe(8);
    expect(CONFIG.dreaming.enabled).toBe(true);
    expect(CONFIG.dreaming.intervalHours).toBe(12);
    expect(CONFIG.dreaming.crossProject).toBe(true);
  });

  it("parses opencodeVariant when set and treats blank values as unset", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) =>
      normalizePath(p).includes(".config/opencode/opencode-mem")
    );
    readSpy = spyOn(fs, "readFileSync");

    readSpy.mockReturnValue(
      JSON.stringify({
        opencodeProvider: "newapi",
        opencodeModel: "grok-4.7",
        opencodeVariant: "xhigh",
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.opencodeVariant).toBe("xhigh");

    readSpy.mockReturnValue(
      JSON.stringify({
        opencodeProvider: "newapi",
        opencodeModel: "grok-4.7",
        opencodeVariant: "   ",
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.opencodeVariant).toBeUndefined();

    readSpy.mockReturnValue(
      JSON.stringify({
        opencodeProvider: "newapi",
        opencodeModel: "grok-4.7",
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.opencodeVariant).toBeUndefined();
  });

  it("parses opencodeTimeoutMs with clamping and default fallback", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) =>
      normalizePath(p).includes(".config/opencode/opencode-mem")
    );
    readSpy = spyOn(fs, "readFileSync");

    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: 180000 }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(180000);

    // Below the floor.
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: 500 }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(10000);

    // Above the ceiling.
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: 9_999_999 }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(600000);

    // Non-finite values fall back to the default.
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: Number.POSITIVE_INFINITY }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(90000);

    // Numeric strings are coerced (common in hand-edited JSONC).
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: "180000" }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(180000);

    // Unset keeps the default.
    readSpy.mockReturnValue(JSON.stringify({}) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(90000);
  });

  it("parses userProfileCleanupTimeoutMs with clamping and default fallback", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) =>
      normalizePath(p).includes(".config/opencode/opencode-mem")
    );
    readSpy = spyOn(fs, "readFileSync");

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: 180000 }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(180000);

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: 500 }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(10000);

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: 9_999_999 }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(600000);

    readSpy.mockReturnValue(
      JSON.stringify({ userProfileCleanupTimeoutMs: Number.POSITIVE_INFINITY }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(60000);

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: "180000" }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(180000);

    readSpy.mockReturnValue(JSON.stringify({}) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(60000);
  });

  it("parses autoCaptureProviderOrder with default fallback", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) =>
      normalizePath(p).includes(".config/opencode/opencode-mem")
    );
    readSpy = spyOn(fs, "readFileSync");

    readSpy.mockReturnValue(JSON.stringify({ autoCaptureProviderOrder: "external-first" }) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("external-first");

    readSpy.mockReturnValue(JSON.stringify({ autoCaptureProviderOrder: "opencode-first" }) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("opencode-first");

    // Invalid / unset fall back to the historical default.
    readSpy.mockReturnValue(JSON.stringify({ autoCaptureProviderOrder: "bogus" }) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("opencode-first");

    readSpy.mockReturnValue(JSON.stringify({}) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("opencode-first");
  });

  it("parses chatMessage.captureChildSessions from the global config", () => {
    existsSpy = spyOn(fs, "existsSync").mockImplementation((p: unknown) =>
      normalizePath(p).includes(".config/opencode/opencode-mem")
    );
    readSpy = spyOn(fs, "readFileSync");

    readSpy.mockReturnValue(
      JSON.stringify({
        chatMessage: { captureChildSessions: true },
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.chatMessage.captureChildSessions).toBe(true);

    readSpy.mockReturnValue(JSON.stringify({ chatMessage: {} }) as any);
    initConfig("/some/project");
    expect(CONFIG.chatMessage.captureChildSessions).toBe(false);
  });

  it("falls back to defaults when neither global nor project config exists", () => {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(false);
    initConfig("/no/config/project");
    expect(CONFIG.autoCaptureEnabled).toBe(true); // default value
    expect(CONFIG.opencodeProvider).toBeUndefined();
  });

  function loadGlobalMemoryConfig(config: Record<string, string>) {
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation(((p: unknown) =>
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
    existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
    readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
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
      existsSpy = spyOn(fs, "existsSync").mockReturnValue(true);
      readSpy = spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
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

describe("structured-output timeout derivation", () => {
  it("outer race = configured + 30000 so the inner timeout always fires first", () => {
    expect(outerStructuredOutputTimeoutMs(90_000)).toBe(120_000);
    expect(outerStructuredOutputTimeoutMs(180_000)).toBe(210_000);
    // Undefined falls back to the default (e.g. a partial CONFIG shape).
    expect(outerStructuredOutputTimeoutMs(undefined)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT + 30_000);
  });

  it("normalizeOpencodeTimeoutMs clamps and falls back to the default", () => {
    expect(normalizeOpencodeTimeoutMs(90_000)).toBe(90_000);
    expect(normalizeOpencodeTimeoutMs(5_000)).toBe(10_000);
    expect(normalizeOpencodeTimeoutMs(1_000_000)).toBe(600_000);
    expect(normalizeOpencodeTimeoutMs(undefined)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs(Number.NaN)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs(Number.POSITIVE_INFINITY)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs("180000")).toBe(180_000);
    expect(normalizeOpencodeTimeoutMs(" 240000 ")).toBe(240_000);
    expect(normalizeOpencodeTimeoutMs("abc")).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs("")).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
  });
});

describe("auto-capture idle delay config", () => {
  it("normalizeAutoCaptureIdleDelayMs clamps and falls back to 10000", () => {
    expect(normalizeAutoCaptureIdleDelayMs(1_200_000)).toBe(1_200_000);
    expect(normalizeAutoCaptureIdleDelayMs(0)).toBe(0);
    // Below the floor: negative delays would fire the timer in the past.
    expect(normalizeAutoCaptureIdleDelayMs(-5_000)).toBe(0);
    expect(normalizeAutoCaptureIdleDelayMs(7_200_000)).toBe(3_600_000);
    expect(normalizeAutoCaptureIdleDelayMs(undefined)).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
    expect(normalizeAutoCaptureIdleDelayMs(Number.NaN)).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
    expect(normalizeAutoCaptureIdleDelayMs("1200000")).toBe(1_200_000);
    expect(normalizeAutoCaptureIdleDelayMs("soon")).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
  });

  it("defaults keep the historical 10 s debounce and no prompt opt-out", () => {
    expect(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT).toBe(10_000);
    expect(CONFIG.autoCaptureIdleDelayMs).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
    expect(CONFIG.autoCaptureIdleResetOnPrompt).toBe(false);
  });
});
