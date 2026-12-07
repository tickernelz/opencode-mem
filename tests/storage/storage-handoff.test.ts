import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanupTursoTestDirectory } from "./turso-test-utils.js";
import { isTursoMultiProcessLockError } from "../../src/storage/turso/connection-manager.js";

describe("waitForExclusiveStorageAccess", () => {
  let baseDir: string;
  let restoreConfig: (() => void) | undefined;

  afterEach(async () => {
    restoreConfig?.();
    restoreConfig = undefined;
    await cleanupTursoTestDirectory(baseDir);
  });

  async function withStorage() {
    baseDir = mkdtempSync(join(tmpdir(), "storage-handoff-"));
    const { CONFIG } = await import("../../src/config.js");
    const previous = {
      storagePath: CONFIG.storagePath,
      databaseEncryptionEnabled: CONFIG.databaseEncryptionEnabled,
      databaseEncryptionKey: CONFIG.databaseEncryptionKey,
    };
    restoreConfig = () => {
      CONFIG.storagePath = previous.storagePath;
      CONFIG.databaseEncryptionEnabled = previous.databaseEncryptionEnabled;
      CONFIG.databaseEncryptionKey = previous.databaseEncryptionKey;
    };
    CONFIG.storagePath = baseDir;
    CONFIG.databaseEncryptionEnabled = false;
    CONFIG.databaseEncryptionKey = undefined;
  }

  it("returns quickly when storage has no databases", async () => {
    await withStorage();
    const { waitForExclusiveStorageAccess } =
      await import("../../src/storage/turso/storage-handoff.js");
    const started = Date.now();
    await waitForExclusiveStorageAccess({ timeoutMs: 2000, yieldTurns: 0 });
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("no-ops when storagePath is missing (mocked CONFIG)", async () => {
    await withStorage();
    const { CONFIG } = await import("../../src/config.js");
    CONFIG.storagePath = undefined as unknown as string;
    const { waitForExclusiveStorageAccess } =
      await import("../../src/storage/turso/storage-handoff.js");
    await waitForExclusiveStorageAccess({ timeoutMs: 2000, yieldTurns: 0 });
  });

  it("yields event-loop turns before probing", async () => {
    await withStorage();
    const { waitForExclusiveStorageAccess } =
      await import("../../src/storage/turso/storage-handoff.js");

    let turned = 0;
    setImmediate(() => {
      turned += 1;
    });
    setImmediate(() => {
      turned += 1;
    });

    await waitForExclusiveStorageAccess({ timeoutMs: 1000, yieldTurns: 2 });
    expect(turned).toBe(2);
  });

  it("classifies exclusive open conflicts as lock errors", () => {
    expect(isTursoMultiProcessLockError(new Error("File is locked by another process"))).toBe(true);
  });
});
