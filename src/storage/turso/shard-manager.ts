import { join, basename, resolve, relative } from "node:path";
import { existsSync, unlinkSync } from "node:fs";
import { CONFIG } from "../../config.js";
import {
  computeEmbeddingConfigFingerprint,
  embeddingFingerprintsMatch,
  EMBEDDING_CONFIG_FINGERPRINT_KEY,
  resolveStoredEmbeddingFingerprint,
} from "../../embedding/embedding-config-fingerprint.js";
import { assertSafeScopeHash } from "../../memory/memory-scope.js";
import { tursoConnectionManager } from "./connection-manager.js";
import { log } from "../../shared/logger.js";
import { assertNoTursoMigrationInProgress } from "./operation-lock.js";
import { withSqliteFileLockRetry, renameSqliteDatabase } from "./sqlite-handle-release.js";
import type { ShardInfo } from "./types.js";
import type { TursoDb } from "./turso-db.js";
import {
  applySchemaMigrations,
  METADATA_DB_MIGRATIONS,
  memoryShardMigrations,
} from "./schema-migrations.js";

const METADATA_DB_NAME = "metadata.db";

function getValidatedEmbeddingDimensions(dimensions = CONFIG.embeddingDimensions): number {
  const dims = dimensions;
  if (!Number.isInteger(dims) || dims <= 0 || dims > 65536) {
    throw new Error(`Invalid embeddingDimensions config: ${dims}`);
  }
  return dims;
}

function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("UNIQUE constraint failed") || message.includes("SQLITE_CONSTRAINT");
}

export class TursoShardManager {
  private metadataDb: TursoDb | null = null;
  private metadataPath = "";
  private initPromise: Promise<void> | null = null;
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  reset(): void {
    this.metadataDb = null;
    this.initPromise = null;
    this.metadataPath = "";
    this.writeLocks.clear();
  }

