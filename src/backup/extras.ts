import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CONFIG } from "../config.js";
import { getUserTagInfo } from "../memory/tags.js";
import { stripProfileEmbeddings } from "../profile/user-profile/profile-utils.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { assertNoTursoMigrationInProgress } from "../storage/turso/operation-lock.js";
import {
  applySchemaMigrations,
  SKILLS_MIGRATIONS,
  USER_PROFILES_MIGRATIONS,
  USER_PROMPTS_MIGRATIONS,
} from "../storage/turso/schema-migrations.js";
import type { TursoTx } from "../storage/turso/turso-db.js";
import { parseExtra, type Extra } from "./extra-schema.js";
import type { Entry } from "./types.js";

const stores = {
  profile: ["user-profiles.db", USER_PROFILES_MIGRATIONS],
  prompt: ["user-prompts.db", USER_PROMPTS_MIGRATIONS],
  skill: ["skills.db", SKILLS_MIGRATIONS],
} as const;

async function open(kind: Extra["kind"]) {
  const [label, migrations] = stores[kind];
  const dbPath = join(CONFIG.storagePath, label);
  const db = await tursoConnectionManager.getConnection(dbPath);
  await applySchemaMigrations(db, migrations, { dbPath, label });
  return db;
}

// Optional stores may never have been initialized. Don't create or migrate an
// empty replacement while taking an inventory.
async function existingStore(kind: Extra["kind"]) {
  assertNoTursoMigrationInProgress();
  const path = join(CONFIG.storagePath, stores[kind][0]);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) {
    if (
      ["-wal", "-shm", "-tshm"].some((suffix) =>
        lstatSync(path + suffix, { throwIfNoEntry: false })
      )
    )
      throw new Error(`Missing ${kind} database`);
    return null;
  }
  if (!stat.isFile() || !stat.size) throw new Error(`Invalid ${kind} database`);
  return tursoConnectionManager.getConnection(path);
}

type Row = Record<string, unknown>;
function portable(kind: Extra["kind"], row: Row) {
  const createdAt = row.created_at;
  const content = row.content;
  switch (kind) {
    case "skill":
      return {
        kind,
        id: row.id,
        data: {
          name: row.name,
          description: row.description,
          content,
          containerTag: row.container_tag,
          createdAt,
          updatedAt: row.updated_at,
        },
      };
    case "prompt":
      return { kind, id: row.id, data: { content, createdAt } };
    case "profile": {
      let profileData;
      try {
        profileData = stripProfileEmbeddings(JSON.parse(String(row.profile_data)));
      } catch {
        throw new Error("Invalid stored profile");
      }
      return {
        kind,
        id: "current",
        data: { profileData, totalPromptsAnalyzed: row.total_prompts_analyzed },
      };
    }
  }
}

export function validateExtra(entry: Entry): void {
  parseExtra(entry);
}

export async function readExtras(include: {
  profile: boolean;
  skills: boolean;
  prompts: boolean;
}): Promise<Entry[]> {
  const entries: Entry[] = [];
  if (include.profile) {
    const db = await existingStore("profile");
    const row = await db?.get("SELECT * FROM user_profiles WHERE user_id = ? AND is_active = 1", [
      getUserTagInfo().userEmail || "unknown",
    ]);
    if (row) entries.push(parseExtra(portable("profile", row)));
  }
  if (include.skills) {
    const db = await existingStore("skill");
    for (const row of (await db?.all("SELECT * FROM skills ORDER BY id")) ?? [])
      entries.push(parseExtra(portable("skill", row)));
  }
  if (include.prompts) {
    const db = await existingStore("prompt");
    for (const row of (await db?.all(
      "SELECT id,content,created_at FROM user_prompts ORDER BY id"
    )) ?? [])
      entries.push(parseExtra(portable("prompt", row)));
  }
  return entries;
}

