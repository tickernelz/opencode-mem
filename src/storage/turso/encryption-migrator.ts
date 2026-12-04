import { connect } from "@tursodatabase/database";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import {
  resolveDatabaseEncryption,
  tursoConnectionManager,
  buildConnectOptions,
} from "./connection-manager.js";
import { acquireTursoOperationLock } from "./operation-lock.js";
import {
  withSqliteFileLockRetry,
  renameSqliteDatabase,
  copySqliteDatabase,
  removeSqliteDatabase,
} from "./sqlite-handle-release.js";
import { TursoDb, type SqlValue } from "./turso-db.js";
import { tursoShardManager } from "./shard-manager.js";

const ENCRYPT_MARKER = ".tursodb-encrypted-v1";
const ENCRYPT_SWAP_SUFFIX = ".encrypt-swap.json";

function asSqlValue(value: unknown): SqlValue {
  if (value == null) return null;
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return value;
  return String(value);
}

function markerPath(): string {
  return join(CONFIG.storagePath, ENCRYPT_MARKER);
}

function listDbFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".db") && !name.includes(".bak") && !name.includes(".tmp"))
    .map((name) => join(dir, name));
}

function collectCandidateDbs(): string[] {
  const root = CONFIG.storagePath;
  return [
    ...listDbFiles(root),
    ...listDbFiles(join(root, "users")),
    ...listDbFiles(join(root, "projects")),
  ];
}

async function isAlreadyEncrypted(dbPath: string): Promise<boolean> {
  const encryption = resolveDatabaseEncryption();
  if (!encryption) return false;
  try {
    const db = await connect(dbPath, buildConnectOptions(encryption));
    await db.close();
    return true;
  } catch {
    return false;
  }
}

async function canOpenPlain(dbPath: string): Promise<boolean> {
  try {
    const db = await connect(dbPath, buildConnectOptions());
    await db.close();
    return true;
  } catch {
    return false;
  }
}

async function tableColumns(db: TursoDb, table: string): Promise<Set<string>> {
  const rows = await db.all<{ name?: string }>(`PRAGMA table_info(${table})`);
  return new Set(rows.map((row) => String(row.name)));
}

async function ensureStagedColumn(
  stagedDb: TursoDb,
  stagedColumns: Set<string>,
  column: string,
  ddlType: string
): Promise<void> {
  if (stagedColumns.has(column)) return;
  await stagedDb.run(`ALTER TABLE memories ADD COLUMN ${column} ${ddlType}`);
  stagedColumns.add(column);
}

