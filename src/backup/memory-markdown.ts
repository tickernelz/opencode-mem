import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  contentHash,
  markdownIdFromRelPath,
  packMemoryMarkdown,
  parseMemoryMarkdown,
  readCaptureMetadata,
} from "../storage/markdown/document.js";
import {
  ensureVaultDir,
  pluginMemoryRelPath,
  scanMarkdownVault,
} from "../storage/markdown/vault.js";
import { isPurgedVersion } from "../storage/markdown/purge.js";
import { markdownVaultWatcher } from "../storage/markdown/watcher.js";
import type { Memory } from "./memory-schema.js";

type Meta = Record<string, unknown>;

// A frontmatter ID or a matching filename is not evidence of ownership.
export function owned(id: string, meta: Meta) {
  return (
    meta.markdownPluginOwned === true &&
    meta.markdownRelPath === pluginMemoryRelPath(id) &&
    typeof meta.markdownWriteHash === "string" &&
    /^[a-f0-9]{16}$/.test(meta.markdownWriteHash)
  );
}

export function checkedNote(root: string, id: string, meta: Meta) {
  if (!owned(id, meta)) throw new Error("Refusing unowned Markdown memory");
  const path = join(root, pluginMemoryRelPath(id));
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    throw new Error("Stale Markdown memory");
  const raw = readFileSync(path, "utf8");
  const hash = contentHash(raw);
  const parsed = parseMemoryMarkdown(raw);
  if (
    hash !== meta.markdownWriteHash ||
    hash !== (meta.markdownContentHash ?? hash) ||
    parsed.frontmatter.id !== id ||
    isPurgedVersion(root, id, hash)
  )
    throw new Error("Stale or edited Markdown memory");
  return { raw, body: parsed.body };
}

export function assertVaultReadable(root: string) {
  const { files, errors } = scanMarkdownVault(root);
  if (errors.length) throw new Error("Incomplete Markdown vault scan");
  return files;
}

// Only a new ID needs to check for a still-unindexed note elsewhere in the vault.
function assertAvailable(root: string, id: string, path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("Markdown memory already exists");
  for (const file of assertVaultReadable(root)) {
    const fm = parseMemoryMarkdown(readFileSync(file.absPath, "utf8")).frontmatter;
    const key = (typeof fm.id === "string" && fm.id.trim()) || markdownIdFromRelPath(file.relPath);
    if (key === id) throw new Error("Markdown memory already exists");
  }
}

export function prepareNote(
  root: string,
  id: string,
  tag: string,
  previous: Record<string, unknown> | null,
  next: Memory | null
) {
  ensureVaultDir(root);
  const rel = pluginMemoryRelPath(id);
  const path = join(root, rel);
  const original = previous ? checkedNote(root, id, previous).raw : null;
  const d = next?.data;
  const raw = d
    ? packMemoryMarkdown({
        id,
        containerTag: tag,
        content: d.content,
        type: d.type,
        tags: d.tags,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        source: typeof d.metadata.source === "string" ? d.metadata.source : undefined,
        title: typeof d.metadata.title === "string" ? d.metadata.title : d.displayName,
        ...readCaptureMetadata(d.metadata),
      })
    : null;
  const hash = raw === null ? null : contentHash(raw);
  if (!previous && lstatSync(path, { throwIfNoEntry: false }))
    throw new Error("Markdown memory already exists");
  function guardPurge() {
    if (
      (hash && isPurgedVersion(root, id, hash)) ||
      (original && isPurgedVersion(root, id, contentHash(original)))
    )
      throw new Error("Stale purged Markdown memory");
  }
  guardPurge();
  const saved = join(root, `.backup-${randomUUID()}`);
  let moved = false,
    written = false;
  return {
    metadata:
      raw === null
        ? {}
        : {
            markdownPluginOwned: true,
            markdownRelPath: rel,
            markdownWriteHash: hash,
            markdownContentHash: hash,
          },
    // Move the original aside before checking it again. Exclusive creation
    // and no-replace rollback must never clobber an intervening editor save.
    publish() {
      if (original === null) assertAvailable(root, id, path);
      guardPurge();
      markdownVaultWatcher.noteSelfWrite(rel);
      if (original !== null) {
        renameSync(path, saved);
        moved = true;
        if (!lstatSync(saved).isFile() || readFileSync(saved, "utf8") !== original)
          throw new Error("Stale Markdown memory");
      }
      if (raw !== null) {
        const temp = join(root, `.backup-${randomUUID()}`);
        writeFileSync(temp, raw, { flag: "wx", mode: 0o600 });
        try {
          linkSync(temp, path);
          written = true;
        } finally {
          unlinkSync(temp);
        }
      }
    },
    rollback() {
      if (written && lstatSync(path).isFile() && readFileSync(path, "utf8") === raw)
        unlinkSync(path);
      if (moved) {
        linkSync(saved, path);
        unlinkSync(saved);
      }
    },
    finish() {
      if (moved) unlinkSync(saved);
    },
  };
}
