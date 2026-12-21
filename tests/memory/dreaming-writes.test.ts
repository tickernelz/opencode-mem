import { describe, expect, it, spyOn } from "bun:test";
import { CONFIG } from "../../src/config.js";
import { embeddingService } from "../../src/embedding/embedding.js";
import { DreamingService } from "../../src/memory/dreaming-service.js";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";
import { tursoShardManager } from "../../src/storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../../src/storage/turso/vector-search.js";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("dreaming guarded writes", () => {
  async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "dream-writes-"));
    const { storagePath, embeddingDimensions } = CONFIG;
    Object.assign(CONFIG, { storagePath: dir, embeddingDimensions: 8 });
    const vector = new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]);
    const warmup = spyOn(embeddingService, "warmup").mockResolvedValue(undefined);
    const embed = spyOn(embeddingService, "embedWithTimeout").mockResolvedValue(vector);
    const retire = spyOn(tursoVectorSearch, "softDeleteVector");
    const cleanup = async () => {
      retire.mockRestore();
      embed.mockRestore();
      warmup.mockRestore();
      Object.assign(CONFIG, { storagePath, embeddingDimensions });
      await cleanupTursoTestDirectory(dir);
    };
    try {
      const shard = await tursoShardManager.createShard("project", "f1f2f3f4f5f67890", 0);
      const db = await tursoConnectionManager.getConnection(shard.dbPath);
      const other = await tursoShardManager.createShard("project", "f1f2f3f4f5f67890", 1);
      const peer = await tursoConnectionManager.getConnection(other.dbPath);
      for (const id of ["A", "B", "C"]) {
        await tursoVectorSearch.insertVector(id === "B" ? peer : db, {
          id,
          content: id,
          vector,
          containerTag: "p",
          tags: "original",
          createdAt: 1,
          updatedAt: 2,
          metadata: JSON.stringify({ id, mergedFrom: ["prior"] }),
        });
      }
      const read = (id: string) =>
        tursoVectorSearch.getMemoryById(id === "B" ? peer : db, id, { includeDeleted: true });
      const apply = () =>
        new DreamingService()["applyDreamingAction"](
          "A",
          "merged",
          ["B", "C"],
          "mergedInto",
          "merge"
        );
      return { db, peer, embed, retire, read, apply, cleanup, vector };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  it("does not retire anything before metadata and both embeddings are ready", async () => {
    const { db, embed, retire, apply, cleanup, vector } = await fixture();
    try {
      embed.mockResolvedValueOnce(vector).mockRejectedValueOnce(new Error("tag embedding"));
      await expect(apply()).rejects.toThrow("tag embedding");
      expect(retire).not.toHaveBeenCalled();
      await db.run("UPDATE memories SET metadata = 'invalid' WHERE id = 'A'");
      await expect(apply()).rejects.toThrow();
      expect(retire).not.toHaveBeenCalled();
    } finally {
      await cleanup();
    }
  });

  it.each(["is_pinned = 1", "content = 'edited', updated_at = 3"])(
    "preserves concurrent keep changes: %s",
    async (change) => {
      const { db, embed, read, apply, cleanup, vector } = await fixture();
      try {
        const before = await read("B");
        embed.mockImplementationOnce(async () => {
          await db.run(`UPDATE memories SET ${change} WHERE id = 'A'`);
          return vector;
        });
        expect(await apply()).toEqual({ applied: false, softDeleted: 0 });
        expect(await read("A")).toMatchObject(
          change.startsWith("is_pinned") ? { is_pinned: 1, content: "A" } : { content: "edited" }
        );
        expect(await read("B")).toEqual(before);
        expect((await read("C"))?.deleted_at).toBeNull();
      } finally {
        await cleanup();
      }
    }
  );

  it("updates both vectors in place without replacing the keep row", async () => {
    const { db, embed, read, apply, cleanup } = await fixture();
    try {
      const vectors = () =>
        db.get(
          `SELECT rowid AS original_id, vector_extract(vector) AS body, vector_extract(tags_vector) AS labels
         FROM memories WHERE id = 'A'`
        );
      const before = await db.get("SELECT rowid AS original_id FROM memories WHERE id = 'A'");
      embed.mockResolvedValueOnce(new Float32Array([0, 1, 0, 0, 0, 0, 0, 0]));
      expect(await apply()).toEqual({ applied: true, softDeleted: 2 });
      const after = await vectors();
      expect(after?.original_id).toBe(before?.original_id);
      expect(JSON.parse(String(after?.body))).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
      expect(JSON.parse(String(after?.labels))).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
      expect(await read("A")).toMatchObject({ content: "merged", tags: "original", created_at: 1 });
    } finally {
      await cleanup();
    }
  });

  it("records only successful drops and preserves existing provenance", async () => {
    const { db, embed, read, apply, cleanup, vector } = await fixture();
    try {
      embed.mockImplementationOnce(async () => {
        await db.run("UPDATE memories SET content = 'edited', updated_at = 3 WHERE id = 'C'");
        return vector;
      });
      expect(await apply()).toEqual({ applied: true, softDeleted: 1 });
      const kept = await read("A");
      expect(kept?.content).toBe("merged");
      expect(JSON.parse(String(kept?.metadata)).mergedFrom).toEqual(["prior", "B"]);
      expect((await read("B"))?.deleted_at).not.toBeNull();
      expect(await read("C")).toMatchObject({ content: "edited", deleted_at: null });
    } finally {
      await cleanup();
    }
  });

  it("leaves keep untouched if every drop becomes pinned or inactive", async () => {
    const { db, peer, embed, read, apply, cleanup, vector } = await fixture();
    try {
      const before = await read("A");
      embed.mockImplementationOnce(async () => {
        await tursoVectorSearch.pinMemory(peer, "B");
        await db.run("UPDATE memories SET deleted_at = 42 WHERE id = 'C'");
        return vector;
      });
      expect(await apply()).toEqual({ applied: false, softDeleted: 0 });
      expect(await read("A")).toEqual(before);
      expect(await read("B")).toMatchObject({ is_pinned: 1, deleted_at: null });
      expect((await read("C"))?.deleted_at).toBe(42);
    } finally {
      await cleanup();
    }
  });

  it("compensates a previous shard when the next drop fails", async () => {
    const { retire, read, apply, cleanup } = await fixture();
    try {
      const before = await read("B");
      const original = retire.getMockImplementation();
      retire.mockImplementationOnce(original!).mockRejectedValueOnce(new Error("second drop"));
      await expect(apply()).rejects.toThrow("second drop");
      expect(await read("B")).toEqual(before);
      expect((await read("A"))?.content).toBe("A");
    } finally {
      await cleanup();
    }
  });

  it("does not overwrite a foreign trash edit when the keep write fails", async () => {
    const { db, peer, read, apply, cleanup } = await fixture();
    const run = db.run.bind(db);
    const writes = spyOn(db, "run").mockImplementation(async (sql, args) => {
      if (/SET\s+content\s*=/i.test(sql)) {
        await peer.run("UPDATE memories SET metadata = 'foreign' WHERE id = 'B'");
        throw new Error("keep write");
      }
      return run(sql, args);
    });
    try {
      const before = await read("C");
      await expect(apply()).rejects.toThrow("keep write");
      expect(await read("C")).toEqual(before);
      const changed = await read("B");
      expect(changed?.metadata).toBe("foreign");
      expect(changed?.deleted_at).not.toBeNull();
    } finally {
      writes.mockRestore();
      await cleanup();
    }
  });
});
