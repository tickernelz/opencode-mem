import { describe, expect, it, mock } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { BACKUP_STATE_DIR, CONFIG, initConfig } from "../../src/config.js";
import { normalizeBackup } from "../../src/config/backup.js";
import { createBackupLifecycle } from "../../src/host/backup.js";
import { normalizePath, useConfigFiles } from "./config-fixture.js";

describe("global backup policy", () => {
  const files = useConfigFiles();
  function config(project = {}) {
    let global = {};
    files.exists().mockReturnValue(true);
    files
      .read()
      .mockImplementation(
        (p: unknown) =>
          JSON.stringify(
            normalizePath(p).includes(".opencode/opencode-mem") ? project : global
          ) as any
      );
    return (settings: object) => {
      global = settings;
      initConfig("/workspace");
    };
  }

  it("ignores project opt-in and returns safe, complete defaults", () => {
    config({
      backup: { enabled: true, provider: "git", git: { remote: "untrusted" } },
      storagePath: "/workspace/data",
    })({});
    expect(CONFIG.backup).toEqual({
      enabled: false,
      provider: "local",
      intervalMinutes: 15,
      local: { path: join(homedir(), ".opencode-mem", "backups"), retentionDays: 30 },
      git: {
        mode: "backup",
        remote: "",
        sshKeyPath: "",
        branch: "main",
        syncOnStartup: true,
        autoApprove: false,
        deviceName: "",
        commitDebounceSeconds: 60,
      },
      include: {
        projectMemories: true,
        userMemories: true,
        profile: false,
        skills: false,
        prompts: false,
      },
      exclude: { projects: [], tags: [] },
    });
    expect(BACKUP_STATE_DIR).toBe(join(homedir(), ".opencode-mem", "backup-state"));
  });

  it("pins enabled storage and all backup settings to global values", () => {
    const reload = config({
      storagePath: "/workspace/data",
      backup: {
        enabled: false,
        local: { path: "/workspace" },
        git: { remote: "bad", sshKeyPath: "~/project-key" },
        include: { prompts: true },
        exclude: { tags: [] },
      },
      dreaming: { enabled: true },
    });
    const backup = {
      enabled: true,
      provider: "git",
      local: { path: "~/archives" },
      git: { mode: "sync", remote: " trusted ", sshKeyPath: "~/.ssh/backup", syncOnStartup: false },
      exclude: { tags: [" a ", "a", 3, ""] },
    };
    reload({ storagePath: "~/global", backup });
    expect(CONFIG.storagePath).toBe(join(homedir(), "global"));
    expect(CONFIG.backup).toMatchObject({
      enabled: true,
      local: { path: join(homedir(), "archives") },
      git: {
        remote: "trusted",
        sshKeyPath: join(homedir(), ".ssh", "backup"),
        syncOnStartup: false,
      },
      include: { prompts: false },
      exclude: { tags: ["a"] },
    });
    expect(CONFIG.dreaming.enabled).toBe(false);
    for (const other of [
      { ...backup, enabled: false },
      { ...backup, provider: "local" },
      { ...backup, git: { mode: "backup" } },
    ]) {
      reload({ backup: other });
      expect(CONFIG.dreaming.enabled).toBe(true);
    }
  });

  it("only accepts explicit global Git auto-approval", () => {
    const reload = config({ backup: { git: { autoApprove: true } } });
    const backup = { enabled: true, provider: "git" };
    reload({ backup });
    expect(CONFIG.backup.git.autoApprove).toBe(false);
    for (const mode of [undefined, "backup", "sync"]) {
      reload({ backup: { ...backup, git: { mode, autoApprove: true } } });
      expect(CONFIG.backup.git.autoApprove).toBe(true);
    }
    for (const autoApprove of [false, "true", 1, null]) {
      reload({ backup: { ...backup, git: { mode: "sync", autoApprove } } });
      expect(CONFIG.backup.git.autoApprove).toBe(false);
    }
  });

  it("does not carry auto-approval through provider or mode fallbacks", () => {
    const reload = config();
    for (const [provider, mode] of [
      ["unknown", "sync"],
      ["local", "backup"],
      ["git", "other"],
      ["git", null],
    ]) {
      reload({ backup: { enabled: true, provider, git: { mode, autoApprove: true } } });
      expect(CONFIG.backup.git.autoApprove).toBe(false);
    }
  });

  it("does not coerce invalid opt-ins, timer delays or relative destinations", () => {
    expect(
      normalizeBackup(
        JSON.parse(
          `{"enabled":"true","intervalMinutes":999999999,"provider":"unknown","git":{"mode":"other","branch":" ","commitDebounceSeconds":-1},"local":{"path":"./repo","retentionDays":0},"include":{"profile":"true"}}`
        )
      )
    ).toEqual(normalizeBackup(undefined));
  });

  it("shares a scheduler, restarts on policy changes only, and unregisters on last disposal", async () => {
    const reload = config();
    reload({});
    const stop = mock(() => {});
    const start = mock(() => stop);
    const load = mock(async () => ({ startBackupScheduler: start }));
    const attach = createBackupLifecycle(load);
    const first = attach(Promise.resolve(true));
    const second = attach(Promise.resolve(true));
    const enabled = { backup: { enabled: true } };
    try {
      await Bun.sleep(0);
      expect(load).not.toHaveBeenCalled();
      reload(enabled);
      await Bun.sleep(0);
      reload({ ...enabled, opencodeModel: "other" });
      first();
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      reload({ backup: { enabled: true, intervalMinutes: 3 } });
      await Bun.sleep(0);
      expect(start).toHaveBeenCalledTimes(2);
      expect(stop).toHaveBeenCalledTimes(1);
      reload({});
      expect(stop).toHaveBeenCalledTimes(2);
      reload(enabled);
      await Bun.sleep(0);
    } finally {
      first();
      second();
    }
    expect(stop).toHaveBeenCalledTimes(3);
    reload({});
    reload(enabled);
    await Bun.sleep(0);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it("does not start after early disposal or a failed storage gate", async () => {
    config()({ backup: { enabled: true } });
    const start = mock(() => () => {});
    const attach = createBackupLifecycle(async () => ({ startBackupScheduler: start }));
    attach(Promise.resolve(true))();
    const failed = attach(Promise.resolve(false));
    const pending = attach(Promise.resolve(true));
    await Promise.resolve();
    pending();
    await Bun.sleep(0);
    failed();
    expect(start).not.toHaveBeenCalled();
  });
});
