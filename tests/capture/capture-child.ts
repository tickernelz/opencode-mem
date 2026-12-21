import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// file:// URL of the repo root (tests/). Never use URL.pathname: on Windows
// it yields "/D:/a/..." which is an invalid spawn cwd and a broken file URL
// base — resolve paths through fileURLToPath and URL-relative href instead.
const REPO_URL = new URL("../../", import.meta.url);
const REPO_ROOT = fileURLToPath(REPO_URL);

export const u = (p: string) => new URL(p, REPO_URL).href;

/**
 * Spawns an isolated child and returns parsed stdout JSON. The child script
 * body has access to helper snippets defined here (timer harness, mocks).
 */
export function runChild(scriptBody: string): {
  exitCode: number;
  stdout: string;
  stderr: string;
  parsed: any;
} {
  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-concurrency-"));

  const scriptPath = join(dir, "scenario.mjs");

  const script = `
import { mock } from "bun:test";

// ---- deterministic 10s idle-timer harness (installed before plugin import) ----
const armed = [];
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
globalThis.setTimeout = (fn, delay, ...rest) => {
  const h = realSetTimeout(fn, delay, ...rest);
  if (delay === 10000) armed.push({ handle: h, fn });
  return h;
};
globalThis.clearTimeout = (h) => {
  const i = armed.findIndex((t) => t.handle === h);
  if (i !== -1) armed.splice(i, 1);
  return realClearTimeout(h);
};
const settle = (ms = 50) => new Promise((r) => realSetTimeout(r, ms));
const fireIdleTimers = async () => {
  const live = armed.splice(0);
  for (const t of live) { realClearTimeout(t.handle); await t.fn(); }
};
const fireIdleTimerFor = async (sid, captureApi) => {
  // fire only the timer belonging to one session (identified via captureApi tag)
  const idx = armed.findIndex((t) => t.sid === sid);
  if (idx === -1) return false;
  const t = armed.splice(idx, 1)[0];
  realClearTimeout(t.handle);
  await t.fn();
  return true;
};

// ---- shared external boundaries (real boundaries, fake content) ----
mock.module(${JSON.stringify(u("src/memory/client.js"))}, () => ({
  memoryClient: { warmup: async () => {}, isReady: async () => true, close() {} },
}));
mock.module(${JSON.stringify(u("src/memory/context.js"))}, () => ({ formatContextForPrompt: () => "" }));
mock.module(${JSON.stringify(u("src/memory/privacy.js"))}, () => ({
  stripPrivateContent: (v) => v, sanitizeMemoryContent: (v) => v, sanitizeMemoryField: (_key, v) => v, isFullyPrivate: () => false,
}));
mock.module(${JSON.stringify(u("src/shared/logger.js"))}, () => ({ log: () => {}, safeLog: () => {}, serializeError: (error) => ({ error: error instanceof Error ? error.message : String(error) }) }));
mock.module(${JSON.stringify(u("src/shared/language-detector.js"))}, () => ({
  detectLanguage: () => "en", getLanguageName: () => "English",
}));
mock.module(${JSON.stringify(u("src/storage/turso/ready.js"))}, () => ({ ensureTursoReady: async () => {} }));
mock.module(${JSON.stringify(u("src/server/web-server.js"))}, () => ({
  startWebServer: async () => null, WebServer: class {},
}));
mock.module(${JSON.stringify(u("src/memory/cleanup-service.js"))}, () => ({
  cleanupService: { shouldRunCleanup: async () => false, runCleanup: async () => {} },
}));

${scriptBody}
`;

  writeFileSync(scriptPath, script);
  const result = Bun.spawnSync({
    cmd: [process.execPath, scriptPath],
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });

  rmSync(dir, { recursive: true, force: true });
  const stdout = Buffer.from(result.stdout).toString("utf8").trim();
  const stderr = Buffer.from(result.stderr).toString("utf8").trim();
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    // scenario may print diagnostics before final JSON on failure
  }
  return { exitCode: result.exitCode, stdout, stderr, parsed };
}
