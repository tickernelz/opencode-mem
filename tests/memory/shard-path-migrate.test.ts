import assert from "node:assert/strict";
import { afterEach, describe, expect } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join, basename } from "node:path";
import { cleanupProjects, migrationTest, createProjects, seedShard } from "./shard-path-fixture.js";
afterEach(cleanupProjects);

describe("shard path migration", () => {
  migrationTest("migrates orphaned shards and remaps container tags", async () => {
    const { getProjectTagInfo, oldProjectDir, newProjectDir } = await createProjects();
    const { hash: oldHash } = await seedShard(oldProjectDir, [
      { id: "mem_one", content: "decision one" },
      { id: "mem_two", content: "decision two", shardIndex: 1 },
    ]);
    const { userPromptManager } =
      await import("../../src/profile/user-prompt/user-prompt-manager.js");
    const promptId = await userPromptManager.savePrompt(
      "session-1",
      "message-1",
      oldProjectDir,
      "How does this project work?"
    );

    // Simulate a directory move: remove the old project directory so only the stored path remains.
    const { rmSync } = await import("node:fs");
    rmSync(oldProjectDir, { recursive: true, force: true });

    const target = getProjectTagInfo(newProjectDir);
    const newHash = target.tag.split("_").pop()!;
    expect(newHash).not.toBe(oldHash);

    const { shardPathMigrationService } =
      await import("../../src/memory/shard-path-migration-service.js");
    const result = await shardPathMigrationService.migrate({
      currentDirectory: newProjectDir,
      fromPath: oldProjectDir,
      allowLinkedSource: true,
    });

    expect(result.success).toBe(true);
    expect(result.migratedShards).toBe(2);
    expect(result.migratedMemories).toBe(2);

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const oldShards = await tursoShardManager.getAllShards("project", oldHash);
    const newShards = await tursoShardManager.getAllShards("project", newHash);
    expect(oldShards).toHaveLength(0);
    expect(newShards.length).toBeGreaterThanOrEqual(2);

    const allRows = [];
    for (const shard of newShards) {
      expect(existsSync(shard.dbPath)).toBe(true);
      expect(basename(shard.dbPath)).toContain(newHash);
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      allRows.push(...(await tursoVectorSearch.getAllMemories(db)));
    }
    expect(allRows).toHaveLength(2);
    assert.ok(target.projectPath);
    for (const row of allRows) {
      expect(String(row.container_tag)).toBe(target.tag);
      expect(String(row.project_path)).toBe(target.projectPath);
    }

    const listed = await tursoVectorSearch.listMemories(
      await tursoConnectionManager.getConnection(newShards[0]!.dbPath),
      target.tag,
      20
    );
    // list on first shard alone may be partial; check via inventory instead
    const { shardInventoryService } = await import("../../src/memory/shard-inventory-service.js");
    const inventory = await shardInventoryService.listShards(newProjectDir);
    const current = inventory.shards.find((shard) => shard.scopeHash === newHash);
    expect(current?.memoryCount).toBe(2);
    expect(current?.status).toBe("current");
    expect(listed).toBeDefined();
    expect((await userPromptManager.getPromptById(promptId))?.projectPath).toBe(target.projectPath);
  });

  migrationTest("aborts unchanged when the target project already has memories", async () => {
    const { getProjectTagInfo, oldProjectDir, newProjectDir } = await createProjects();
    const { hash: oldHash } = await seedShard(oldProjectDir, [
      { id: "mem_old", content: "old memory" },
    ]);
    await seedShard(newProjectDir, [{ id: "mem_new", content: "new memory" }]);

    const { shardPathMigrationService } =
      await import("../../src/memory/shard-path-migration-service.js");
    const result = await shardPathMigrationService.migrate({
      currentDirectory: newProjectDir,
      fromPath: oldProjectDir,
      allowLinkedSource: true,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("already has");

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");

    const oldShards = await tursoShardManager.getAllShards("project", oldHash);
    expect(oldShards).toHaveLength(1);
    const oldDb = await tursoConnectionManager.getConnection(oldShards[0]!.dbPath);
    const oldRows = await tursoVectorSearch.getAllMemories(oldDb);
    expect(oldRows).toHaveLength(1);
    expect(String(oldRows[0]?.id)).toBe("mem_old");

    const newHash = getProjectTagInfo(newProjectDir).tag.split("_").pop()!;
    const newShards = await tursoShardManager.getAllShards("project", newHash);
    const newDb = await tursoConnectionManager.getConnection(newShards[0]!.dbPath);
    const newRows = await tursoVectorSearch.getAllMemories(newDb);
    expect(newRows).toHaveLength(1);
    expect(String(newRows[0]?.id)).toBe("mem_new");
  });

  migrationTest("archives an empty target shard and completes migration", async () => {
    const { oldProjectDir, newProjectDir } = await createProjects();
    const { getProjectTagInfo } = await import("../../src/memory/tags.js");
    await seedShard(oldProjectDir, [{ id: "mem_old", content: "old memory" }]);

    const target = getProjectTagInfo(newProjectDir);
    const newHash = target.tag.split("_").pop()!;
    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    await tursoShardManager.createShard("project", newHash, 0);

    const { shardPathMigrationService } =
      await import("../../src/memory/shard-path-migration-service.js");
    const result = await shardPathMigrationService.migrate({
      currentDirectory: newProjectDir,
      fromPath: oldProjectDir,
      allowLinkedSource: true,
    });

    expect(result.success).toBe(true);
    expect(result.migratedMemories).toBe(1);
    const newShards = await tursoShardManager.getAllShards("project", newHash);
    expect(newShards).toHaveLength(1);
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const { tursoVectorSearch } = await import("../../src/storage/turso/vector-search.js");
    const rows = await tursoVectorSearch.getAllMemories(
      await tursoConnectionManager.getConnection(newShards[0]!.dbPath)
    );
    expect(rows).toHaveLength(1);
    expect(String(rows[0]?.container_tag)).toBe(target.tag);
  });

  migrationTest("supports dry-run without mutating shards", async () => {
    const { oldProjectDir, newProjectDir } = await createProjects();
    const { hash: oldHash } = await seedShard(oldProjectDir, [
      { id: "mem_old", content: "old memory" },
    ]);

    const { shardPathMigrationService } =
      await import("../../src/memory/shard-path-migration-service.js");
    const result = await shardPathMigrationService.migrate({
      currentDirectory: newProjectDir,
      fromPath: oldProjectDir,
      dryRun: true,
      allowLinkedSource: true,
    });

    expect(result.success).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.migratedMemories).toBe(1);

    const { tursoShardManager } = await import("../../src/storage/turso/shard-manager.js");
    const oldShards = await tursoShardManager.getAllShards("project", oldHash);
    expect(oldShards).toHaveLength(1);
    expect(existsSync(oldShards[0]!.dbPath)).toBe(true);
  });

  migrationTest("refuses to migrate a still-linked source unless explicitly allowed", async () => {
    const { oldProjectDir, newProjectDir } = await createProjects();
    const { hash: oldHash } = await seedShard(oldProjectDir, [
      { id: "mem_linked", content: "linked memory" },
    ]);

    const { shardPathMigrationService } =
      await import("../../src/memory/shard-path-migration-service.js");
    const refused = await shardPathMigrationService.migrate({
      currentDirectory: newProjectDir,
      fromHash: oldHash,
    });

    expect(refused.success).toBe(false);
    expect(refused.error).toContain("source project path still exists");

    const allowed = await shardPathMigrationService.migrate({
      currentDirectory: newProjectDir,
      fromHash: oldHash,
      allowLinkedSource: true,
      dryRun: true,
    });
    expect(allowed.success).toBe(true);
  });

  migrationTest("migrates a valid disk-only shard discovered after startup", async () => {
    const { oldProjectDir, newProjectDir } = await createProjects();
    const { hash: oldHash } = await seedShard(oldProjectDir, [
      { id: "mem_disk_only", content: "disk-only memory" },
    ]);
    const { ensureTursoReady } = await import("../../src/storage/turso/ready.js");
    await ensureTursoReady();
    const { CONFIG } = await import("../../src/config.js");
    const { tursoConnectionManager } =
      await import("../../src/storage/turso/connection-manager.js");
    const metadataDb = await tursoConnectionManager.getConnection(
      join(CONFIG.storagePath, "metadata.db")
    );
    await metadataDb.run(`DELETE FROM shards WHERE scope = 'project' AND scope_hash = ?`, [
      oldHash,
    ]);
    rmSync(oldProjectDir, { recursive: true, force: true });

    const { shardInventoryService } = await import("../../src/memory/shard-inventory-service.js");
    const inventory = await shardInventoryService.listShards(newProjectDir);
    expect(
      inventory.shards
        .find((group) => group.scopeHash === oldHash)
        ?.shards.every((shard) => shard.shardId === null)
    ).toBe(true);

    const { shardPathMigrationService } =
      await import("../../src/memory/shard-path-migration-service.js");
    const result = await shardPathMigrationService.migrate({
      currentDirectory: newProjectDir,
      fromHash: oldHash,
    });
    expect(result.success).toBe(true);
    expect(result.migratedMemories).toBe(1);
  });
});
