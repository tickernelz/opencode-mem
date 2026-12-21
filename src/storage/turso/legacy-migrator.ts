import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import { connect } from "@tursodatabase/database";
import {
  buildConnectOptions,
  LegacyDiskAnnError,
  resolveDatabaseEncryption,
  tursoConnectionManager,
  wrapTursoOpenError,
} from "./connection-manager.js";
import { tursoShardManager } from "./shard-manager.js";

import { heartbeatTursoLock, readLiveTursoLock, releaseTursoLock } from "./operation-lock.js";
import {
  withSqliteFileLockRetry,
  renameSqliteDatabase,
  removeSqliteDatabase,
} from "./sqlite-handle-release.js";
import {
  BACKUP_SUFFIX,
  countMemories,
  isShardMigrationComplete,
  migrateMemoryShard,
  type ShardMigrationSidecar,
} from "./legacy-shard-migration.js";

const MIGRATION_MARKER = ".turso-migrated";
const MIGRATION_LOCK = ".turso-migrate.lock";
const REEMBED_SWAP_SUFFIX = ".reembed-swap.json";

interface MigrationMarker {
  completedAt: string;
  shards: Array<{ path: string; expectedCount: number; importedCount: number }>;
}

interface MigrationLock {
  id: string;
  pid: number;
  timestamp: string;
}

function readMarker(storagePath: string): MigrationMarker | null {
  const markerPath = join(storagePath, MIGRATION_MARKER);
  if (!existsSync(markerPath)) return null;
  try {
    const raw = readFileSync(markerPath, "utf-8");
    const parsed = JSON.parse(raw) as MigrationMarker;
    if (parsed.completedAt && Array.isArray(parsed.shards)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeMarker(storagePath: string, shards: MigrationMarker["shards"]): void {
  const marker: MigrationMarker = {
    completedAt: new Date().toISOString(),
    shards,
  };
  writeFileSync(join(storagePath, MIGRATION_MARKER), JSON.stringify(marker, null, 2), "utf-8");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function acquireMigrationLock(storagePath: string): string | null {
  const lockPath = join(storagePath, MIGRATION_LOCK);
  if (readLiveTursoLock(lockPath)) return null;

  const lock: MigrationLock = {
    id: randomUUID(),
    pid: process.pid,
    timestamp: new Date().toISOString(),
  };
  try {
    writeFileSync(lockPath, JSON.stringify(lock), { flag: "wx" });
    return lock.id;
  } catch {
    return null;
  }
}

async function acquireMigrationLockWithRetry(
  storagePath: string,
  maxAttempts = 3
): Promise<string> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const id = acquireMigrationLock(storagePath);
    if (id) {
      return id;
    }
    await sleep(200 + attempt * 150);
  }

  throw new Error("Turso legacy migration locked by another process");
}

function releaseMigrationLock(storagePath: string, id: string): void {
  releaseTursoLock(join(storagePath, MIGRATION_LOCK), id);
}

async function migrateDirectory(
  dirName: "users" | "projects",
  heartbeatMigrationLock: () => void
): Promise<Array<{ path: string; sidecar: ShardMigrationSidecar }>> {
  const dir = join(CONFIG.storagePath, dirName);
  const results: Array<{ path: string; sidecar: ShardMigrationSidecar }> = [];
  if (!existsSync(dir)) return results;

  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".db") || file.includes(BACKUP_SUFFIX)) continue;
    heartbeatMigrationLock();
    const dbPath = join(dir, file);
    const sidecar = await migrateMemoryShard(dbPath, heartbeatMigrationLock);
    if (sidecar) {
      results.push({ path: dbPath, sidecar });
    }
    heartbeatMigrationLock();
  }

  return results;
}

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

async function allShardsComplete(): Promise<boolean> {
  const paths = listAllShardDbPaths();
  if (paths.length === 0) return true;
  for (const dbPath of paths) {
    if (!(await isShardMigrationComplete(dbPath))) {
      return false;
    }
  }
  return true;
}