  async withScopeWriteLock<T>(
    scope: "user" | "project",
    scopeHash: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const key = `${scope}:${scopeHash}`;
    const previous = this.writeLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = previous.catch(() => undefined).then(() => gate);
    this.writeLocks.set(key, next);

    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.writeLocks.get(key) === next) {
        this.writeLocks.delete(key);
      }
    }
  }

  private async ensureInitialized(): Promise<TursoDb> {
    this.metadataPath = join(CONFIG.storagePath, METADATA_DB_NAME);

    if (this.initPromise) {
      await this.initPromise;
    }

    // Connection manager is authoritative: migrators may close/replace metadata.db
    // underneath a cached TursoDb handle (encryption/engine rewrite).
    if (this.metadataDb) {
      const current = await tursoConnectionManager.getConnection(this.metadataPath);
      if (current === this.metadataDb) {
        return this.metadataDb;
      }
      this.metadataDb = current;
      await this.initMetadataDb(this.metadataDb);
      return this.metadataDb;
    }

    this.initPromise = (async () => {
      try {
        this.metadataDb = await tursoConnectionManager.getConnection(this.metadataPath);
        await this.initMetadataDb(this.metadataDb);
      } catch (error) {
        this.initPromise = null;
        this.metadataDb = null;
        throw error;
      }
    })();

    await this.initPromise;
    return this.metadataDb!;
  }

  private async initMetadataDb(db: TursoDb): Promise<void> {
    await applySchemaMigrations(db, METADATA_DB_MIGRATIONS, {
      dbPath: this.metadataPath,
      label: "metadata.db",
    });
  }

  getShardPath(scope: "user" | "project", scopeHash: string, shardIndex: number): string {
    assertSafeScopeHash(scopeHash);
    const scopeDir = resolve(CONFIG.storagePath, `${scope}s`);
    const fullPath = resolve(join(scopeDir, `${scope}_${scopeHash}_shard_${shardIndex}.db`));
    const relativePath = relative(scopeDir, fullPath);
    if (relativePath.startsWith("..") || relativePath.includes("..")) {
      throw new Error(`Shard path escapes storage directory: ${fullPath}`);
    }
    return fullPath;
  }

  private resolveStoredPath(storedPath: string, scope: string): string {
    const fileName = basename(storedPath);
    return join(CONFIG.storagePath, `${scope}s`, fileName);
  }

  async getActiveShard(scope: "user" | "project", scopeHash: string): Promise<ShardInfo | null> {
    const metadataDb = await this.ensureInitialized();
    const row = await metadataDb.get(
      `
      SELECT * FROM shards
      WHERE scope = ? AND scope_hash = ? AND is_active = 1
      ORDER BY shard_index DESC LIMIT 1
    `,
      [scope, scopeHash]
    );

    if (!row) return null;
    return this.rowToShardInfo(row);
  }

  async getAllShards(scope: "user" | "project", scopeHash: string): Promise<ShardInfo[]> {
    const metadataDb = await this.ensureInitialized();
    const rows =
      scopeHash === ""
        ? await metadataDb.all(
            `
          SELECT * FROM shards
          WHERE scope = ?
          ORDER BY shard_index ASC
        `,
            [scope]
          )
        : await metadataDb.all(
            `
          SELECT * FROM shards
          WHERE scope = ? AND scope_hash = ?
          ORDER BY shard_index ASC
        `,
            [scope, scopeHash]
          );

    return rows.map((row) => this.rowToShardInfo(row));
  }

  async createShard(
    scope: "user" | "project",
    scopeHash: string,
    shardIndex: number
  ): Promise<ShardInfo> {
    const metadataDb = await this.ensureInitialized();
    const fullPath = this.getShardPath(scope, scopeHash, shardIndex);
    const storedPath = join(`${scope}s`, basename(fullPath)).replace(/\\/g, "/");
    const now = Date.now();

    // Initialize the shard file BEFORE inserting the registry row. If init throws
    // (disk full, permissions), the registry stays free of an orphan row that points
    // at an uninitialized file — such a row would later fail validateWriteShard on every
    // getWriteShard and brick all writes to this scope. initShardDb is idempotent.
    const shardDb = await tursoConnectionManager.getConnection(fullPath);
    await this.initShardDb(shardDb);

    let result;
    try {
      result = await metadataDb.execute(
        `
      INSERT INTO shards (scope, scope_hash, shard_index, db_path, vector_count, is_active, created_at)
      VALUES (?, ?, ?, ?, 0, 1, ?)
    `,
        [scope, scopeHash, shardIndex, storedPath, now]
      );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const existing = await metadataDb.get(
          `
          SELECT * FROM shards
          WHERE scope = ? AND scope_hash = ? AND shard_index = ?
        `,
          [scope, scopeHash, shardIndex]
        );
        if (existing) {
          return this.rowToShardInfo(existing);
        }
      }
      throw error;
    }

    return {
      id: Number(result.lastInsertRowid),
      scope,
      scopeHash,
      shardIndex,
      dbPath: fullPath,
      vectorCount: 0,
      isActive: true,
      createdAt: now,
    };
  }

  async registerExistingShard(
    scope: "user" | "project",
    scopeHash: string,
    shardIndex: number,
    dbPath: string,
    vectorCount: number,
    isActive: boolean
  ): Promise<ShardInfo> {
    assertSafeScopeHash(scopeHash);
    const metadataDb = await this.ensureInitialized();
    const storedPath = join(`${scope}s`, basename(dbPath)).replace(/\\/g, "/");
    const now = Date.now();

    await metadataDb.execute(
      `
        INSERT INTO shards (
          scope, scope_hash, shard_index, db_path, vector_count, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope, scope_hash, shard_index) DO UPDATE SET
          db_path = excluded.db_path,
          vector_count = excluded.vector_count,
          is_active = excluded.is_active
      `,
      [scope, scopeHash, shardIndex, storedPath, vectorCount, isActive ? 1 : 0, now]
    );

    const row = await metadataDb.get(
      `SELECT * FROM shards WHERE scope = ? AND scope_hash = ? AND shard_index = ?`,
      [scope, scopeHash, shardIndex]
    );
    if (!row) {
      throw new Error(`Failed to register shard ${scope}/${scopeHash}#${shardIndex}`);
    }
    return this.rowToShardInfo(row);
  }

  async initShardDb(
    db: TursoDb,
    dimensions = CONFIG.embeddingDimensions,
    embeddingModel = CONFIG.embeddingModel
  ): Promise<void> {
    const dims = getValidatedEmbeddingDimensions(dimensions);

    await this.ensureShardSchema(db, dims);

    const fingerprint = computeEmbeddingConfigFingerprint({
      model: embeddingModel,
      dimensions: dims,
    });

    await db.batch([
      {
        sql: `
          INSERT OR REPLACE INTO shard_metadata (key, value)
          VALUES ('embedding_dimensions', ?)
        `,
        args: [String(dims)],
      },
      {
        sql: `
          INSERT OR REPLACE INTO shard_metadata (key, value)
          VALUES ('embedding_model', ?)
        `,
        args: [embeddingModel],
      },
      {
        sql: `
          INSERT OR REPLACE INTO shard_metadata (key, value)
          VALUES (?, ?)
        `,
        args: [EMBEDDING_CONFIG_FINGERPRINT_KEY, fingerprint],
      },
    ]);
  }

  /** Apply pending memory-shard schema migrations without rewriting shard_metadata. */
  async ensureShardSchema(db: TursoDb, dimensions = CONFIG.embeddingDimensions): Promise<void> {
    const dims = getValidatedEmbeddingDimensions(dimensions);
    await applySchemaMigrations(db, memoryShardMigrations(dims), {
      label: "memory-shard",
    });
  }

  private rowToShardInfo(row: Record<string, unknown>): ShardInfo {
    return {
      id: Number(row.id),
      scope: row.scope as "user" | "project",
      scopeHash: String(row.scope_hash),
      shardIndex: Number(row.shard_index),
      dbPath: this.resolveStoredPath(String(row.db_path), String(row.scope)),
      vectorCount: Number(row.vector_count),
      isActive: Number(row.is_active) === 1,
      createdAt: Number(row.created_at),
    };
  }

  private formatEmbeddingMismatchDetail(storedModel: string, storedDimensions: number): string {
    return (
      `embedding config mismatch (stored: ${storedModel} @ ${storedDimensions} dims, ` +
      `current: ${CONFIG.embeddingModel} @ ${CONFIG.embeddingDimensions} dims)`
    );
  }

  private async checkEmbeddingConfigCompatibility(
    db: TursoDb,
    shard: ShardInfo
  ): Promise<{ ok: true } | { ok: false; reason: "missing_dims" | "mismatch"; detail?: string }> {
    const rows = await db.all(
      `SELECT key, value FROM shard_metadata
       WHERE key IN ('embedding_dimensions', 'embedding_model', ?)`,
      [EMBEDDING_CONFIG_FINGERPRINT_KEY]
    );
    const metadata = Object.fromEntries(rows.map((row) => [String(row.key), row.value]));
    const dimsRaw = metadata.embedding_dimensions;
    if (dimsRaw == null || dimsRaw === "") {
      log("Shard missing embedding_dimensions metadata", {
        dbPath: shard.dbPath,
        shardId: shard.id,
      });
      return { ok: false, reason: "missing_dims" };
    }

    const storedDimensions = Number(dimsRaw);
    const configDimensions = getValidatedEmbeddingDimensions();
    const storedModel = String(metadata.embedding_model || CONFIG.embeddingModel);
    if (storedDimensions !== configDimensions) {
      log("Shard embedding dimensions mismatch", {
        dbPath: shard.dbPath,
        shardId: shard.id,
        storedDimensions,
        configDimensions: CONFIG.embeddingDimensions,
      });
      return {
        ok: false,
        reason: "mismatch",
        detail: this.formatEmbeddingMismatchDetail(storedModel, storedDimensions),
      };
    }

    const storedFingerprint = resolveStoredEmbeddingFingerprint(
      metadata[EMBEDDING_CONFIG_FINGERPRINT_KEY] != null
        ? String(metadata[EMBEDDING_CONFIG_FINGERPRINT_KEY])
        : undefined,
      storedModel,
      storedDimensions
    );
    const currentFingerprint = computeEmbeddingConfigFingerprint();
    if (!embeddingFingerprintsMatch(storedFingerprint, currentFingerprint)) {
      log("Shard embedding config fingerprint mismatch", {
        dbPath: shard.dbPath,
        shardId: shard.id,
        storedModel,
        storedDimensions,
      });
      return {
        ok: false,
        reason: "mismatch",
        detail: this.formatEmbeddingMismatchDetail(storedModel, storedDimensions),
      };
    }

    // Mirror-alias hits (baai vs Xenova) leave stale model/fingerprint metadata.
    // Rewrite to the current config once so later checks and tooling see the live ids.
    const storedFingerprintRaw =
      metadata[EMBEDDING_CONFIG_FINGERPRINT_KEY] != null
        ? String(metadata[EMBEDDING_CONFIG_FINGERPRINT_KEY])
        : "";
    if (storedModel !== CONFIG.embeddingModel || storedFingerprintRaw !== currentFingerprint) {
      await db.batch([
        {
          sql: `
            INSERT OR REPLACE INTO shard_metadata (key, value)
            VALUES ('embedding_model', ?)
          `,
          args: [CONFIG.embeddingModel],
        },
        {
          sql: `
            INSERT OR REPLACE INTO shard_metadata (key, value)
            VALUES (?, ?)
          `,
          args: [EMBEDDING_CONFIG_FINGERPRINT_KEY, currentFingerprint],
        },
      ]);
      log("Shard embedding metadata healed to current config", {
        dbPath: shard.dbPath,
        shardId: shard.id,
        previousModel: storedModel,
        currentModel: CONFIG.embeddingModel,
      });
    }

    return { ok: true };
  }

  private async syncShardVectorCount(shard: ShardInfo): Promise<ShardInfo> {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const row = await db.get(`SELECT COUNT(*) as count FROM memories`);
    const count = Number(row?.count ?? 0);

    if (count === shard.vectorCount) {
      return shard;
    }

    const metadataDb = await this.ensureInitialized();
    await metadataDb.run(`UPDATE shards SET vector_count = ? WHERE id = ?`, [count, shard.id]);
    return { ...shard, vectorCount: count };
  }

  private async validateWriteShard(
    shard: ShardInfo
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const leftUntouched =
      `The original database was left untouched at ${shard.dbPath}; ` +
      `run the migration or restore it before writing.`;
    const shardLabel = `${shard.scope}/${shard.scopeHash}#${shard.shardIndex}`;

    if (!existsSync(shard.dbPath)) {
      log("Shard DB file missing", { dbPath: shard.dbPath, shardId: shard.id });
      return {
        ok: false,
        message: `Shard ${shardLabel} is incompatible or corrupt. ${leftUntouched}`,
      };
    }

    try {
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const result = await db.get(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='memories'`
      );
      if (!result) {
        log("Shard DB missing 'memories' table", {
          dbPath: shard.dbPath,
          shardId: shard.id,
        });
        return {
          ok: false,
          message: `Shard ${shardLabel} is incompatible or corrupt. ${leftUntouched}`,
        };
      }

      const compatibility = await this.checkEmbeddingConfigCompatibility(db, shard);
      if (!compatibility.ok) {
        if (compatibility.reason === "mismatch" && compatibility.detail) {
          return {
            ok: false,
            message:
              `Shard ${shardLabel}: ${compatibility.detail}. ${leftUntouched} ` +
              `Use POST /api/v2/migration/run {"strategy":"re-embed"} or the Web UI migration banner.`,
          };
        }
        return {
          ok: false,
          message: `Shard ${shardLabel} is incompatible or corrupt. ${leftUntouched}`,
        };
      }

      return { ok: true };
    } catch (error) {
      log("Error validating shard DB", {
        dbPath: shard.dbPath,
        error: String(error),
      });
      return {
        ok: false,
        message: `Shard ${shardLabel} is incompatible or corrupt. ${leftUntouched}`,
      };
    }
  }

  async getWriteShard(scope: "user" | "project", scopeHash: string): Promise<ShardInfo> {
    assertNoTursoMigrationInProgress();
    for (let attempt = 0; attempt < 3; attempt++) {
      let shard = await this.getActiveShard(scope, scopeHash);

      if (!shard) {
        return this.createShard(scope, scopeHash, 0);
      }

      const validity = await this.validateWriteShard(shard);
      if (!validity.ok) {
        throw new Error(validity.message);
      }

      shard = await this.syncShardVectorCount(shard);

      if (shard.vectorCount >= CONFIG.maxVectorsPerShard) {
        await this.markShardReadOnly(shard.id);
        return this.createShard(scope, scopeHash, shard.shardIndex + 1);
      }

      return shard;
    }

    throw new Error(`Failed to resolve write shard for ${scope}/${scopeHash}`);
  }

  private async markShardReadOnly(shardId: number): Promise<void> {
    const metadataDb = await this.ensureInitialized();
    await metadataDb.run(`UPDATE shards SET is_active = 0 WHERE id = ?`, [shardId]);
  }

  async incrementVectorCount(shardId: number): Promise<void> {
    const metadataDb = await this.ensureInitialized();
    await metadataDb.run(`UPDATE shards SET vector_count = vector_count + 1 WHERE id = ?`, [
      shardId,
    ]);
  }

  async decrementVectorCount(shardId: number): Promise<void> {
    const metadataDb = await this.ensureInitialized();
    await metadataDb.run(
      `UPDATE shards SET vector_count = vector_count - 1 WHERE id = ? AND vector_count > 0`,
      [shardId]
    );
  }

  async setVectorCount(shardId: number, count: number): Promise<void> {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`Invalid vector count: ${count}`);
    }
    const metadataDb = await this.ensureInitialized();
    await metadataDb.run(`UPDATE shards SET vector_count = ? WHERE id = ?`, [count, shardId]);
  }

  async getShardById(shardId: number): Promise<ShardInfo | null> {
    const metadataDb = await this.ensureInitialized();
    const row = await metadataDb.get(`SELECT * FROM shards WHERE id = ?`, [shardId]);
    return row ? this.rowToShardInfo(row) : null;
  }

  /** Custom labels keyed by container tag, for the tag picker. */
  async getTagLabels(): Promise<Map<string, string>> {
    const metadataDb = await this.ensureInitialized();
    const rows = await metadataDb.all<{ container_tag: string; display_name: string }>(
      `SELECT container_tag, display_name FROM tag_labels`
    );
    return new Map(rows.map((r) => [String(r.container_tag), String(r.display_name)]));
  }

  async setTagLabel(containerTag: string, displayName: string): Promise<void> {
    const metadataDb = await this.ensureInitialized();
    await metadataDb.run(
      `
      INSERT INTO tag_labels (container_tag, display_name, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(container_tag) DO UPDATE SET
        display_name = excluded.display_name,
        updated_at = excluded.updated_at
    `,
      [containerTag, displayName, Date.now()]
    );
  }

  async deleteTagLabel(containerTag: string): Promise<void> {
    const metadataDb = await this.ensureInitialized();
    await metadataDb.run(`DELETE FROM tag_labels WHERE container_tag = ?`, [containerTag]);
  }

  async getShardByPath(dbPath: string): Promise<ShardInfo | null> {
    const metadataDb = await this.ensureInitialized();
    const fileName = basename(dbPath);
    // Stored db_path is always `<scope>s/<basename>` (see createShard/registerExistingShard),
    // so anchor on the "/" separator. Escape LIKE metacharacters in the filename — otherwise
    // the "_" in shard names like `user_<hash>_0.db` would match any character.
    const escaped = fileName.replace(/[\\%_]/g, "\\$&");
    const row = await metadataDb.get(
      `SELECT * FROM shards WHERE db_path LIKE '%/' || ? ESCAPE '\\'`,
      [escaped]
    );
    if (!row) return null;
    return this.rowToShardInfo(row);
  }

  async deleteShard(shardId: number): Promise<void> {
    const metadataDb = await this.ensureInitialized();
    const row = await metadataDb.get(`SELECT * FROM shards WHERE id = ?`, [shardId]);

    if (!row) return;

    const fullPath = this.resolveStoredPath(String(row.db_path), String(row.scope));
    await tursoConnectionManager.closeConnection(fullPath);

    try {
      if (existsSync(fullPath)) {
        await withSqliteFileLockRetry(() => unlinkSync(fullPath));
      }
    } catch (error) {
      log("Error deleting shard file", {
        dbPath: fullPath,
        error: String(error),
      });
    }

    await metadataDb.run(`DELETE FROM shards WHERE id = ?`, [shardId]);
  }

  async archiveShard(
    shardId: number,
    reason: string,
    archivePathOverride?: string
  ): Promise<string | null> {
    const metadataDb = await this.ensureInitialized();
    const row = await metadataDb.get(`SELECT * FROM shards WHERE id = ?`, [shardId]);
    if (!row) return null;

    const fullPath = this.resolveStoredPath(String(row.db_path), String(row.scope));
    await tursoConnectionManager.closeConnection(fullPath);
    const archivePath =
      archivePathOverride ?? `${fullPath}.${reason}-${process.pid}-${Date.now()}.bak`;
    const scopeDir = resolve(CONFIG.storagePath, `${String(row.scope)}s`);
    const archiveRelativePath = relative(scopeDir, resolve(archivePath));
    if (archiveRelativePath.startsWith("..") || archiveRelativePath.includes("..")) {
      throw new Error(`Archive path escapes storage directory: ${archivePath}`);
    }

    if (existsSync(fullPath)) {
      await withSqliteFileLockRetry(() => renameSqliteDatabase(fullPath, archivePath));
    }
    try {
      await metadataDb.run(`DELETE FROM shards WHERE id = ?`, [shardId]);
    } catch (error) {
      if (existsSync(archivePath) && !existsSync(fullPath)) {
        await withSqliteFileLockRetry(() => renameSqliteDatabase(archivePath, fullPath));
      }
      throw error;
    }
    return existsSync(archivePath) ? archivePath : null;
  }

  /**
   * Reassign a registered shard to a new scope hash and on-disk filename.
   * Caller must close the DB connection and rename the file before calling this.
   */
  async reassignShardScope(
    shardId: number,
    newScopeHash: string,
    newDbPath: string,
    vectorCount: number,
    isActive: boolean
  ): Promise<ShardInfo> {
    assertSafeScopeHash(newScopeHash);
    const metadataDb = await this.ensureInitialized();
    const row = await metadataDb.get(`SELECT * FROM shards WHERE id = ?`, [shardId]);
    if (!row) {
      throw new Error(`Shard ${shardId} not found in metadata registry`);
    }

    const scope = String(row.scope) as "user" | "project";
    const storedPath = join(`${scope}s`, basename(newDbPath)).replace(/\\/g, "/");

    await metadataDb.run(
      `
      UPDATE shards
      SET scope_hash = ?, db_path = ?, vector_count = ?, is_active = ?
      WHERE id = ?
    `,
      [newScopeHash, storedPath, vectorCount, isActive ? 1 : 0, shardId]
    );

    const updated = await metadataDb.get(`SELECT * FROM shards WHERE id = ?`, [shardId]);
    if (!updated) {
      throw new Error(`Failed to reassign shard ${shardId}`);
    }
    return this.rowToShardInfo(updated);
  }
}

export const tursoShardManager = new TursoShardManager();
