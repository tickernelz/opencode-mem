import { describe, expect, it } from "bun:test";
import { normalizePath, useConfigFiles } from "./config-fixture.js";
import { buildMemoryProviderConfig } from "../../src/ai/provider-config.js";
import { applySafeExtraParams } from "../../src/ai/providers/base-provider.js";
import { CONFIG, initConfig } from "../../src/config.js";

describe("project-scoped config resolution", () => {
  const files = useConfigFiles();

  it("uses global config when no project config exists", () => {
    files.exists().mockImplementation((p: unknown) => {
      const path = normalizePath(p);
      return path.includes(".config/opencode/opencode-mem");
    });
    files.read().mockReturnValue(JSON.stringify({ opencodeModel: "global-model" }));
    initConfig("/some/project");
    expect(CONFIG.opencodeModel).toBe("global-model");
  });

  it("project config overrides global config", () => {
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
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
    files
      .exists()
      .mockImplementation((p: unknown) =>
        normalizePath(p).includes(".config/opencode/opencode-mem")
      );
    files.read().mockReturnValue(`{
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

  it.each([
    [{}, false, false],
    [{ dreamSkills: true }, false, false],
    [{ agentSkills: "true", dreamSkills: true }, false, false],
    [{ agentSkills: true }, true, false],
    [{ agentSkills: true, dreamSkills: 1 }, true, false],
    [{ agentSkills: true, dreamSkills: true }, true, true],
  ] as const)(
    "requires explicit global skill permissions: %j",
    (global, agentSkills, dreamSkills) => {
      files.exists().mockReturnValue(true);
      files
        .read()
        .mockImplementation(
          (p: unknown) =>
            JSON.stringify(
              normalizePath(p).includes(".opencode/opencode-mem")
                ? { agentSkills: true, dreamSkills: true }
                : global
            ) as any
        );
      initConfig("/my/project");
      expect(CONFIG).toMatchObject({ agentSkills, dreamSkills });
    }
  );

  it("keeps automatic cleanup policy under global configuration", () => {
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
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
    files
      .exists()
      .mockImplementation((p: unknown) =>
        normalizePath(p).includes("/my/project/.opencode/opencode-mem")
      );
    files.read().mockReturnValue(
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
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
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
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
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
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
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
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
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
    files.exists().mockReturnValue(true);
    files.read().mockImplementation((p: unknown) => {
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

  it("falls back to defaults when neither global nor project config exists", () => {
    files.exists().mockReturnValue(false);
    initConfig("/no/config/project");
    expect(CONFIG.autoCaptureEnabled).toBe(true); // default value
    expect(CONFIG.opencodeProvider).toBeUndefined();
  });
});
