import { afterEach, describe, expect } from "bun:test";
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, migrationTest, createProjects, seedShard } from "./shard-path-fixture.js";
afterEach(cleanupProjects);

describe("shard path migration", () => {
  migrationTest(
    "aborts ownership loss during staging with originals and registry unchanged",
    async () => {
      const { getProjectTagInfo, oldProjectDir, newProjectDir } = await createProjects();
      const { tag, hash } = await seedShard(oldProjectDir, [
        { id: "one", content: "first" },
        { id: "two", content: "second", shardIndex: 1 },
      ]);
      const { CONFIG } = await import("../../src/config.js");
      const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
      const { tursoConnectionManager } =
        await import("../../src/storage/turso/connection-manager.js");
      const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
      const originals = await tursoShardManager.getAllShards("project", hash);
      const update = tursoVectorSearch.updateProjectAssociation;
      const lockPath = join(CONFIG.storagePath, ".turso-operation.lock");
      let staged = 0;
      tursoVectorSearch.updateProjectAssociation = async function (...args) {
        const result = await update.apply(this, args);
        staged++;
        writeFileSync(lockPath, JSON.stringify({ pid: 2147483647 }));
        return result;
      };
      try {
        const { shardPathMigrationService } =
          await import("../../src/memory/shard-path-migration-service.js");
        const result = await shardPathMigrationService.migrate({
          currentDirectory: newProjectDir,
          fromHash: hash,
          allowLinkedSource: true,
        });
        expect(result.success).toBe(false);
        expect(result.error).toContain("ownership lost");
      } finally {
        tursoVectorSearch.updateProjectAssociation = update;
      }
      expect(staged).toBe(1);
      expect(await tursoShardManager.getAllShards("project", hash)).toEqual(originals);
      const newHash = getProjectTagInfo(newProjectDir).tag.split("_").pop()!;
      expect(await tursoShardManager.getAllShards("project", newHash)).toHaveLength(0);
      for (const shard of originals) {
        const rows = await tursoVectorSearch.getAllMemories(
          await tursoConnectionManager.getConnection(shard.dbPath)
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]?.container_tag).toBe(tag.tag);
        expect(rows[0]?.project_path).toBe(oldProjectDir);
      }
      expect(existsSync(join(CONFIG.storagePath, ".path-migrate-swap.json"))).toBe(false);
      expect(JSON.parse(readFileSync(lockPath, "utf-8")).pid).toBe(2147483647);
    }
  );

  for (const journalRemains of [false, true]) {
    migrationTest(
      `preserves swaps and successor memories on ownership loss (journal remains: ${journalRemains})`,
      async () => {
        const { getProjectTagInfo, oldProjectDir, newProjectDir } = await createProjects();
        const { hash } = await seedShard(oldProjectDir, [{ id: "original", content: "keep me" }]);
        const { CONFIG } = await import("../../src/config.js");
        const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
        const { tursoConnectionManager } =
          await import("../../src/storage/turso/connection-manager.js");
        const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
        const originalShard = (await tursoShardManager.getAllShards("project", hash))[0]!;
        const reassign = tursoShardManager.reassignShardScope;
        const target = getProjectTagInfo(newProjectDir);
        const targetHash = target.tag.split("_").pop()!;
        let successorPath = "";
        tursoShardManager.reassignShardScope = async function (...args) {
          const reassigned = await reassign.apply(this, args);
          successorPath = args[2];
          writeFileSync(
            join(CONFIG.storagePath, ".turso-operation.lock"),
            JSON.stringify({
              id: "successor",
              pid: process.pid,
              timestamp: new Date().toISOString(),
            })
          );
          const db = await tursoConnectionManager.getConnection(successorPath);
          await tursoVectorSearch.insertVector(db, {
            id: "successor-memory",
            content: "written after takeover",
            vector: new Float32Array([1, 0]),
            containerTag: target.tag,
            type: "project",
            createdAt: 123,
            updatedAt: 123,
          });
          if (journalRemains) {
            const { heartbeatTursoLock } =
              await import("../../src/storage/turso/operation-lock.js");
            heartbeatTursoLock(join(CONFIG.storagePath, ".turso-operation.lock"), "former-owner");
          }
          return reassigned;
        };
        try {
          const { shardPathMigrationService } =
            await import("../../src/memory/shard-path-migration-service.js");
          const result = await shardPathMigrationService.migrate({
            currentDirectory: newProjectDir,
            fromHash: hash,
            allowLinkedSource: true,
          });
          expect(result.success).toBe(false);
          expect(result.error).toMatch(/interrupted.*may have completed.*recoverable/);
          expect(existsSync(join(CONFIG.storagePath, ".path-migrate-swap.json"))).toBe(
            journalRemains
          );
          expect(existsSync(originalShard.dbPath)).toBe(false);
          expect(await tursoShardManager.getAllShards("project", hash)).toHaveLength(0);
          expect((await tursoShardManager.getAllShards("project", targetHash))[0]?.dbPath).toBe(
            successorPath
          );
          const db = await tursoConnectionManager.getConnection(successorPath);
          expect(await tursoVectorSearch.getMemoryById(db, "original")).toBeTruthy();
          expect(await tursoVectorSearch.getMemoryById(db, "successor-memory")).toBeTruthy();
        } finally {
          tursoShardManager.reassignShardScope = reassign;
        }
      }
    );
  }

  migrationTest(
    "restores exact source files and registry metadata after a partial swap failure",
    async () => {
      const { oldProjectDir, newProjectDir } = await createProjects();
      const { tag: oldTag, hash: oldHash } = await seedShard(oldProjectDir, [
        { id: "mem_one", content: "decision one" },
        { id: "mem_two", content: "decision two", shardIndex: 1 },
      ]);
      rmSync(oldProjectDir, { recursive: true, force: true });

      const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
      const manager = tursoShardManager as any;
      const originalReassign = manager.reassignShardScope.bind(manager);
      let forwardCalls = 0;
      manager.reassignShardScope = async (...args: unknown[]) => {
        if (args[1] !== oldHash) {
          forwardCalls += 1;
          if (forwardCalls === 2) {
            throw new Error("synthetic registry failure");
          }
        }
        return originalReassign(...args);
      };

      try {
        const { shardPathMigrationService } =
          await import("../../src/memory/shard-path-migration-service.js");
        const result = await shardPathMigrationService.migrate({
          currentDirectory: newProjectDir,
          fromHash: oldHash,
        });
        expect(result.success).toBe(false);
        expect(result.error).toContain("synthetic registry failure");
      } finally {
        manager.reassignShardScope = originalReassign;
      }

      const oldShards = await tursoShardManager.getAllShards("project", oldHash);
      expect(oldShards).toHaveLength(2);
      const { getProjectTagInfo } = await import("../../src/memory/tags.js");
      const newHash = getProjectTagInfo(newProjectDir).tag.split("_").pop()!;
      expect(await tursoShardManager.getAllShards("project", newHash)).toHaveLength(0);

      const { tursoConnectionManager } =
        await import("../../src/storage/turso/connection-manager.js");
      const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
      for (const shard of oldShards) {
        expect(existsSync(shard.dbPath)).toBe(true);
        const rows = await tursoVectorSearch.getAllMemories(
          await tursoConnectionManager.getConnection(shard.dbPath)
        );
        for (const row of rows) {
          expect(String(row.container_tag)).toBe(oldTag.tag);
          expect(String(row.project_path)).toBe(oldProjectDir);
          expect(Number(row.updated_at)).toBe(100);
        }
      }
      const { CONFIG } = await import("../../src/config.js");
      expect(existsSync(join(CONFIG.storagePath, ".path-migrate-swap.json"))).toBe(false);
    }
  );

  migrationTest("recovers an interrupted swap during the storage ready gate", async () => {
    const { getProjectTagInfo, oldProjectDir, newProjectDir } = await createProjects();
    const { hash: oldHash } = await seedShard(oldProjectDir, [
      { id: "mem_crash", content: "recover me" },
    ]);
    const { CONFIG } = await import("../../src/config.js");
    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const oldShard = (await tursoShardManager.getAllShards("project", oldHash))[0]!;
    const target = getProjectTagInfo(newProjectDir);
    const newHash = target.tag.split("_").pop()!;
    const newPath = tursoShardManager.getShardPath("project", newHash, 0);
    const stagedPath = `${newPath}.path-migrate-crash.tmp`;
    const backupPath = `${oldShard.dbPath}.pre-path-migrate-crash.bak`;

    await tursoConnectionManager.closeConnection(oldShard.dbPath);
    copyFileSync(oldShard.dbPath, stagedPath);
    renameSync(oldShard.dbPath, backupPath);
    renameSync(stagedPath, newPath);
    writeFileSync(
      join(CONFIG.storagePath, ".path-migrate-swap.json"),
      JSON.stringify({
        operation: "path-migrate",
        oldHash,
        newHash,
        moves: [
          {
            shardId: oldShard.id,
            shardIndex: 0,
            oldPath: oldShard.dbPath,
            newPath,
            stagedPath,
            backupPath,
            isActive: true,
            vectorCount: 1,
            oldContainerTag: `opencode_project_${oldHash}`,
          },
        ],
        archivedTargets: [],
      }),
      "utf-8"
    );

    const { resetTursoReady, ensureTursoReady } = await import("../../src/storage/turso/ready.js");
    resetTursoReady();
    await ensureTursoReady();

    expect(existsSync(oldShard.dbPath)).toBe(true);
    expect(existsSync(newPath)).toBe(false);
    expect(existsSync(join(CONFIG.storagePath, ".path-migrate-swap.json"))).toBe(false);
    expect(await tursoShardManager.getAllShards("project", oldHash)).toHaveLength(1);
    expect(await tursoShardManager.getAllShards("project", newHash)).toHaveLength(0);
  });

  migrationTest(
    "updates stored Windows prompt paths using separator-independent matching",
    async () => {
      await createProjects();
      const { userPromptManager } =
        await import("../../src/profile/user-prompt/user-prompt-manager.js");
      const promptId = await userPromptManager.savePrompt(
        "windows-session",
        "windows-message",
        "C:\\workspace\\old-project",
        "Windows path prompt"
      );

      const updated = await userPromptManager.updateProjectPath(
        "C:/workspace/old-project",
        "C:\\workspace\\new-project"
      );

      expect(updated).toBe(1);
      expect((await userPromptManager.getPromptById(promptId))?.projectPath).toBe(
        "C:\\workspace\\new-project"
      );
    }
  );
});
