import { expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pref } from "./cold-buffer-fixtures.js";

export function registerColdBufferWriteCases(extraDirs: string[]) {
  it("completes a save across byte-granular short writes (ascii + multibyte)", async () => {
    const run = (mode: string, dir: string, desc: string, preExisting: string) => {
      const result = Bun.spawnSync({
        cmd: [
          process.execPath,
          "--preload",
          join(import.meta.dir, "../fixtures", "profile-cold-buffer-worker-preload.ts"),
          join(import.meta.dir, "../fixtures", "profile-cold-buffer-worker-shortwrite.ts"),
          "SWMODE=" + mode,
          dir,
          "profile_SW",
          desc,
          preExisting,
        ],
        stdout: "pipe",
        stderr: "pipe",
      });
      const stdout = Buffer.from(result.stdout).toString("utf8").trim();
      const stderr = Buffer.from(result.stderr).toString("utf8").trim();
      const jsonLine = stdout
        .split("\n")
        .reverse()
        .find((line) => line.trim().startsWith("{"));
      if (!jsonLine) throw new Error(`worker produced no JSON: ${stderr}`);
      return { ...JSON.parse(jsonLine), stderr, exitCode: result.exitCode };
    };

    for (const mode of ["short-ascii", "short-utf8"] as const) {
      const desc =
        mode === "short-utf8" ? "用户偏好：简洁中文回答并附带代码示例" : "plain ascii observation";
      const dir = mkdtempSync(join(tmpdir(), "opencode-mem-coldbuf-sw-"));
      extraDirs.push(dir);
      const r = run(mode, dir, desc, "");
      expect(r.ok).toBe(true);
      expect(r.tmpLeft).toBe(0);
      // The persisted bytes must parse and round-trip the exact description —
      // a byte-offset bug would slice multi-byte chars into invalid sequences.
      const parsed = JSON.parse(r.targetBytes as string);
      expect(parsed["profile_SW"].preferences[0].description).toBe(desc);
    }
  });

  it("throws on write() returning 0 and leaves the previous target bytes intact", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opencode-mem-coldbuf-sw-"));
    extraDirs.push(dir);
    const preExisting = JSON.stringify({
      profile_PRE: { preferences: [pref("previous entry")], patterns: [], workflows: [] },
    });
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        "--preload",
        join(import.meta.dir, "../fixtures", "profile-cold-buffer-worker-preload.ts"),
        join(import.meta.dir, "../fixtures", "profile-cold-buffer-worker-shortwrite.ts"),
        "SWMODE=zero",
        dir,
        "profile_SW",
        "entry that cannot be written",
        preExisting,
      ],
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = Buffer.from(result.stdout).toString("utf8").trim();
    const jsonLine = stdout
      .split("\n")
      .reverse()
      .find((line) => line.trim().startsWith("{"));
    if (!jsonLine) throw new Error(Buffer.from(result.stderr).toString("utf8"));
    const r = JSON.parse(jsonLine);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("write stalled");
    expect(r.targetBytes).toBe(preExisting);
    expect(r.tmpLeft).toBe(0);
  });

  it("throws on a mid-payload write error and leaves the previous target bytes intact", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opencode-mem-coldbuf-sw-"));
    extraDirs.push(dir);
    const preExisting = JSON.stringify({
      profile_PRE: { preferences: [pref("previous entry")], patterns: [], workflows: [] },
    });
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        "--preload",
        join(import.meta.dir, "../fixtures", "profile-cold-buffer-worker-preload.ts"),
        join(import.meta.dir, "../fixtures", "profile-cold-buffer-worker-shortwrite.ts"),
        "SWMODE=half",
        dir,
        "profile_SW",
        "entry that fails halfway through the payload",
        preExisting,
      ],
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = Buffer.from(result.stdout).toString("utf8").trim();
    const jsonLine = stdout
      .split("\n")
      .reverse()
      .find((line) => line.trim().startsWith("{"));
    if (!jsonLine) throw new Error(Buffer.from(result.stderr).toString("utf8"));
    const r = JSON.parse(jsonLine);
    expect(r.ok).toBe(false);
    expect(r.targetBytes).toBe(preExisting);
    expect(r.tmpLeft).toBe(0);
  });
}
