import { expect, it, beforeEach, afterEach, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureTursoReady } from "../../src/storage/turso/ready.js";
import { CONFIG } from "../../src/config.js";
import { handleListMemories, handleStats } from "../../src/server/api-handlers.js";
import { routeRequest } from "../../src/server/http-routes.js";
import { AUTH_HEADER, getOrCreateAuthToken } from "../../src/server/auth-token.js";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";
import { tursoShardManager } from "../../src/storage/turso/shard-manager.js";
import { userPromptManager } from "../../src/profile/user-prompt/user-prompt-manager.js";
import { cleanupTursoTestDirectory } from "../storage/turso-test-utils.js";

let original: string;
let fixture: string | undefined;
const projectHash = "aaaaaaaaaaaaaaaa";
const tag = "example_project_" + projectHash;
const userHash = "bbbbbbbbbbbbbbbb";
const userTag = "example_user_" + userHash;
beforeEach(async () => {
  original = CONFIG.storagePath;
  fixture = mkdtempSync(join(tmpdir(), "timeline-page-"));
  CONFIG.storagePath = fixture;
  await cleanupTursoTestDirectory();
  await ensureTursoReady();
});
afterEach(async () => {
  CONFIG.storagePath = original;
  await cleanupTursoTestDirectory(fixture);
  fixture = undefined;
});
async function shard(scope: "user" | "project") {
  const info = await tursoShardManager.createShard(
    scope,
    scope === "user" ? userHash : projectHash,
    0
  );
  return tursoConnectionManager.getConnection(info.dbPath);
}
const insert = `INSERT INTO memories(id,container_tag,content,created_at,updated_at,vector,metadata,is_pinned,project_path,deleted_at)`;
it("reads past 10k by tag and hydrates only the page without vectors", async () => {
  const db = await shard("project");
  // Generate 10,001 rows in a few statements without invoking embedding.
  for (let start = 0; start < 10001; start += 100) {
    const values = Array.from(
      { length: Math.min(100, 10001 - start) },
      (_, i) => `('m${start + i}','${tag}','text',${start + i},1,x'00',NULL,0,NULL,NULL)`
    );
    await db.run(`${insert} VALUES ${values.join(",")}`);
  }
  const reads = spyOn(db, "all");
  try {
    const result = await handleListMemories([tag, tag], 501, 20, false);
    expect(result.data).toMatchObject({ total: 10001, memoryTotal: 10001, totalPages: 501 });
    expect(result.data?.items.map((i) => i.id)).toEqual(["m0"]);
    const sql = reads.mock.calls.map(([q]) => q).filter((q) => /FROM memories/i.test(q));
    expect(sql.some((q) => /LIMIT \? OFFSET \?/i.test(q))).toBe(true);
    for (const q of sql) {
      expect(q).not.toMatch(/SELECT \*|vector/i);
      if (q.includes("content")) expect(q).toContain("id IN (?)");
    }
  } finally {
    reads.mockRestore();
  }
}, 20000);
it("orders pinned pairs across pages and filters prompts by normalized project path", async () => {
  const db = await shard("project");
  const user = await shard("user");
  const id = await userPromptManager.savePrompt("s", "msg", "C:/repo", "prompt");
  await userPromptManager.markAsCaptured(id);
  await userPromptManager.linkMemoryToPrompt(id, "pinned");
  const other = await userPromptManager.savePrompt("s", "other", "/elsewhere", "other");
  await userPromptManager.markAsCaptured(other);
  await db.run(
    `${insert} VALUES ('pinned',?,'p',1,1,x'00',?,1,?,NULL),('new',?,'n',5,5,x'00','invalid',0,NULL,NULL),('deleted',?,'d',9,9,x'00',NULL,0,NULL,1),('invalid','other','x',10,10,x'00',NULL,0,NULL,NULL)`,
    [tag, JSON.stringify({ promptId: id }), "C:\\repo", tag, tag]
  );
  await user.run(`${insert} VALUES ('user',?,'u',7,7,x'00',NULL,0,NULL,NULL)`, [userTag]);
  for (const [index, expected] of ["pinned", id, "new"].entries()) {
    const result = await handleListMemories(tag, index + 1, 1);
    expect(result.data?.total).toBe(3);
    expect(result.data?.items.map((i) => i.id)).toEqual([expected]);
  }
  expect((await handleListMemories([tag, userTag, tag], 1, 20)).data?.total).toBe(5);
  expect((await handleListMemories(undefined, 1, 20, false)).data?.items.map((i) => i.id)).toEqual([
    "pinned",
    "user",
    "new",
  ]);
  const response = await routeRequest(
    new Request("http://localhost/api/v2/stats?summaryOnly=true", {
      headers: { [AUTH_HEADER]: getOrCreateAuthToken() },
    }),
    { port: 4747, host: "localhost", enabled: true }
  );
  expect(await response.json()).toEqual({ success: true, data: { total: 3 } });
  expect(await handleStats({ probe: true, summaryOnly: true })).toEqual({ success: true });
});
