import { existsSync, readFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripJsoncComments } from "../shared/jsonc.js";
import { log } from "../shared/logger.js";
import type { FileConfig, OpenCodeMemConfig } from "./schema.js";
import { CONFIG_DIR, CONFIG_FILES, DATA_DIR, projectConfigPaths } from "./paths.js";

const REMOVED_CONFIG_KEYS = [
  "injectOn",
  "maxProfileItems",
  "userProfileDisplayPreferences",
  "userProfileDisplayPatterns",
  "userProfileDisplayWorkflows",
] as const;

function warnRemovedConfigKeys(raw: Record<string, unknown>, sourcePath: string): void {
  for (const key of REMOVED_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      log(`config key "${key}" was removed in 3.0 (${sourcePath}); ignoring it.`);
    }
  }
  const chatMessage = raw.chatMessage;
  if (chatMessage && typeof chatMessage === "object" && !Array.isArray(chatMessage)) {
    if (Object.prototype.hasOwnProperty.call(chatMessage, "injectOn")) {
      log(
        `chatMessage.injectOn was removed in 3.0 (${sourcePath}); context refreshes on every authored turn.`
      );
    }
  }
}

export function loadConfigFromPaths(paths: string[]): FileConfig {
  for (const path of paths) {
    if (existsSync(path)) {
      try {
        const content = readFileSync(path, "utf-8");
        const json = stripJsoncComments(content);
        const parsed = JSON.parse(json) as Record<string, unknown>;
        warnRemovedConfigKeys(parsed, path);

        return parsed as FileConfig;
      } catch {
        // ignore unreadable or invalid config files
      }
    }
  }
  return {};
}

const GLOBAL_ONLY_REMOTE_PROVIDER_FIELDS: ReadonlyArray<keyof OpenCodeMemConfig> = [
  "embeddingApiUrl",
  "embeddingApiKey",
  "memoryProvider",
  "memoryProviders",
  "memoryApiUrl",
  "memoryApiKey",
];

export function assertProjectRemoteProviderConfigIsSafe(projectConfig: OpenCodeMemConfig): void {
  const configuredFields = GLOBAL_ONLY_REMOTE_PROVIDER_FIELDS.filter((field) =>
    Object.prototype.hasOwnProperty.call(projectConfig, field)
  );

  if (configuredFields.length > 0) {
    throw new Error(
      `Project config cannot set remote provider fields: ${configuredFields.join(", ")}. ` +
        `Move them to the global config at ${CONFIG_FILES[0]}.`
    );
  }
}

const CONFIG_TEMPLATE = `{
  // More settings: https://github.com/tickernelz/opencode-mem/blob/main/opencode-mem.example.jsonc
  // Project overrides: <project>/.opencode/opencode-mem.jsonc
  "storagePath": "~/.opencode-mem/data",
  "webServerEnabled": true,
  "webServerPort": 4747,

  // Auto-capture and profile learning require an authenticated provider and model.
  // "opencodeProvider": "openai",
  // "opencodeModel": "gpt-4o-mini",
  "autoCaptureEnabled": true,

  "memory": { "defaultScope": "project" },
  "chatMessage": {
    "enabled": true,
    "recall": "relevant",
    "maxMemories": 3
  },
  "compaction": { "enabled": true, "memoryLimit": 10 },

  // Global only. Git sync disables automatic dreaming, not manual runs.
  "backup": { "enabled": false, "provider": "local", "git": { "autoApprove": false } },

  // Global only. Dream proposals require agentSkills and are not published automatically.
  "agentSkills": false,
  "dreamSkills": false,

  // Background consolidation is opt-in. Manual runs remain available.
  "dreaming": { "enabled": false, "intervalHours": 24 },

  "injectProfile": true,
  "userProfileInjectPreferences": 5,
  "userProfileInjectPatterns": 5,
  "userProfileInjectWorkflows": 3
}
`;

export function ensureConfigExists(): void {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true });
  }

  if (!existsSync(DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }

  const configPath = join(CONFIG_DIR, "opencode-mem.jsonc");

  if (!CONFIG_FILES.some((path) => existsSync(path))) {
    try {
      writeFileSync(configPath, CONFIG_TEMPLATE, "utf-8");
      console.log(`\n✓ Created config template: ${configPath}`);
      console.log("  Edit this file to customize opencode-mem settings.\n");
    } catch {
      // ignore if the template cannot be written
    }
  }
}

export function computeConfigFingerprint(paths: string[]): string {
  const parts: string[] = [];
  for (const configPath of paths) {
    try {
      if (!existsSync(configPath)) {
        parts.push(`${configPath}:missing`);
        continue;
      }
      const stat = statSync(configPath);
      parts.push(`${configPath}:${stat.mtimeMs}:${stat.size}`);
    } catch {
      parts.push(`${configPath}:stat-error`);
    }
  }
  return parts.join("|");
}

/**
 * Config file that owns a model override written from the web UI: a project
 * config that already sets opencodeProvider/opencodeModel wins (that is where
 * the running value comes from), then the first existing global file, then a
 * new global .jsonc.
 */
export function resolveModelConfigPath(projectDirectory?: string): string {
  if (projectDirectory) {
    for (const path of projectConfigPaths(projectDirectory)) {
      if (!existsSync(path)) continue;
      const config = loadConfigFromPaths([path]);
      if (config.opencodeProvider || config.opencodeModel) return path;
    }
  }
  for (const path of CONFIG_FILES) {
    if (existsSync(path)) return path;
  }
  return CONFIG_FILES[0] ?? join(CONFIG_DIR, "opencode-mem.jsonc");
}
