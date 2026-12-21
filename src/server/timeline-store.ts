import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import type { TursoDb } from "../storage/turso/turso-db.js";
import type { ShardInfo } from "../storage/turso/types.js";
import { userPromptManager } from "../profile/user-prompt/user-prompt-manager.js";
import { safeJSONParse, safeToISOString, getProjectPathFromTag } from "./api-common.js";

const visible =
  "deleted_at IS NULL AND (instr(container_tag, '_project_') > 0 OR instr(container_tag, '_user_') > 0)";
export type Source = { db: TursoDb; where: string; args: string[]; kind: "memory" | "prompt" };
export type Key = { id: string; created_at: number; is_pinned: number; link: string | null };

async function openShard(shard: ShardInfo) {
  const db = await tursoConnectionManager.getConnection(shard.dbPath);
  await tursoShardManager.ensureShardSchema?.(db);
  return db;
}
export async function countActiveMemories(shards: ShardInfo[]) {
  let total = 0;
  for (const shard of shards) {
    total += await countKeys(await memorySource(shard));
  }
  return total;
}
export async function memorySource(shard: ShardInfo, tag?: string): Promise<Source> {
  return {
    db: await openShard(shard),
    kind: "memory",
    where: tag ? "deleted_at IS NULL AND container_tag = ?" : visible,
    args: tag ? [tag] : [],
  };
}
function slots(values: string[]) {
  return values.map(() => "?").join(",");
}
export async function promptSource(tags: string[]): Promise<Source> {
  const paths = new Set<string>();
  for (const tag of tags) {
    const path = await getProjectPathFromTag(tag);
    // A user tag (or any unresolved project) historically includes every prompt.
    if (!path) {
      paths.clear();
      break;
    }
    paths.add(path.replace(/\\/g, "/"));
  }
  const db = await userPromptManager.timelineConnection();
  const args = [...paths];
  return {
    db,
    kind: "prompt",
    args,
    where:
      "captured = 1" +
      (args.length ? ` AND REPLACE(project_path, '\\', '/') IN (${slots(args)})` : ""),
  };
}

const memoryLink = "CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.promptId') END";
function table(source: Source) {
  return source.kind === "memory" ? "memories" : "user_prompts";
}
export async function countKeys(source: Source) {
  const row = await source.db.get(
    `SELECT COUNT(*) AS n FROM ${table(source)} WHERE ${source.where}`,
    source.args
  );
  if (!row) throw new Error(`Missing ${source.kind} count`);
  return Number(row.n);
}
export async function readKeys(source: Source, limit: number, offset: number, links: boolean) {
  const memory = source.kind === "memory";
  const pin = memory ? "COALESCE(is_pinned,0)" : "0";
  const keys = await source.db.all<Key>(
    `SELECT id, created_at, ${pin} AS is_pinned, ${memory ? "NULL" : "linked_memory_id"} AS link
     FROM ${table(source)} WHERE ${source.where}
     ORDER BY ${memory ? "is_pinned DESC," : ""} created_at DESC, id ASC LIMIT ? OFFSET ?`,
    [...source.args, limit, offset]
  );
  // Avoid parsing metadata for every row in the SQL sort, especially on deep pages.
  if (memory && links) {
    const prompts = await linksById(
      source,
      keys.map((key) => key.id)
    );
    for (const key of keys) key.link = prompts.get(key.id) ?? null;
  }
  return keys;
}
export async function linksById(source: Source, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const link = source.kind === "memory" ? memoryLink : "linked_memory_id";
  const rows = await source.db.all<{ id: string; link: string }>(
    `SELECT id, ${link} AS link FROM ${table(source)} WHERE ${source.where} AND id IN (${slots(ids)})`,
    [...source.args, ...ids]
  );
  return new Map(rows.map((row) => [row.id, row.link]));
}

export async function hydrate(source: Source, ids: string[]) {
  const fields =
    source.kind === "memory"
      ? "type,tags,updated_at,metadata,display_name,user_name,user_email,project_name,git_repo_url,is_pinned"
      : "session_id,linked_memory_id";
  const rows = await source.db.all(
    `SELECT id,content,created_at,project_path,${fields} FROM ${table(source)} WHERE ${source.where} AND id IN (${slots(ids)})`,
    [...source.args, ...ids]
  );
  return rows.map((r) => {
    const base = {
      id: String(r.id),
      content: r.content,
      createdAt: safeToISOString(r.created_at),
      projectPath: r.project_path,
    };
    if (source.kind === "prompt")
      return {
        ...base,
        type: "prompt",
        sessionId: r.session_id,
        linkedMemoryId: r.linked_memory_id || null,
      };
    const metadata = safeJSONParse(r.metadata);
    return {
      ...base,
      type: "memory",
      memoryType: r.type,
      tags: r.tags
        ? String(r.tags)
            .split(",")
            .map((t) => t.trim())
        : [],
      updatedAt: r.updated_at ? safeToISOString(r.updated_at) : undefined,
      metadata,
      linkedPromptId: metadata?.promptId,
      displayName: r.display_name,
      userName: r.user_name,
      userEmail: r.user_email,
      projectName: r.project_name,
      gitRepoUrl: r.git_repo_url,
      isPinned: Number(r.is_pinned) === 1,
    };
  });
}
