import { describe, it, setDefaultTimeout } from "bun:test";
import { scenario, scenarioTimeoutMs } from "./markdown-scenario.js";

setDefaultTimeout(scenarioTimeoutMs);

describe("Markdown frontmatter written by another editor", () => {
  it("does not replace a note's fields with nested frontmatter values", () => {
    scenario(String.raw`
const { mkdirSync } = await import("node:fs");
mkdirSync(CONFIG.markdownPath);
const lines = [
  "---",
  'id: "wiki"',
  'title: "Project note"',
  "type: fact",
  'containerTag: "' + tag + '"',
  "tags:",
  "  - wiki",
  "origin:",
  "  id: imported",
  "  title: Original title",
  "  type: draft",
  "  containerTag: opencode_project_1234567890abcdef",
  "  tags: [other]",
  "related:",
  "- id: another",
  "  title: Another note",
  "summary: |",
  "  source: copied",
  "---",
  "",
  "External",
];
writeFileSync(filePath("wiki"), lines.join("\n"));
writeFileSync(filePath("second"), lines.map((l) => l.replace('id: "wiki"', 'id: "second"')).join("\r\n"));
const result = await reconcileMarkdownVault();
assert.deepEqual(result.errors, []);
const rows = [];
for (const shard of await tursoShardManager.getAllShards("project", "")) {
  const db = await tursoConnectionManager.getConnection(shard.dbPath);
  rows.push(...(await db.all("SELECT id, type, container_tag, display_name, tags FROM memories")));
}
assert.equal(rows.length, 2);
for (const id of ["wiki", "second"]) {
  const { row, metadata } = await indexed(id);
  assert.equal(row.container_tag, tag);
  assert.equal(row.type, "fact");
  assert.equal(metadata.title, "Project note");
  assert.equal(row.tags, "wiki");
  assert.equal(metadata.source, "markdown");
}
`);
  });
});
