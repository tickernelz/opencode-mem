import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import { tursoConnectionManager } from "./connection-manager.js";
import { tursoShardManager } from "./shard-manager.js";
import type { TursoDb } from "./turso-db.js";

const SIDECAR_SUFFIX = ".turso-migrate.json";
const BACKUP_SUFFIX = ".legacy.bak";

export const LEGACY_STORE_UNSUPPORTED =
  "opencode-mem 3.0 no longer migrates legacy libSQL/DiskANN stores. Start once on the latest 2.x release to migrate, then upgrade to 3.0.";

export const STORE_OPEN_FAILED_PREFIX = "opencode-mem: cannot open memory shard";

function listAllShardDbPaths(): string[] {
  const paths: string[] = [];
  for (const dirName of ["users", "projects"] as const) {
    const dir = join(CONFIG.storagePath, dirName);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".db") || file.includes(BACKUP_SUFFIX)) continue;
      paths.push(join(dir, file));
    }
  }
  return paths;
}

async function countMemories(db: TursoDb): Promise<number> {
  const row = await db.get(`SELECT COUNT(*) as count FROM memories`);
  return Number(row?.count ?? 0);
}

async function hasMemoriesTable(db: TursoDb): Promise<boolean> {
  const row = await db.get(`SELECT name FROM sqlite_master WHERE type='table' AND name='memories'`);
  return Boolean(row);
}

async function isTursoVectorShardReady(db: TursoDb): Promise<boolean> {
  try {
    const metaRow = await db.get(
      `SELECT value FROM shard_metadata WHERE key = 'embedding_dimensions'`
    );
    if (!metaRow?.value) {
      return false;
    }

    const storedDimensions = Number(metaRow.value);
    if (!Number.isInteger(storedDimensions) || storedDimensions <= 0) {
      return false;
    }

    const count = await countMemories(db);
    if (count === 0) {
      return true;
    }

    const probe = await db.get(`SELECT vector_extract(vector) AS extracted FROM memories LIMIT 1`);
    if (probe?.extracted == null) return false;
    const extracted = JSON.parse(String(probe.extracted)) as unknown;
    return Array.isArray(extracted) && extracted.length === storedDimensions;
  } catch {
    return false;
  }
}

function hasPendingLegacySidecar(dbPath: string): boolean {
  const path = `${dbPath}${SIDECAR_SUFFIX}`;
  if (!existsSync(path)) return false;
  try {
    const sidecar = JSON.parse(readFileSync(path, "utf-8")) as { status?: string };
    return sidecar.status === "pending";
  } catch {
    return true;
  }
}

async function shardNeedsLegacyMigration(dbPath: string): Promise<boolean> {
  if (existsSync(backupPath(dbPath)) && hasPendingLegacySidecar(dbPath)) {
    return true;
  }
  if (hasPendingLegacySidecar(dbPath)) {
    return true;
  }
  let db: TursoDb;
  try {
    db = await tursoConnectionManager.getConnection(dbPath);
  } catch (error) {
    // Locks, wrong encryption keys, and corrupt files must not be reported as
    // "legacy store — run 2.x". Only sidecar / vector-shape checks mean legacy.
    throw new Error(
      `${STORE_OPEN_FAILED_PREFIX} ${dbPath}: ${String(error)}. ` +
        `This was not treated as a legacy libSQL/DiskANN store — check locks, encryption keys, and file integrity.`,
      { cause: error }
    );
  }
  if (!(await hasMemoriesTable(db))) {
    // Empty / brand-new file opened by the engine is fine.
    return false;
  }
  return !(await isTursoVectorShardReady(db));
}

function backupPath(dbPath: string): string {
  return `${dbPath}${BACKUP_SUFFIX}`;
}

async function reconcileShardRegistry(): Promise<void> {
  const parsedShards: Array<{
    path: string;
    scope: "user" | "project";
    scopeHash: string;
    shardIndex: number;
    vectorCount: number;
  }> = [];

  for (const path of listAllShardDbPaths()) {
    const match = /^(user|project)_([a-f0-9]{16})_shard_(\d+)\.db$/.exec(basename(path));
    if (!match) {
      log("Store bootstrap left unrecognized shard filename unregistered", { path });
      continue;
    }

    const db = await tursoConnectionManager.getConnection(path);
    parsedShards.push({
      path,
      scope: match[1] as "user" | "project",
      scopeHash: match[2]!,
      shardIndex: Number(match[3]),
      vectorCount: await countMemories(db),
    });
  }

  const highestIndexByScope = new Map<string, number>();
  for (const shard of parsedShards) {
    const key = `${shard.scope}:${shard.scopeHash}`;
    highestIndexByScope.set(key, Math.max(highestIndexByScope.get(key) ?? -1, shard.shardIndex));
  }

  for (const shard of parsedShards) {
    const key = `${shard.scope}:${shard.scopeHash}`;
    await tursoShardManager.registerExistingShard(
      shard.scope,
      shard.scopeHash,
      shard.shardIndex,
      shard.path,
      shard.vectorCount,
      shard.shardIndex === highestIndexByScope.get(key)
    );
  }
}

/**
 * 3.0 store bootstrap: no DiskANN/libSQL rewrite. Reconcile the shard registry
 * for modern Turso stores; fail fast if a legacy store still needs 2.x migration.
 */
export async function ensureModernTursoStore(): Promise<void> {
  if (!existsSync(CONFIG.storagePath)) {
    mkdirSync(CONFIG.storagePath, { recursive: true });
  }

  const paths = listAllShardDbPaths();
  for (const dbPath of paths) {
    if (await shardNeedsLegacyMigration(dbPath)) {
      throw new Error(LEGACY_STORE_UNSUPPORTED);
    }
  }

  await reconcileShardRegistry();
}
