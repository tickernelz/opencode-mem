import type { DatabaseOpts, EncryptionOpts } from "@tursodatabase/database-common";
import { CONFIG } from "../../config.js";
import { resolveOrCreateDatabaseEncryptionKey } from "./encryption-key.js";

/** Always-on experimental flags for every Turso open. */
export const TURSO_BASE_EXPERIMENTAL_FEATURES = ["encryption", "vacuum"] as const;

/**
 * Multiprocess WAL is Unix-only. On Windows/WASM/32-bit the flag is accepted but
 * ignored (single-process mode) — see Turso multi-process docs.
 */
export function supportsTursoMultiprocessWal(
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform !== "win32";
}

/**
 * Experimental flags required on every Turso open for the current platform.
 * `multiprocessWal: false` opts into single-owner mode (Unix), so a foreign
 * process gets a loud "database is locked" instead of silent divergence.
 */
export function tursoExperimentalFeatures(
  platform: NodeJS.Platform = process.platform,
  multiprocessWal: boolean = CONFIG.tursoMultiprocessWal
): Array<(typeof TURSO_BASE_EXPERIMENTAL_FEATURES)[number] | "multiprocess_wal"> {
  if (multiprocessWal && supportsTursoMultiprocessWal(platform)) {
    return [...TURSO_BASE_EXPERIMENTAL_FEATURES, "multiprocess_wal"];
  }
  return [...TURSO_BASE_EXPERIMENTAL_FEATURES];
}

/**
 * Shared connect options for `@tursodatabase/database`.
 * Always enables encryption; adds multiprocess_wal on Unix so concurrent
 * OpenCode sessions can share the store. Windows stays single-process.
 */
export function buildConnectOptions(encryption?: EncryptionOpts | null): DatabaseOpts {
  const opts: DatabaseOpts = {
    experimental: tursoExperimentalFeatures(),
  };
  if (encryption) {
    opts.encryption = encryption;
  }
  return opts;
}

export function resolveDatabaseEncryption(): EncryptionOpts | null {
  const hexkey = resolveOrCreateDatabaseEncryptionKey();
  if (!hexkey) return null;
  return {
    cipher: CONFIG.databaseEncryptionCipher,
    hexkey,
  };
}

const LOCK_ERROR_RE =
  /File is locked by another process|already open (with|without) experimental multiprocess WAL|Locking error/i;

export function isTursoMultiProcessLockError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return LOCK_ERROR_RE.test(message);
}

export class LegacyDiskAnnError extends Error {}

export function wrapTursoOpenError(dbPath: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/\blibsql_vector_idx\s*\(/i.test(message)) {
    return new LegacyDiskAnnError(
      `Cannot open legacy libSQL/DiskANN database ${dbPath}. Back up storagePath, ` +
        `run opencode-mem@3.1.1 once with the same storagePath to migrate, then upgrade.`,
      { cause: error }
    );
  }
  if (isTursoMultiProcessLockError(error)) {
    const platformHint =
      process.platform === "win32"
        ? "On Windows the Turso engine still allows only one process as database owner — close other OpenCode sessions."
        : "Another OpenCode session (or an older opencode-mem without multiprocess_wal) still holds the database — close it and retry.";
    return new Error(`Failed to open database ${dbPath}: ${message}. ${platformHint}`, {
      cause: error,
    });
  }
  return error instanceof Error ? error : new Error(message, { cause: error });
}