async function recoverInterruptedReembedSwaps(): Promise<void> {
  for (const dirName of ["users", "projects"] as const) {
    const dir = join(CONFIG.storagePath, dirName);
    if (!existsSync(dir)) continue;

    for (const file of readdirSync(dir)) {
      if (!file.endsWith(REEMBED_SWAP_SUFFIX)) continue;
      const statePath = join(dir, file);
      const expectedDbPath = statePath.slice(0, -REEMBED_SWAP_SUFFIX.length);
      try {
        const state = JSON.parse(readFileSync(statePath, "utf-8")) as {
          dbPath?: string;
          stagedPath?: string;
          backupPath?: string;
        };
        const stagedPath = state.stagedPath;
        const backupPath = state.backupPath;
        const valid =
          state.dbPath === expectedDbPath &&
          typeof stagedPath === "string" &&
          stagedPath.startsWith(`${expectedDbPath}.reembed-`) &&
          stagedPath.endsWith(".tmp") &&
          typeof backupPath === "string" &&
          backupPath.startsWith(`${expectedDbPath}.pre-reembed-`) &&
          backupPath.endsWith(".bak");
        if (!valid) {
          throw new Error("invalid re-embed swap state paths");
        }

        if (existsSync(expectedDbPath)) {
          if (existsSync(stagedPath)) {
            await withSqliteFileLockRetry(() => removeSqliteDatabase(stagedPath));
          }
        } else if (existsSync(stagedPath)) {
          // Target is absent after a crash mid-swap; retry covers Windows EPERM
          // while native handles release (same pattern as engine/encryption swaps).
          await withSqliteFileLockRetry(() => {
            if (existsSync(expectedDbPath)) removeSqliteDatabase(expectedDbPath);
            renameSqliteDatabase(stagedPath, expectedDbPath);
          });
        } else if (existsSync(backupPath)) {
          await withSqliteFileLockRetry(() => {
            if (existsSync(expectedDbPath)) removeSqliteDatabase(expectedDbPath);
            renameSqliteDatabase(backupPath, expectedDbPath);
          });
        } else {
          throw new Error("neither staged replacement nor source backup exists");
        }
        unlinkSync(statePath);
        log("Recovered interrupted re-embed shard swap", { dbPath: expectedDbPath });
      } catch (error) {
        throw new Error(`Failed to recover re-embed swap ${statePath}: ${String(error)}`, {
          cause: error,
        });
      }
    }
  }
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
      log("Legacy migration left unrecognized shard filename unregistered", { path });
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

// A writable Turso open can change the SQLite journal header before rejecting a DiskANN index.
async function checkLegacyIndexes(path: string): Promise<void> {
  const options = buildConnectOptions(resolveDatabaseEncryption());
  try {
    const db = await connect(path, { ...options, readonly: true });
    try {
      await db.all("SELECT 1");
    } finally {
      await db.close();
    }
  } catch (error) {
    const wrapped = wrapTursoOpenError(path, error);
    if (wrapped instanceof LegacyDiskAnnError) throw wrapped;
    // Leave lock, encryption and WAL recovery to the normal connection manager.
  }
}

export async function runLegacyTursoMigration(): Promise<void> {
  if (!existsSync(CONFIG.storagePath)) {
    mkdirSync(CONFIG.storagePath, { recursive: true });
  }

  await recoverInterruptedReembedSwaps();

  const marker = readMarker(CONFIG.storagePath);
  if (marker && (await allShardsComplete())) {
    await reconcileShardRegistry();
    return;
  }

  const lockId = await acquireMigrationLockWithRetry(CONFIG.storagePath);
  const heartbeatMigrationLock = () =>
    heartbeatTursoLock(join(CONFIG.storagePath, MIGRATION_LOCK), lockId);

  try {
    heartbeatMigrationLock();
    const dbFiles = ["metadata.db", "user-prompts.db", "user-profiles.db", "ai-sessions.db"]
      .map((file) => join(CONFIG.storagePath, file))
      .filter((path) => existsSync(path));
    for (const path of [...dbFiles, ...listAllShardDbPaths()]) {
      heartbeatMigrationLock();
      await checkLegacyIndexes(path);
    }
    for (const path of dbFiles) await tursoConnectionManager.getConnection(path);

    const migratedShards: MigrationMarker["shards"] = [];

    for (const dirName of ["users", "projects"] as const) {
      const dirResults = await migrateDirectory(dirName, heartbeatMigrationLock);
      for (const { path, sidecar } of dirResults) {
        migratedShards.push({
          path,
          expectedCount: sidecar.expectedCount,
          importedCount: sidecar.importedCount,
        });
      }
    }

    if (!(await allShardsComplete())) {
      throw new Error("Turso legacy migration incomplete: not all shards verified");
    }

    heartbeatMigrationLock();
    await reconcileShardRegistry();
    heartbeatMigrationLock();
    writeMarker(CONFIG.storagePath, migratedShards);
    log("Turso legacy migration complete", { storagePath: CONFIG.storagePath });
  } finally {
    releaseMigrationLock(CONFIG.storagePath, lockId);
  }
}
