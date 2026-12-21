import { join } from "node:path";
import { homedir } from "node:os";

export const CONFIG_DIR = join(homedir(), ".config", "opencode");
export const DATA_DIR = join(homedir(), ".opencode-mem");
// Never derive service state from a project-selectable storage or snapshot path.
export const BACKUP_STATE_DIR = join(DATA_DIR, "backup-state");
export const CONFIG_FILES = [
  join(CONFIG_DIR, "opencode-mem.jsonc"),
  join(CONFIG_DIR, "opencode-mem.json"),
];

export function expandPath(path: string): string {
  if (path.startsWith("~/")) {
    return join(homedir(), path.slice(2));
  }
  if (path === "~") {
    return homedir();
  }
  return path;
}

export function projectConfigPaths(directory: string): string[] {
  return [
    join(directory, ".opencode", "opencode-mem.jsonc"),
    join(directory, ".opencode", "opencode-mem.json"),
  ];
}
