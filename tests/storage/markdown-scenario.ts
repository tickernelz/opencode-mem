import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const childTimeoutMs = 20_000;
// Let the child report its own timeout and leave time for Windows file cleanup.
export const scenarioTimeoutMs = childTimeoutMs + 10_000;

const source = (path: string) => JSON.stringify(new URL(`../../src/${path}`, import.meta.url).href);

// Isolate real client/DB integration from the suite's process-wide module mocks.
export function scenario(body: string): void {
  const baseDir = mkdtempSync(join(tmpdir(), "markdown-capture-metadata-"));
  try {
    const script = join(baseDir, "scenario.mjs");
    writeFileSync(
      script,
      `
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const baseDir = ${JSON.stringify(baseDir)};
const { CONFIG } = await import(${source("config.js")});
CONFIG.storagePath = join(baseDir, "storage");
CONFIG.embeddingDimensions = 2;
CONFIG.containerTagPrefix = "opencode";
CONFIG.memoryBackend = "markdown";
CONFIG.markdownPath = join(baseDir, "vault");
const { embeddingService } = await import(${source("embedding/embedding.js")});
embeddingService.warmup = async () => {};
embeddingService.clearCache = () => {};
embeddingService.embedWithTimeout = async () => new Float32Array([1, 0]);
const { cleanupService } = await import(${source("memory/cleanup-service.js")});
const { memoryClient } = await import(${source("memory/client.js")});
const { tursoConnectionManager } = await import(${source("storage/turso/connection-manager.js")});
const { tursoShardManager } = await import(${source("storage/turso/shard-manager.js")});
const { tursoVectorSearch } = await import(${source("storage/turso/vector-search.js")});
const { closeTursoAndInvalidateCaches } = await import(${source("storage/turso/lifecycle.js")});
const { reconcileMarkdownVault, reindexVaultFile } = await import(${source("storage/markdown/reconcile.js")});
const { parseMemoryMarkdown } = await import(${source("storage/markdown/document.js")});
const { applyUpdateOnCaptureDecision } = await import(${source("capture/update-on-capture.js")});
const tag = "opencode_project_abcdef1234567890";
const initialCapture = { promptId: "prompt_initial", sessionID: "session_initial", captureTimestamp: 1234 };
const auxiliary = {
  userName: "Synthetic User", userEmail: "synthetic@example.invalid", projectPath: "/synthetic/project",
  projectName: "Synthetic Project", gitRepoUrl: "https://example.invalid/project.git"
};
async function addCapture() {
  const added = await memoryClient.addMemory("Initial captured fact", tag, {
    source: "auto-capture", type: "fact", ...initialCapture, ...auxiliary,
    customProvenance: { importedFrom: "synthetic" }, updatedByCapture: true
  });
  assert.equal(added.success, true, JSON.stringify(added));
  return added.id;
}
async function indexed(id) {
  const shards = await tursoShardManager.getAllShards("project", "");
  for (const shard of shards) {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const row = await tursoVectorSearch.getMemoryById(db, id);
    if (row) return { row, db, metadata: JSON.parse(String(row.metadata)) };
  }
  throw new Error("Missing indexed memory: " + id);
}
function filePath(id) { return join(CONFIG.markdownPath, id + ".md"); }
function assertCapture(value, capture) {
  for (const [key, expected] of Object.entries(capture)) assert.equal(value[key], expected, key);
}
function assertAuxiliary(row) {
  assert.equal(row.user_name, auxiliary.userName);
  assert.equal(row.user_email, auxiliary.userEmail);
  assert.equal(row.project_path, auxiliary.projectPath);
  assert.equal(row.project_name, auxiliary.projectName);
  assert.equal(row.git_repo_url, auxiliary.gitRepoUrl);
  assert.equal(Number(row.is_pinned), 1);
  assert.equal(row.deleted_at, null);
}
try {
  ${body}
} finally {
  await closeTursoAndInvalidateCaches();
}
`
    );
    const result = Bun.spawnSync({
      cmd: [process.execPath, script],
      env: { ...process.env, HOME: baseDir, USERPROFILE: baseDir, XDG_CONFIG_HOME: baseDir },
      stdout: "pipe",
      stderr: "pipe",
      timeout: childTimeoutMs,
    });
    expect(result.exitCode, Buffer.from(result.stderr).toString()).toBe(0);
  } finally {
    rmSync(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
