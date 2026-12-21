import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CONFIG } from "../config.js";
import { embeddingService } from "../embedding/embedding.js";
import { extractScopeFromContainerTag } from "../memory/memory-scope.js";
import { getProjectName, getProjectTagInfo, getUserTagInfo, type TagInfo } from "../memory/tags.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { assertNoTursoMigrationInProgress } from "../storage/turso/operation-lock.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { tursoShardManager as shards } from "../storage/turso/shard-manager.js";
import { validateWriteShard } from "../storage/turso/shard-schema.js";
import type { ShardInfo } from "../storage/turso/types.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { formatTagsForEmbedding } from "../storage/turso/vector-utils.js";
import { portableProjectId } from "./memory-identity.js";
import { assertVaultReadable, checkedNote, owned, prepareNote } from "./memory-markdown.js";
import { localKey, parseMemory, type Memory } from "./memory-schema.js";
import type { Entry } from "./types.js";

type Row = Record<string, unknown>;
type Stored = { shard: ShardInfo; row: Row };
const columns = `id,content,type,tags,container_tag,created_at,updated_at,is_pinned,metadata,session_id,display_name,user_name,user_email,project_path,project_name,git_repo_url,deleted_at`;
const stale = () => new Error("Stale or redacted backup memory");
function metadata(row: Row): Row {
  if (!row.metadata) return {};
  try {
    const value = JSON.parse(String(row.metadata));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    /* Do not include stored text in diagnostics. */
  }
  throw new Error("Invalid stored memory metadata");
}
function text(v: unknown) {
  return typeof v === "string" && v.trim() ? v : undefined;
}
function name(row: Row) {
  return (
    text(row.project_name) ??
    (text(row.project_path) ? getProjectName(String(row.project_path)) : undefined)
  );
}
function portable({ shard, row }: Stored, projects: Map<string, string>) {
  const storedMeta = metadata(row);
  const root = vault();
  let content = row.content;
  if (root) {
    const { body } = checkedNote(root, String(row.id), storedMeta);
    if (body !== content && body.trim() !== content) throw stale();
    content = body;
  }
  const meta = Object.fromEntries(
    Object.entries(storedMeta).filter(([key]) => !localKey.test(key))
  );
  for (const key of ["title", "displayName"]) {
    if (
      typeof meta[key] === "string" &&
      (meta[key] === row.project_path ||
        meta[key] === row.user_email ||
        meta[key] === row.user_name)
    )
      delete meta[key];
  }
  const display = text(row.display_name);
  const sessionId = text(row.session_id) ?? text(meta.sessionID);
  const data: Row = {
    scope: shard.scope,
    content,
    tags: String(row.tags ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
    isPinned: Number(row.is_pinned) === 1,
    metadata: meta,
  };
  if (row.type) data.type = row.type;
  if (sessionId) data.sessionId = sessionId;
  if (shard.scope === "project") {
    data.projectId = projects.get(String(row.container_tag)) ?? shard.scopeHash;
    if (name(row) && (row.project_name || !storedMeta.backupProjectId))
      data.projectName = name(row);
    if (display && !isAbsolute(display) && !win32.isAbsolute(display)) data.displayName = display;
  }
  return { kind: "memory", id: row.id, data };
}

// Identity belongs to the container, not the individual note. Older rows
// (especially Markdown reindexes) can be missing their origin entirely.
async function inventory(target?: Memory) {
  const id = target?.id;
  const needProjects = target?.data.scope !== "user";
  await ensureTursoReady();
  assertNoTursoMigrationInProgress();
  const rows = new Map<string, Stored>();
  const projects = new Map<string, string>();
  const projectTags = new Set<string>();
  const root = vault();
  for (const scope of ["user", "project"] as const) {
    const registered = await shards.getAllShards(scope, "");
    const dir = join(CONFIG.storagePath, `${scope}s`);
    if (lstatSync(dir, { throwIfNoEntry: false })) {
      const names = new Set(registered.map((s) => basename(s.dbPath)));
      for (const file of readdirSync(dir)) {
        if (/^(user|project)_.+_shard_\d+\.db$/.test(file) && !names.has(file))
          throw new Error("Unregistered memory shard");
      }
    }
    for (const shard of registered) {
      const stat = lstatSync(shard.dbPath, { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size) throw new Error("Missing or invalid memory shard");
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      // Schema initialization would turn an unrelated database into an empty shard.
      if (!(await db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories'")))
        throw new Error("Invalid memory shard");
      await shards.ensureShardSchema(db);
      if (scope === "project" && needProjects && target) {
        const identities = await db.all(`SELECT DISTINCT container_tag,git_repo_url,
          json_extract(metadata,'$.backupProjectId') AS portable_id FROM memories
          WHERE deleted_at IS NULL AND (json_extract(metadata,'$.markdownPluginOwned')=1
          ${root ? "" : "OR json_extract(metadata,'$.markdownRelPath') IS NULL"})`);
        for (const row of identities) registerProject(row, shard, text(row.portable_id));
      }
      const records = await db.all(
        `SELECT ${columns} FROM memories WHERE ${id === undefined ? "deleted_at IS NULL" : "id=?"}`,
        id === undefined ? [] : [id]
      );
      for (const row of records) {
        const meta = metadata(row);
        // Never export imported vault files, including after switching backends.
        if (!owned(String(row.id), meta)) {
          // Reconciliation retains the write hash but revokes ownership after a move.
          if (meta.markdownPluginOwned === true || meta.markdownWriteHash !== undefined)
            throw new Error("Inconsistent Markdown memory ownership");
          if (
            root ||
            meta.markdownRelPath !== undefined ||
            meta.markdownPluginOwned !== undefined ||
            meta.markdownContentHash !== undefined
          ) {
            if (target) throw new Error("Refusing unowned Markdown memory");
            continue;
          }
        }
        if (target && row.deleted_at != null) throw stale();
        const ref = extractScopeFromContainerTag(String(row.container_tag));
        if (scope !== ref.scope || shard.scopeHash !== ref.hash || rows.has(String(row.id)))
          throw new Error("Ambiguous memory identity");
        if (!target && scope === "project") registerProject(row, shard, text(meta.backupProjectId));
        rows.set(String(row.id), { shard, row });
      }
    }
  }
  function registerProject(row: Row, shard: ShardInfo, saved?: string) {
    const tag = String(row.container_tag);
    const ref = extractScopeFromContainerTag(tag);
    if (ref.scope !== "project" || ref.hash !== shard.scopeHash)
      throw new Error("Invalid project tag");
    projectTags.add(tag);
    const key = portableProjectId(text(row.git_repo_url)) ?? saved;
    if (!key) return;
    if (projects.has(tag) && projects.get(tag) !== key)
      throw new Error("Conflicting memory project identities");
    projects.set(tag, key);
  }
  // Once an origin has a local destination, batch restores need no Git
  // subprocesses. Still discover a checkout for a new or unlabelled scope.
  const unresolved = projectTags.size !== projects.size;
  const newProject =
    target?.data.projectId &&
    !rows.has(target.id) &&
    ![...projects.values()].includes(target.data.projectId);
  const current =
    needProjects && (unresolved || newProject) ? getProjectTagInfo(process.cwd()) : undefined;
  if (current && !projects.has(current.tag)) {
    const key =
      portableProjectId(current.gitRepoUrl) ?? extractScopeFromContainerTag(current.tag).hash;
    if (projectTags.has(current.tag) || ![...projects.values()].includes(key))
      projects.set(current.tag, key);
  }
  for (const tag of projectTags)
    if (!projects.has(tag)) projects.set(tag, extractScopeFromContainerTag(tag).hash);
  return { rows, projects, current };
}

function vault() {
  if (CONFIG.memoryBackend !== "markdown") return null;
  if (!CONFIG.markdownPath) throw new Error("Missing Markdown vault");
  return CONFIG.markdownPath;
}
export function validateMemory(entry: Entry): void {
  parseMemory(entry);
}
export async function readMemories(): Promise<Entry[]> {
  const root = vault();
  if (root) assertVaultReadable(root);
  const { rows, projects } = await inventory();
  const result: Entry[] = [];
  for (const stored of rows.values()) result.push(parseMemory(portable(stored, projects)));
  return result.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function destination(
  target: Memory,
  existing: Stored | undefined,
  projects: Map<string, string>,
  current: TagInfo | undefined
): TagInfo {
  if (existing) {
    const r = existing.row;
    return {
      tag: String(r.container_tag),
      displayName: text(r.display_name) ?? "",
      projectPath: text(r.project_path),
      gitRepoUrl: text(r.git_repo_url),
      userName: text(r.user_name),
      userEmail: text(r.user_email),
    };
  }
  if (target.data.scope === "user") return getUserTagInfo();
  const key = target.data.projectId!;
  const portableTag = `${CONFIG.containerTagPrefix}_project_${key}`;
  if (projects.has(portableTag) && projects.get(portableTag) !== key)
    throw new Error("Conflicting local project");
  const matching = [...projects].filter(([, v]) => v === key);
  if (matching.length > 1) throw new Error("Ambiguous local project");
  if (current && matching[0]?.[0] === current.tag) return current;
  return { tag: matching[0]?.[0] ?? portableTag, displayName: "" };
}

export async function applyMemory(before: Entry | null, after: Entry | null): Promise<void> {
  const expected = before === null ? null : parseMemory(before);
  const next = after === null ? null : parseMemory(after);
  const target = next ?? expected;
  if (
    !target ||
    (expected &&
      (expected.id !== target.id ||
        expected.data.scope !== target.data.scope ||
        expected.data.projectId !== target.data.projectId))
  )
    throw new Error("Invalid memory transition");
  const { id } = target;
  const { rows, projects, current } = await inventory(target);
  const existing = rows.get(id);
  if (
    (existing && existing.shard.scope !== target.data.scope) ||
    !isDeepStrictEqual(existing ? portable(existing, projects) : null, expected)
  )
    throw stale();
  const local = destination(target, existing, projects, current);
  const { scope, hash } = extractScopeFromContainerTag(local.tag);
  if (scope !== target.data.scope) throw new Error("Invalid memory destination");
  const root = vault();
  if (!root && existing && metadata(existing.row).markdownRelPath !== undefined)
    throw new Error("Switch back to Markdown before modifying vault memories");
  const note = root
    ? prepareNote(root, id, local.tag, existing ? metadata(existing.row) : null, next)
    : null;
  if (isDeepStrictEqual(expected, next)) return;
  const d = next?.data;
  if (d) await embeddingService.warmup();
  const record = d
    ? {
        id,
        // Match reconciliation's normalized index while retaining exact Markdown
        // whitespace in the guarded vault file.
        content: root ? d.content.trim() : d.content,
        containerTag: local.tag,
        type: d.type,
        tags: d.tags.join(","),
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        sessionId: d.sessionId,
        metadata: JSON.stringify({
          ...d.metadata,
          backupProjectId: d.projectId,
          ...note?.metadata,
        }),
        displayName: d.displayName ?? (scope === "user" ? local.displayName : local.projectPath),
        userEmail: local.userEmail,
        userName: local.userName,
        projectPath: local.projectPath,
        projectName: d.projectName,
        gitRepoUrl: local.gitRepoUrl,
        vector: await embeddingService.embedWithTimeout(root ? d.content.trim() : d.content, {
          task: "document",
        }),
        tagsVector: d.tags.length
          ? await embeddingService.embedWithTimeout(formatTagsForEmbedding(d.tags), {
              task: "document",
            })
          : undefined,
      }
    : null;
  await shards.withScopeWriteLock(scope, hash, async () => {
    assertNoTursoMigrationInProgress();
    if (!existing) {
      const latest = await inventory(target);
      if (
        latest.rows.size ||
        destination(target, undefined, latest.projects, latest.current).tag !== local.tag
      )
        throw stale();
    }
    if (existing && !existsSync(existing.shard.dbPath)) throw stale();
    const shard = existing?.shard ?? (await shards.getWriteShard(scope, hash));
    if (existing && record) {
      const valid = await validateWriteShard(shard);
      if (!valid.ok) throw new Error(valid.message);
    }
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    try {
      await db.transaction("write", async (tx) => {
        const fresh = await tx.get(`SELECT ${columns} FROM memories WHERE id=?`, [id]);
        if (!isDeepStrictEqual(fresh, existing?.row ?? null)) throw stale();
        if (
          existing &&
          (await tx.run("DELETE FROM memories WHERE id=? AND deleted_at IS NULL", [id])) !== 1
        )
          throw stale();
        if (record) {
          await tursoVectorSearch.insertVectorInTransaction(tx, record);
          if (
            d?.isPinned &&
            (await tx.run("UPDATE memories SET is_pinned=1 WHERE id=?", [id])) !== 1
          )
            throw new Error("Failed to restore pin");
        }
        note?.publish();
      });
    } catch (error) {
      note?.rollback();
      throw error;
    }
    note?.finish();
    if (!existing) await shards.incrementVectorCount(shard.id);
    else if (!record) await shards.decrementVectorCount(shard.id);
  });
}
