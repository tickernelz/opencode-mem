import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const SHORT_READ =
  "I/O error: short read on WAL frame at offset 4096: expected 4096 bytes, got 0";
export const INVALID_PAGE = "Corrupt database: Invalid page type: 0";

export function stubDatabase(integrityRows: Array<Record<string, unknown>>) {
  return {
    async exec() {},
    async run() {
      return { changes: 0, lastInsertRowid: 0 };
    },
    async get(sql: string) {
      if (sql === "PRAGMA integrity_check") return integrityRows[0];
      if (sql === "PRAGMA foreign_keys") return { foreign_keys: 1 };
      return undefined;
    },
    async all(sql: string) {
      if (sql === "PRAGMA integrity_check") return integrityRows;
      if (sql === "PRAGMA foreign_keys") return [{ foreign_keys: 1 }];
      return [];
    },
    async batch() {
      return [];
    },
    transactionAsync() {
      return {
        immediate: async () => undefined,
        deferred: async () => undefined,
      };
    },
    async close() {},
  } as any;
}

export function recoveryEntries(baseDir: string): string[] {
  const root = join(baseDir, "recovery");
  return existsSync(root) ? readdirSync(root).sort() : [];
}

export function quarantineDirs(baseDir: string): string[] {
  return recoveryEntries(baseDir).filter((entry) => !entry.endsWith(".lock"));
}
