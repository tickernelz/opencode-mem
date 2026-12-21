import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const tempDirs: string[] = [];

export function cleanupDreaming() {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const configUrl = new URL("../../src/config.js", import.meta.url).href;
export const loggerUrl = new URL("../../src/shared/logger.js", import.meta.url).href;
export const readyUrl = new URL("../../src/storage/turso/ready.js", import.meta.url).href;
export const shardManagerUrl = new URL("../../src/storage/turso/shard-manager.js", import.meta.url)
  .href;
export const connectionManagerUrl = new URL(
  "../../src/storage/turso/connection-manager.js",
  import.meta.url
).href;
export const vectorSearchUrl = new URL("../../src/storage/turso/vector-search.js", import.meta.url)
  .href;
export const vectorUtilsUrl = new URL("../../src/storage/turso/vector-utils.js", import.meta.url)
  .href;
export const opencodeProviderUrl = new URL("../../src/ai/opencode-provider.js", import.meta.url)
  .href;
export const dreamingLockUrl = new URL("../../src/memory/dreaming-lock.js", import.meta.url).href;
export const dreamingServiceUrl = new URL("../../src/memory/dreaming-service.js", import.meta.url)
  .href;
export const apiHandlersUrl = new URL("../../src/server/api-handlers.js", import.meta.url).href;
export const embeddingUrl = new URL("../../src/embedding/embedding.js", import.meta.url).href;

export function runFixture(scriptBody: string): {
  exitCode: number;
  stdout: string;
  stderr: string;
  parsed: unknown;
} {
  const dir = mkdtempSync(join(tmpdir(), "opencode-mem-dreaming-run-"));
  tempDirs.push(dir);
  const scriptPath = join(dir, "scenario.mjs");
  writeFileSync(scriptPath, scriptBody);
  const result = Bun.spawnSync({
    cmd: [process.execPath, scriptPath],
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = Buffer.from(result.stdout).toString("utf8").trim();
  const stderr = Buffer.from(result.stderr).toString("utf8").trim();
  return {
    exitCode: result.exitCode,
    stdout,
    stderr,
    parsed: stdout ? JSON.parse(stdout) : null,
  };
}