async function copyMemoriesEncrypted(
  sourceDb: TursoDb,
  stagedDb: TursoDb,
  heartbeat: () => void
): Promise<void> {
  const sourceColumns = await tableColumns(sourceDb, "memories");
  const stagedColumns = await tableColumns(stagedDb, "memories");

  // sqlite_master CREATE often predates ALTER-added columns; materialize them
  // on the staged DB before copying so modern shards keep session_id/deleted_at.
  if (sourceColumns.has("session_id")) {
    await ensureStagedColumn(stagedDb, stagedColumns, "session_id", "TEXT");
  }
  if (sourceColumns.has("deleted_at")) {
    await ensureStagedColumn(stagedDb, stagedColumns, "deleted_at", "INTEGER");
  }

  const hasSessionId = sourceColumns.has("session_id") && stagedColumns.has("session_id");
  const hasDeletedAt = sourceColumns.has("deleted_at") && stagedColumns.has("deleted_at");

  const selectExtra = [
    hasSessionId ? "session_id" : null,
    hasDeletedAt ? "deleted_at" : null,
  ].filter(Boolean);
  const selectSql = `
    SELECT
      id, content,
      vector_extract(vector) AS vector,
      CASE WHEN tags_vector IS NOT NULL THEN vector_extract(tags_vector) ELSE NULL END AS tags_vector,
      container_tag, tags, type, created_at, updated_at, metadata,
      display_name, user_name, user_email, project_path, project_name, git_repo_url, is_pinned
      ${selectExtra.length ? `, ${selectExtra.join(", ")}` : ""}
    FROM memories
  `;
  const rows = await sourceDb.all(selectSql);

  const insertCols = [
    "id",
    "content",
    "vector",
    "tags_vector",
    "container_tag",
    "tags",
    "type",
    "created_at",
    "updated_at",
    "metadata",
    "display_name",
    "user_name",
    "user_email",
    "project_path",
    "project_name",
    "git_repo_url",
    "is_pinned",
    ...(hasSessionId ? ["session_id"] : []),
    ...(hasDeletedAt ? ["deleted_at"] : []),
  ];

  for (const row of rows) {
    const hasTagsVector = row.tags_vector != null;
    const valueSql = insertCols
      .map((col) => {
        if (col === "vector") return "vector32(?)";
        if (col === "tags_vector") return hasTagsVector ? "vector32(?)" : "NULL";
        return "?";
      })
      .join(", ");
    const args: SqlValue[] = [];
    for (const col of insertCols) {
      if (col === "tags_vector" && !hasTagsVector) continue;
      if (col === "vector" || col === "tags_vector") {
        args.push(String(row[col]));
        continue;
      }
      if (col === "is_pinned") {
        args.push(asSqlValue(row.is_pinned ?? 0));
        continue;
      }
      args.push(asSqlValue(row[col]));
    }
    await stagedDb.run(
      `INSERT OR REPLACE INTO memories (${insertCols.join(", ")}) VALUES (${valueSql})`,
      args
    );
    heartbeat();
  }
}

