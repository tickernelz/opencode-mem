import { existsSync } from "node:fs";
import { CONFIG } from "../../config.js";
import {
  computeEmbeddingConfigFingerprint,
  embeddingFingerprintsMatch,
  EMBEDDING_CONFIG_FINGERPRINT_KEY,
  resolveStoredEmbeddingFingerprint,
} from "../../embedding/embedding-config-fingerprint.js";
import { tursoConnectionManager } from "./connection-manager.js";
import { log } from "../../shared/logger.js";
import type { ShardInfo } from "./types.js";
import type { TursoDb } from "./turso-db.js";
import { applySchemaMigrations, memoryShardMigrations } from "./schema-migrations.js";

function getValidatedEmbeddingDimensions(dimensions = CONFIG.embeddingDimensions): number {
  const dims = dimensions;
  if (!Number.isInteger(dims) || dims <= 0 || dims > 65536) {
    throw new Error(`Invalid embeddingDimensions config: ${dims}`);
  }
  return dims;
}

export async function initShardDb(
  db: TursoDb,
  dimensions = CONFIG.embeddingDimensions,
  embeddingModel = CONFIG.embeddingModel
): Promise<void> {
  const dims = getValidatedEmbeddingDimensions(dimensions);

  await ensureShardSchema(db, dims);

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
export async function ensureShardSchema(
  db: TursoDb,
  dimensions = CONFIG.embeddingDimensions
): Promise<void> {
  const dims = getValidatedEmbeddingDimensions(dimensions);
  await applySchemaMigrations(db, memoryShardMigrations(dims), {
    label: "memory-shard",
  });
}

function formatEmbeddingMismatchDetail(storedModel: string, storedDimensions: number): string {
  return (
    `embedding config mismatch (stored: ${storedModel} @ ${storedDimensions} dims, ` +
    `current: ${CONFIG.embeddingModel} @ ${CONFIG.embeddingDimensions} dims)`
  );
}

async function checkEmbeddingConfigCompatibility(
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
      detail: formatEmbeddingMismatchDetail(storedModel, storedDimensions),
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
      detail: formatEmbeddingMismatchDetail(storedModel, storedDimensions),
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

export async function validateWriteShard(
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

    const compatibility = await checkEmbeddingConfigCompatibility(db, shard);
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
