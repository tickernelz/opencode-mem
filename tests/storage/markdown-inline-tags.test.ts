import { describe, it, setDefaultTimeout } from "bun:test";
import { scenario, scenarioTimeoutMs } from "./markdown-scenario.js";

setDefaultTimeout(scenarioTimeoutMs);

describe("Markdown inline tags", () => {
  it("keeps tags intact when an apostrophe appears alongside other quoted characters", () => {
    scenario(String.raw`
const { mkdirSync } = await import("node:fs");
mkdirSync(CONFIG.markdownPath, { recursive: true });
const tags = ["user's notes", "design, review", "say \"hello\"", "docs\\api"];
writeFileSync(filePath("wiki"), [
  "---", 'id: "wiki"', 'containerTag: "' + tag + '"',
  "tags: " + JSON.stringify(tags), "---", "", "External"
].join(String.fromCharCode(10)));
writeFileSync(filePath("handwritten"), [
  "---", 'id: "handwritten"', 'containerTag: "' + tag + '"',
  "tags: ['wiki', 'hand written']", "---", "", "External"
].join(String.fromCharCode(10)));
assert.deepEqual((await reconcileMarkdownVault()).errors, []);
assert.deepEqual(parseMemoryMarkdown(readFileSync(filePath("wiki"), "utf8")).frontmatter.tags, tags);
assert.equal((await indexed("wiki")).row.tags, tags.join(","));
assert.equal((await indexed("handwritten")).row.tags, "wiki,hand written");
`);
  });
});
