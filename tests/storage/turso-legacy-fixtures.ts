import { it } from "bun:test";
import { join } from "node:path";
import { Database } from "bun:sqlite";

// Each test runs the real migration: file renames behind prod's bounded
// file-lock retry can legitimately exceed the 5s default on loaded Windows.
const MIGRATION_TEST_TIMEOUT = 15000;
export const migrationTest = (name: string, fn: () => void | Promise<void>) =>
  it(name, fn, MIGRATION_TEST_TIMEOUT);

export async function createLegacyShard(
  dir: string,
  fileName: string,
  memories: Array<{ id: string; vector: Float32Array; content: string; containerTag: string }>
): Promise<string> {
  const dbPath = join(dir, fileName);
  const db = new Database(dbPath);

  db.exec(`CREATE TABLE memories (
          id TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          vector BLOB NOT NULL,
          tags_vector BLOB,
          container_tag TEXT NOT NULL,
          tags TEXT,
          type TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          metadata TEXT,
          display_name TEXT,
          user_name TEXT,
          user_email TEXT,
          project_path TEXT,
          project_name TEXT,
          git_repo_url TEXT,
          is_pinned INTEGER DEFAULT 0
        )`);

  const insert = db.prepare(
    `INSERT INTO memories (id, content, vector, container_tag, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const memory of memories) {
    const blob = new Uint8Array(memory.vector.buffer);
    insert.run(memory.id, memory.content, blob, memory.containerTag, Date.now(), Date.now());
  }

  insert.finalize();
  db.close();
  return dbPath;
}
