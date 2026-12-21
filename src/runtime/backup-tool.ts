import { z } from "zod";
import { CONFIG } from "../config.js";
import { buildConfig } from "../config/build.js";
import { loadConfigFromPaths } from "../config/files.js";
import { CONFIG_FILES } from "../config/paths.js";
import { isAbsolute } from "node:path";

export const backupModes = [
  "backup-status",
  "backup-history",
  "backup",
  "sync",
  "restore",
  "backup-resolve",
] as const;
export type BackupMode = (typeof backupModes)[number];
export function isBackupMode(mode: string): mode is BackupMode {
  return backupModes.some((value) => value === mode);
}

const text = z.string().refine((value) => value.trim().length > 0);
const choice = z.enum(["local", "remote", "both"]);
const fields = z.object({
  local: z.boolean().optional(),
  token: text.optional(),
  revision: text.optional(),
  keys: z.array(text).optional(),
  replace: z.boolean().optional(),
  key: text.optional(),
  choice: choice.optional(),
  limit: z.number().optional(),
});
export type BackupFields = z.infer<typeof fields>;
export type BackupContext = { assertBackup?: (operation: string) => Promise<void> };

// Parse rather than spread service results: conflicts and both sides of a preview
// contain full entries, including profile and prompt data.
const status = z.object({
  enabled: z.boolean(),
  provider: z.enum(["local", "git"]),
  destination: z.string().optional(),
  mode: z.string().optional(),
  approved: z.boolean().optional(),
  lastSync: z.number().nullable().optional(),
  failed: z.boolean().optional(),
  autoApprove: z.boolean().optional(),
  conflicts: z.array(z.object({ key: text, token: text })),
});
const revision = z.object({
  id: text,
  time: z.number(),
  message: z.string().transform((s) => s.slice(0, 200)),
});
const counts = z.object({
  added: z.number(),
  updated: z.number(),
  deleted: z.number(),
  deletedKeys: z.array(text).optional(),
});
const syncPreview = counts.extend({
  token: text,
  incoming: counts,
  conflicts: z.number(),
  resumeBackup: z.boolean().optional(),
});
const restoreResult = counts.extend({ entries: z.array(z.object({ kind: text, id: text })) });
const success = z.object({ success: z.literal(true) });

function trustedStorage() {
  // When automatic backup is off, project configuration can override the live
  // database or vault. Never restore into (or initialize) such a target.
  if (CONFIG.backup.enabled) return true;
  const global = buildConfig(loadConfigFromPaths(CONFIG_FILES));
  return (
    CONFIG.backup.local.path === global.backup.local.path &&
    isAbsolute(global.storagePath) &&
    CONFIG.storagePath === global.storagePath &&
    CONFIG.memoryBackend === global.memoryBackend &&
    (global.memoryBackend !== "markdown" ||
      (!!global.markdownPath &&
        isAbsolute(global.markdownPath) &&
        CONFIG.markdownPath === global.markdownPath))
  );
}

function failure(error: string) {
  return JSON.stringify({ success: false, error });
}

export async function executeBackupTool(
  mode: BackupMode,
  args: BackupFields,
  context: BackupContext | undefined,
  canUseStorage: () => Promise<boolean>
) {
  const parsed = fields.safeParse(args);
  if (!parsed.success) return failure("Invalid backup arguments");
  const { local, token, revision: id, keys, replace, key, choice, limit } = parsed.data;
  if (mode === "restore" && (!id || (keys && replace)))
    return failure("Restore requires revision; keys cannot be combined with replace=true");
  if (mode === "backup-resolve" && (!key || !choice || !token))
    return failure("Conflict key, choice and status token required");
  const config = CONFIG;
  if (mode === "sync" && (!config.backup.enabled || config.backup.provider !== "git"))
    return failure("Enable Git in global backup settings or use backup for a local snapshot");
  const snapshot = mode === "backup" && (local || !config.backup.enabled);
  const localBackup = mode === "backup" && config.backup.provider === "local";
  const metadata = mode === "backup-status" || mode === "backup-history";
  const write = !metadata && (snapshot || localBackup || !!token);
  if (write) {
    if (!context?.assertBackup) return failure("OpenCode backup permission required");
    // Host rejections must propagate to OpenCode, not become tool output.
    await context.assertBackup(
      snapshot
        ? "snapshot"
        : mode === "backup-resolve"
          ? `resolve ${key}: ${choice}`
          : mode === "restore"
            ? `restore ${id}${replace ? " (replace)" : ""}`
            : mode
    );
  }
  try {
    const { backupAction } = await import("../backup/service.js");
    if (!metadata && !(await canUseStorage())) return failure("Storage unavailable");
    if (config !== CONFIG) return failure("Settings changed. Retry.");
    if (!metadata && !trustedStorage())
      return failure("Backup requires global storage and vault settings");
    switch (mode) {
      case "backup-status":
        return JSON.stringify({
          success: true,
          ...status.parse(await backupAction({ action: "status" })),
        });
      case "backup-history": {
        const history = z.array(z.unknown()).parse(await backupAction({ action: "history" }));
        const revisions = history
          .slice(0, Math.max(1, Math.min(50, Math.trunc(limit ?? 20))))
          .map((item) => revision.parse(item));
        return JSON.stringify({ success: true, revisions });
      }
      case "backup-resolve":
        return JSON.stringify(
          success.parse(await backupAction({ action: "resolve", key, choice, token }))
        );
      case "restore": {
        const selection = {
          revision: id,
          ...(keys !== undefined && { keys }),
          ...(replace !== undefined && { replace }),
        };
        const result = await backupAction(
          token ? { action: "restore", ...selection, token } : { action: "preview", ...selection }
        );
        const { entries, ...delta } = restoreResult.parse(result);
        return JSON.stringify({
          success: true,
          preview: !token,
          ...delta,
          keys: keys ?? entries.map((e) => `${e.kind}:${e.id}`),
          token: token ? undefined : z.object({ token: text }).parse(result).token,
        });
      }
      case "backup":
      case "sync":
        if (snapshot)
          return JSON.stringify(
            success.extend({ revision: text }).parse(await backupAction({ action: "snapshot" }))
          );
        if (localBackup)
          return JSON.stringify(success.parse(await backupAction({ action: "sync" })));
        if (token)
          return JSON.stringify(success.parse(await backupAction({ action: "sync", token })));
        return JSON.stringify({
          success: true,
          preview: true,
          ...syncPreview.parse(await backupAction({ action: "preview" })),
        });
    }
  } catch {
    return failure(
      "Backup operation failed. Check settings and destination, then refresh status or preview before retrying."
    );
  }
}
