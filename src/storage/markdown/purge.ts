import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import { contentHash, parseMemoryMarkdown } from "./document.js";
import { absPathForRel, deleteVaultFile, pluginMemoryRelPath, readVaultFile } from "./vault.js";

// Keep suppression local to this index and vault. Never write into a user's wiki.
function marker(root: string, id: string) {
  const key = createHash("sha256")
    .update(JSON.stringify([resolve(root), id]))
    .digest("hex");
  return join(CONFIG.storagePath, "markdown-purged", key);
}

export function isPurgedVersion(root: string, id: string, hash: string): boolean {
  const path = marker(root, id);
  return existsSync(path) && readFileSync(path, "utf8") === hash;
}

/** Call only for confirmed hard deletes, with metadata captured before deletion. */
export function retirePurgedMarkdown(id: string, metadata: unknown): void {
  const root = CONFIG.markdownPath;
  if (CONFIG.memoryBackend !== "markdown" || !root || !metadata) return;
  try {
    const meta = typeof metadata === "string" ? JSON.parse(metadata) : metadata;
    const rel = meta?.markdownRelPath;
    if (typeof rel !== "string") return;
    let hash = meta.markdownContentHash ?? meta.markdownWriteHash;
    const pluginPath = pluginMemoryRelPath(id);
    // A frontmatter ID, source, or arbitrary relative path alone isn't ownership.
    const owned =
      meta.markdownPluginOwned === true ||
      (meta.markdownPluginOwned === undefined &&
        /^mem_(?:capture_[a-f0-9]{64}|\d+_[a-z0-9]+)$/.test(id) &&
        ["manual", "api", "auto-capture", "import"].includes(meta.source));
    if (owned && rel === pluginPath) {
      const path = absPathForRel(root, pluginPath);
      if (existsSync(path) && lstatSync(path).isFile()) {
        const raw = readVaultFile(root, pluginPath);
        const current = contentHash(raw);
        if (parseMemoryMarkdown(raw).frontmatter.id === id && (!hash || hash === current)) {
          hash = current;
          try {
            deleteVaultFile(root, pluginPath);
          } catch (error) {
            log("Markdown purge could not unlink file", { id, error: String(error) });
          }
        }
      }
    }
    if (typeof hash !== "string") return;
    mkdirSync(join(CONFIG.storagePath, "markdown-purged"), { recursive: true });
    writeFileSync(marker(root, id), hash, "utf8");
  } catch (error) {
    log("Markdown purge cleanup failed", { id, error: String(error) });
  }
}