async function dumpAndReloadEncrypted(dbPath: string, heartbeat: () => void): Promise<void> {
  const encryption = resolveDatabaseEncryption();
  if (!encryption) {
    throw new Error("databaseEncryptionKey is required for encryption migration");
  }

  await tursoConnectionManager.closeConnection(dbPath);

  const stagedPath = `${dbPath}.encrypt-${Date.now()}.tmp`;
  const backupPath = `${dbPath}.pre-encrypt-${Date.now()}.bak`;

  // Re-open plain to copy rows into encrypted staged DB.
  const source = await connect(dbPath, buildConnectOptions());
  const sourceDb = new TursoDb(source);
  const staged = await connect(stagedPath, buildConnectOptions(encryption));
  const stagedDb = new TursoDb(staged);

  try {
    const sourceUserVersion = Number(
      (await sourceDb.get<{ user_version?: number }>(`PRAGMA user_version`))?.user_version ?? 0
    );

    const tables = await sourceDb.all<{ name: string }>(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE '__turso_internal_%'
         AND name NOT LIKE '%_fts%'
         AND sql NOT LIKE 'CREATE VIRTUAL TABLE%'`
    );
    const tableNames = tables.map((row) => String(row.name));
    for (const table of tableNames) {
      heartbeat();
      const create = await sourceDb.get<{ sql?: string }>(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
        [table]
      );
      if (!create?.sql) continue;
      await stagedDb.run(String(create.sql));

      if (table === "memories") {
        await copyMemoriesEncrypted(sourceDb, stagedDb, heartbeat);
        continue;
      }

      const rows = await sourceDb.all(`SELECT * FROM ${table}`);
      if (rows.length === 0) continue;
      const columns = Object.keys(rows[0]!);
      const placeholders = columns.map(() => "?").join(", ");
      for (const row of rows) {
        await stagedDb.run(
          `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`,
          columns.map((col) => asSqlValue(row[col]))
        );
        heartbeat();
      }
    }

    const indexes = await sourceDb.all<{ sql?: string }>(
      `SELECT sql FROM sqlite_master
       WHERE type = 'index'
         AND sql IS NOT NULL
         AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE '__turso_internal_%'`
    );
    for (const index of indexes) {
      if (!index.sql) continue;
      try {
        await stagedDb.run(String(index.sql));
      } catch {
        // may already exist
      }
      heartbeat();
    }

    // Preserve schema migration watermark so ensureShardSchema does not re-run
    // ALTER ADD on columns already present from a modern source shard.
    await stagedDb.run(`PRAGMA user_version = ${Math.trunc(sourceUserVersion)}`);
  } finally {
    await sourceDb.close();
    await stagedDb.close();
  }

  // Journal the swap so a crash between backup/remove/rename can be recovered
  // on the next startup (same pattern as re-embed).
  const swapStatePath = `${dbPath}${ENCRYPT_SWAP_SUFFIX}`;
  heartbeat();
  writeFileSync(swapStatePath, JSON.stringify({ dbPath, stagedPath, backupPath }), "utf-8");
  try {
    await withSqliteFileLockRetry(() => {
      copySqliteDatabase(dbPath, backupPath);
      removeSqliteDatabase(dbPath);
      renameSqliteDatabase(stagedPath, dbPath);
    });
    heartbeat();

    // Verify encrypted open
    const verify = await connect(dbPath, buildConnectOptions(encryption));
    await verify.close();
    unlinkSync(swapStatePath);
  } catch (error) {
    if (existsSync(dbPath) && existsSync(swapStatePath)) {
      unlinkSync(swapStatePath);
    }
    if (existsSync(stagedPath) && existsSync(dbPath)) {
      await withSqliteFileLockRetry(() => removeSqliteDatabase(stagedPath));
    }
    throw error;
  }

  log("Encrypted database at rest", { dbPath, backupPath });
}

/** Recover DB files left mid-swap by a crashed encryption migration. */
export async function recoverInterruptedEncryptSwaps(): Promise<void> {
  if (!existsSync(CONFIG.storagePath)) {
    mkdirSync(CONFIG.storagePath, { recursive: true });
  }

  const dirs = [
    CONFIG.storagePath,
    join(CONFIG.storagePath, "users"),
    join(CONFIG.storagePath, "projects"),
  ];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(ENCRYPT_SWAP_SUFFIX)) continue;
      const statePath = join(dir, file);
      const expectedDbPath = statePath.slice(0, -ENCRYPT_SWAP_SUFFIX.length);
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
          stagedPath.startsWith(`${expectedDbPath}.encrypt-`) &&
          stagedPath.endsWith(".tmp") &&
          typeof backupPath === "string" &&
          backupPath.startsWith(`${expectedDbPath}.pre-encrypt-`) &&
          backupPath.endsWith(".bak");
        if (!valid) {
          throw new Error("invalid encrypt swap state paths");
        }

        if (existsSync(expectedDbPath)) {
          if (existsSync(stagedPath)) {
            await withSqliteFileLockRetry(() => removeSqliteDatabase(stagedPath));
          }
        } else if (existsSync(stagedPath)) {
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
        log("Recovered interrupted encryption shard swap", { dbPath: expectedDbPath });
      } catch (error) {
        throw new Error(`Failed to recover encrypt swap ${statePath}: ${String(error)}`, {
          cause: error,
        });
      }
    }
  }
}

/**
 * When database encryption is enabled (or a key is configured), convert
 * plaintext shards to encrypted Turso DB files. No-op when encryption is off.
 */
export async function runDatabaseEncryptionMigration(): Promise<void> {
  const encryption = resolveDatabaseEncryption();
  if (!encryption) return;
  if (existsSync(markerPath())) return;

  const candidates = collectCandidateDbs();
  const release = acquireTursoOperationLock("tursodb-encrypt");
  const heartbeat = release.heartbeat;
  try {
    for (const path of candidates) {
      heartbeat();
      if (await isAlreadyEncrypted(path)) continue;
      if (!(await canOpenPlain(path))) {
        throw new Error(
          `Cannot open ${path} as plaintext for encryption migration. ` +
            `If it is already encrypted with a different key, update databaseEncryptionKey.`
        );
      }
      await dumpAndReloadEncrypted(path, heartbeat);
    }
    heartbeat();
    writeFileSync(
      markerPath(),
      JSON.stringify({
        migratedAt: new Date().toISOString(),
        cipher: encryption.cipher,
      })
    );
  } finally {
    tursoShardManager.reset();
    release();
  }
}
