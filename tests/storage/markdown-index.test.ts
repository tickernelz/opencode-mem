import { describe, it } from "bun:test";
import { scenario } from "./markdown-scenario.js";

describe("Markdown index lifecycle", () => {
  it("keeps trash restorable and suppresses confirmed purges without deleting external files", () => {
    scenario(String.raw`
const id = await addCapture();
const wiki = filePath("wiki");
const note = '---\nid: "wiki"\nsource: "manual"\ncontainerTag: "' + tag + '"\n---\n\nExternal';
writeFileSync(wiki, note);
assert.deepEqual((await reconcileMarkdownVault()).errors, []);
const {db} = await indexed(id);
for (const key of [id, "wiki"]) assert.equal((await memoryClient.deleteMemory(key)).success, true);
assert.equal((await reconcileMarkdownVault()).unchanged, 2);
await reindexVaultFile(id + ".md");
assert.equal(await tursoVectorSearch.getMemoryById(db, id), null);
assert.equal(existsSync(filePath(id)), true);
const backup = readFileSync(filePath(id), "utf8");
assert.equal(await tursoVectorSearch.restoreVector(db, id), true);
assert.equal((await indexed(id)).row.content, "Initial captured fact");
await memoryClient.deleteMemory(id);
await db.run("UPDATE memories SET deleted_at = 1");
const cleanup = await cleanupService.runCleanup();
assert.equal(cleanup.deletedCount, 2);
assert.equal(existsSync(filePath(id)), false);
// An unchanged sync copy must not resurrect the purged note.
writeFileSync(filePath(id), backup);
assert.equal(readFileSync(wiki, "utf8"), note);
await reindexVaultFile("wiki.md");
assert.equal((await reconcileMarkdownVault()).upserted, 0);
assert.equal(await tursoVectorSearch.countAllVectors(db), 0);
writeFileSync(wiki, note + " edit");
assert.equal((await reconcileMarkdownVault()).upserted, 1);
assert.equal((await indexed("wiki")).row.content, "External edit");
`);
  });

  // Allow the isolated DB scenario its 20s timeout plus cleanup on slow Windows runners.
  it("rolls back same-shard insert failures and never retires the source on failed moves", () => {
    scenario(String.raw`
const id = await addCapture();
const {db} = await indexed(id);
await tursoVectorSearch.pinMemory(db, id);
const original = readFileSync(filePath(id), "utf8");
const insert = tursoVectorSearch.insertVectorInTransaction.bind(tursoVectorSearch);
tursoVectorSearch.insertVectorInTransaction = async (tx, record) => {
  await insert(tx, record);
  throw new Error("injected transaction failure");
};
for (const destination of [tag, "opencode_project_1234567890abcdef"]) {
  writeFileSync(filePath(id), original.replace(tag, destination).replace("Initial captured fact", "edit"));
  const result = await reconcileMarkdownVault();
  assert.match(result.errors[0].error, /injected transaction failure/);
  const row = await tursoVectorSearch.getMemoryById(db, id);
  assert.equal(row.content, "Initial captured fact");
  assertAuxiliary(row);
  for (const shard of await tursoShardManager.getAllShards("project", "")) {
    const expected = shard.scopeHash === "abcdef1234567890" ? 1 : 0;
    assert.equal(shard.vectorCount, expected);
    assert.equal(await tursoVectorSearch.countAllVectors(await tursoConnectionManager.getConnection(shard.dbPath)), expected);
  }
}
`);
  }, 30_000);

  it("compensates a committed destination if the source is trashed during embedding", () => {
    scenario(String.raw`
const id = await addCapture();
const {db} = await indexed(id);
writeFileSync(filePath(id), readFileSync(filePath(id), "utf8").replace(tag, "opencode_project_1234567890abcdef"));
embeddingService.embedWithTimeout = async () => {
  await tursoVectorSearch.softDeleteVector(db, id);
  return new Float32Array([1, 0]);
};
const result = await reconcileMarkdownVault();
assert.match(result.errors[0].error, /changed during reindex/);
assert.ok((await tursoVectorSearch.getMemoryById(db, id, {includeDeleted:true})).deleted_at);
const [destination] = await tursoShardManager.getAllShards("project", "1234567890abcdef");
assert.equal(destination.vectorCount, 0);
assert.equal(await tursoVectorSearch.countAllVectors(await tursoConnectionManager.getConnection(destination.dbPath)), 0);
`);
  });

  it("enumerates each scope once for a full pass, not once per file", () => {
    scenario(String.raw`
await addCapture();
for (let i=0; i<10; i++) writeFileSync(filePath("wiki" + i), "Note " + i);
await reconcileMarkdownVault();
const calls = [];
const list = tursoShardManager.getAllShards.bind(tursoShardManager);
tursoShardManager.getAllShards = async (...args) => { calls.push(args); return list(...args); };
const result = await reconcileMarkdownVault();
assert.equal(result.unchanged, 11);
assert.deepEqual(calls, [["project", ""], ["user", ""]]);
`);
  });

  it("indexes the tags of a note written by another editor, also when it was indexed without them", () => {
    scenario(String.raw`
const { mkdirSync } = await import("node:fs");
mkdirSync(CONFIG.markdownPath);
writeFileSync(filePath("wiki"), '---\nid: "wiki"\ncontainerTag: "' + tag + '"\ntags:\n  - wiki\n  - project/alpha\n---\n\nExternal');
assert.equal((await reconcileMarkdownVault()).upserted, 1);
const {db, row} = await indexed("wiki");
assert.equal(row.tags, "wiki,project/alpha");
assert.equal((await reconcileMarkdownVault()).unchanged, 1);
await db.run("UPDATE memories SET tags = NULL, tags_vector = NULL");
assert.equal((await reconcileMarkdownVault()).upserted, 1);
assert.equal((await indexed("wiki")).row.tags, "wiki,project/alpha");
assert.equal((await reconcileMarkdownVault()).unchanged, 1);
`);
  });
});