async function write(
  tx: TursoTx,
  entry: Extra,
  existing: Row | null,
  user: ReturnType<typeof getUserTagInfo> | null
) {
  const { id } = entry;
  switch (entry.kind) {
    case "skill": {
      // Manager updates materialize Markdown or recursively remove the skill directory.
      // A restore must do neither, even when replacing a previously trusted skill.
      const d = entry.data;
      const args = [d.name, d.description, d.content, d.containerTag, d.createdAt, d.updatedAt, id];
      await tx.run(
        existing
          ? `UPDATE skills SET name=?,description=?,content=?,container_tag=?,created_at=?,updated_at=?,enabled=0,autoinvoke=0 WHERE id=?`
          : `INSERT INTO skills(name,description,content,container_tag,created_at,updated_at,id,enabled,autoinvoke) VALUES(?,?,?,?,?,?,?,0,0)`,
        args
      );
      break;
    }
    case "prompt": {
      const d = entry.data;
      if (existing)
        await tx.run("UPDATE user_prompts SET content=?,created_at=? WHERE id=?", [
          d.content,
          d.createdAt,
          id,
        ]);
      else
        await tx.run(
          `INSERT INTO user_prompts(content,created_at,id,session_id,message_id,captured,user_learning_captured) VALUES(?,?,?,?,?,1,1)`,
          [d.content, d.createdAt, id, `backup:${id}`, `backup:${id}`]
        );
      break;
    }
    case "profile": {
      const now = Date.now();
      const args = [JSON.stringify(entry.data.profileData), entry.data.totalPromptsAnalyzed, now];
      if (existing)
        await tx.run(
          `UPDATE user_profiles SET profile_data=?,total_prompts_analyzed=?,last_analyzed_at=?,version=version+1 WHERE id=?`,
          [...args, String(existing.id)]
        );
      else if (user)
        await tx.run(
          `INSERT INTO user_profiles(profile_data,total_prompts_analyzed,last_analyzed_at,id,user_id,display_name,user_name,user_email,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
          [
            ...args,
            `profile_${crypto.randomUUID()}`,
            user.userEmail || "unknown",
            user.displayName,
            user.userName || "unknown",
            user.userEmail || "unknown",
            now,
          ]
        );
    }
  }
}

export async function applyExtra(before: Entry | null, after: Entry | null): Promise<void> {
  const expected = before === null ? null : parseExtra(before);
  const next = after === null ? null : parseExtra(after);
  const target = next ?? expected;
  if (!target || (expected && (expected.kind !== target.kind || expected.id !== target.id)))
    throw new Error("Invalid backup extra transition");
  const { kind, id } = target;
  const user = kind === "profile" ? getUserTagInfo() : null;
  const db = await open(kind);
  await db.transaction("write", async (tx) => {
    const row = user
      ? await tx.get("SELECT * FROM user_profiles WHERE user_id=?", [user.userEmail || "unknown"])
      : kind === "skill"
        ? await tx.get("SELECT * FROM skills WHERE id=?", [id])
        : await tx.get("SELECT * FROM user_prompts WHERE id=?", [id]);
    const current = row ? portable(kind, row) : null;
    if (!isDeepStrictEqual(current, expected) || (kind === "profile" && row && !row.is_active))
      throw new Error("Stale or redacted backup extra");
    if (isDeepStrictEqual(expected, next)) return;
    if (row && kind === "skill" && row.enabled)
      throw new Error("Disable the local skill before restoring");
    if (row && kind === "prompt" && (row.captured !== 1 || row.user_learning_captured !== 1))
      throw new Error("Prompt processing is pending");
    if (next) return write(tx, next, row, user);
    if (kind === "skill") await tx.run("DELETE FROM skills WHERE id=?", [id]);
    else if (kind === "prompt") await tx.run("DELETE FROM user_prompts WHERE id=?", [id]);
    else await tx.run("DELETE FROM user_profiles WHERE id=?", [String(row!.id)]);
  });
}
