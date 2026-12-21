import { isAbsolute, join, normalize } from "node:path";
import { DATA_DIR, expandPath } from "./paths.js";
import type { BackupConfig, OpenCodeMemConfig } from "./schema.js";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];
}

function positive(value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max
    ? value
    : fallback;
}

export function normalizeBackup(input: OpenCodeMemConfig["backup"]): BackupConfig {
  const path = expandPath(text(input?.local?.path));
  const git = input?.git;
  const include = input?.include;
  // Larger delays overflow JS timers and fire immediately instead.
  const maxDelay = 2_147_483_647;
  return {
    enabled: input?.enabled === true,
    provider: input?.provider === "git" ? "git" : "local",
    intervalMinutes: positive(input?.intervalMinutes, 15, maxDelay / 60_000),
    local: {
      path: isAbsolute(path) ? normalize(path) : join(DATA_DIR, "backups"),
      retentionDays: positive(input?.local?.retentionDays, 30),
    },
    git: {
      mode: git?.mode === "sync" ? "sync" : "backup",
      remote: text(git?.remote),
      sshKeyPath: expandPath(text(git?.sshKeyPath)),
      branch: text(git?.branch) || "main",
      syncOnStartup: git?.syncOnStartup !== false,
      autoApprove:
        input?.provider === "git" &&
        git?.autoApprove === true &&
        (git.mode === undefined || git.mode === "backup" || git.mode === "sync"),
      deviceName: text(git?.deviceName),
      commitDebounceSeconds: positive(git?.commitDebounceSeconds, 60, maxDelay / 1000),
    },
    include: {
      projectMemories: include?.projectMemories !== false,
      userMemories: include?.userMemories !== false,
      profile: include?.profile === true,
      skills: include?.skills === true,
      prompts: include?.prompts === true,
    },
    exclude: { projects: strings(input?.exclude?.projects), tags: strings(input?.exclude?.tags) },
  };
}
