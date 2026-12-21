import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = (path: string) => JSON.stringify(new URL(`../../src/${path}`, import.meta.url).href);

// Backup state is resolved at import time, independently of CONFIG.storagePath.
function scenario(body: string) {
  const home = mkdtempSync(join(tmpdir(), "backup-service-"));
  try {
    const script = join(home, "scenario.mjs");
    writeFileSync(
      script,
      `
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const home = ${JSON.stringify(home)};
assert.equal(homedir(), home);
const { BACKUP_STATE_DIR } = await import(${source("config/paths.js")});
assert.equal(BACKUP_STATE_DIR, join(home, ".opencode-mem", "backup-state"));
const { CONFIG } = await import(${source("config.js")});
const { normalizeBackup } = await import(${source("config/backup.js")});
const path = join(home, "snapshots");
CONFIG.backup = normalizeBackup({ enabled: true, local: { path, retentionDays: 1 } });
assert.equal(CONFIG.backup.local.path, path);
CONFIG.storagePath = join(home, "storage");
CONFIG.memoryBackend = "database";
CONFIG.markdownPath = join(home, "vault");
CONFIG.containerTagPrefix = "opencode";
CONFIG.userEmailOverride = "local@example.invalid";
CONFIG.embeddingDimensions = 2;
const { embeddingService } = await import(${source("embedding/embedding.js")});
embeddingService.warmup = async () => {};
embeddingService.clearCache = () => {};
embeddingService.embedWithTimeout = async () => new Float32Array([1, 0]);
const { backupAction } = await import(${source("backup/service.js")});
const { closeTursoAndInvalidateCaches } = await import(${source("storage/turso/lifecycle.js")});
const run = (action, input = {}) => backupAction({ action, ...input });
const memory = (id, fields = {}) => ({
  kind: "memory", id,
  data: { scope: "user", content: "Fact " + id, type: "fact", tags: [], isPinned: false,
    createdAt: 100, updatedAt: 123, metadata: {}, ...fields },
});
const snapshot = (...entries) => ({ version: 1, entries });
const seed = (...entries) => run("restore", { snapshot: snapshot(...entries) });
const a = memory("a"), b = memory("b"), c = memory("c");
try {
  ${body}
} finally {
  await closeTursoAndInvalidateCaches();
}
`
    );
    const result = Bun.spawnSync({
      cmd: [process.execPath, script],
      cwd: home,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: home,
        TMPDIR: home,
        TEMP: home,
        TMP: home,
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20000,
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("manual headless snapshots work with automation disabled and remain accessible with Git selected", () => {
  scenario(`
 CONFIG.backup.enabled=false;
 await seed(a);
 const {revision}=await run('snapshot');
 assert.match(revision,/^snapshot-/);
 assert.equal((await run('snapshot')).revision,revision);
 CONFIG.backup.provider='git';
 await seed(memory('a',{content:'changed'}));
 assert.ok((await run('history')).some(r=>r.id===revision));
 const {token}=await run('preview',{revision});
 await run('restore',{revision,token});
 assert.deepEqual(await run('download'),snapshot(a));
 `);
}, 25000);

test("local sync deduplicates snapshots and prunes expired history without losing recent revisions", () => {
  scenario(`
    await seed(a);
    await run("sync");
    const [first] = await run("history");
    assert.match(first.id, /^snapshot-/);
    await seed(b);
    await run("sync");
    const second = (await run("history")).find(item => item.id !== first.id);
    // Retention uses the timestamp in the revision ID, not the file mtime.
    function age(item, hours) {
      const id = item.id.replace(String(item.time), String(item.time - hours * 3600000));
      renameSync(join(path, item.id), join(path, id));
      return id;
    }
    const expired = age(first, 48);
    const recent = age(second, 12);
    await seed(c);
    await run("sync");
    assert.equal(existsSync(join(path, expired)), false);
    const history = await run("history");
    assert.equal(history.length, 2);
    assert.equal(history[1].id, recent);
    assert.deepEqual((await run("preview", { revision: recent })).entries, [a, b]);
    await run("sync");
    assert.deepEqual(await run("history"), history);
  `);
}, 25000);

test("replace preview is read-only and the safety revision recovers overwritten and deleted memories", () => {
  scenario(`
    await seed(a, b);
    await run("sync");
    const history = await run("history");
    const request = { revision: history[0].id, replace: true };
    const edited = memory("a", { content: "Revised fact" });
    await seed(edited, c);
    const before = await run("history");
    const preview = await run("preview", request);
    assert.deepEqual([preview.added, preview.updated, preview.deleted], [0, 1, 1]);
    assert.deepEqual(await run("download"), snapshot(edited, b, c));
    assert.deepEqual(await run("history"), before);
    await assert.rejects(run('restore',{...request,token:'stale'}),/preview expired/);
    assert.deepEqual(await run("restore", {...request,token:preview.token}), preview);
    assert.deepEqual(await run("download"), snapshot(a, b));
    const safety = (await run("history")).filter(item => !before.some(old => old.id === item.id));
    assert.equal(safety.length, 1);
    assert.match(safety[0].id, /^safety-/);
    await run("restore", { revision: safety[0].id, replace: true });
    assert.deepEqual(await run("download"), snapshot(edited, b, c));
  `);
}, 25000);

test("safety history remains available before Git approval when remote is unavailable", () => {
  scenario(`
 await seed(a);
 await seed(memory('a',{content:'changed'}));
 CONFIG.backup=normalizeBackup({enabled:true,provider:'git',git:{remote:join(home,'offline.git')}});
 const [safety]=await run('history');
 assert.match(safety.id,/^safety-/);
 const review=await run('preview',{revision:safety.id});
 await run('restore',{revision:safety.id,token:review.token});
 assert.deepEqual(await run('download'),snapshot(a));
 `);
}, 25000);

test("selective restore rejects partial replacement and protects excluded projects and tags", () => {
  scenario(`
    const tagged = memory("d", { tags: ["private"] });
    const project = memory("e", { scope: "project", projectId: "abcdef1234567890", projectName: "Hidden" });
    await seed(c, tagged, project);
    const config = CONFIG.backup;
    CONFIG.backup = { ...config, exclude: { projects: ["Hidden"], tags: ["private"] } };
    assert.deepEqual(await run("download"), snapshot(c));
    const input = { snapshot: snapshot(a, b, tagged, project), keys: ["memory:b"] };
    await assert.rejects(run("restore", { ...input, replace: true }), /partial selection/);
    for (const key of ["memory:d", "memory:e", "memory:missing"]) {
      await assert.rejects(run("restore", { ...input, keys: ["memory:a", key] }), /Unknown or excluded/);
    }
    await assert.rejects(seed(memory("d")), /Unknown or excluded/);
    assert.deepEqual(await run("download"), snapshot(c));
    await run("restore", input);
    assert.deepEqual(await run("download"), snapshot(b, c));
    await run("restore", { snapshot: snapshot(a), replace: true });
    const [safety] = await run("history");
    CONFIG.backup = config;
    assert.deepEqual((await run("preview", { revision: safety.id })).entries, [b, c]);
    assert.deepEqual(await run("download"), snapshot(a, tagged, project));
  `);
}, 25000);

test.skipIf(!Bun.which("git"))(
  "stale conflict choices cannot overwrite a newer reviewed version",
  () => {
    scenario(`
 const remote=join(home,'remote.git');
 execFileSync('git',['init','--bare','-q','--initial-branch=main',remote]);
 CONFIG.backup=normalizeBackup({enabled:true,provider:'git',git:{remote,mode:'sync'}});
 const {GitStore}=await import(${source("backup/git.js")});
 const other=new GitStore(join(home,'other'),remote,'main');
 const publish=async content=>assert.ok(await other.push(await other.commit([memory('a',{content})],await other.fetch(),'Update')));
 await publish('remote');
 await seed(a);
 await run('sync',{token:(await run('preview')).token});
 const [old]=(await run('status')).conflicts;
 assert.ok(old.token);
 await publish('new remote');
 await run('sync',{scheduled:true});
 const [latest]=(await run('status')).conflicts;
 assert.notEqual(latest.token,old.token);
 await assert.rejects(run('resolve',{key:old.key,token:old.token,choice:'remote'}),/Conflict changed/);
 assert.deepEqual(await run('download'),snapshot(a));
 await run('resolve',{key:latest.key,token:latest.token,choice:'both'});
 assert.deepEqual((await run('download')).entries.map(e=>e.data.content).sort(),[a.data.content,'new remote']);
 assert.deepEqual((await run('status')).conflicts,[]);
 `);
  },
  25000
);

test.skipIf(!Bun.which("git"))(
  "Git requires current initial approval, pushes history and restores an older revision",
  () => {
    scenario(`
    const remote = join(home, "remote.git");
    const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
    git("init", "--bare", "-q", "--initial-branch=main", remote);
    CONFIG.backup = normalizeBackup({ enabled: true, provider: "git", git: { remote, mode: "sync" } });
    await seed(a);
    await assert.rejects(run("sync"), /Preview and approve/);
    const stale = await run("preview");
    assert.equal(stale.added, 1);
    await seed(b);
    await assert.rejects(run("sync", { token: stale.token }), /preview expired/);
    assert.equal((await run("status")).approved, false);
    assert.equal(git("-C", remote, "for-each-ref"), "");
    const { token, added } = await run("preview");
    assert.equal(added, 2);
    await run("sync", { token });
    const status = await run("status");
    assert.equal(status.approved, true);
    assert.equal(status.error, null);
    const first = git("-C", remote, "rev-parse", "refs/heads/main");
    await seed(c);
    await assert.rejects(run('sync'),/Preview and approve/);
    await run("sync",{scheduled:true});
    const commits = git("-C", remote, "rev-list", "refs/heads/main").split(/\\s+/);
    assert.equal(commits.length, 2);
    assert.equal(commits[1], first);
    assert.deepEqual((await run("history")).map(item => item.id), commits);
    await run("restore", { revision: first, replace: true });
    assert.deepEqual(await run("download"), snapshot(a, b));
    assert.equal(git("-C", remote, "rev-parse", "refs/heads/main"), commits[0]);
    renameSync(remote,remote+'.offline');
    await run('checkpoint');
    await run('checkpoint');
    const checkpoints=(await run('history')).filter(r=>r.message.trim()==='Local checkpoint');
    assert.equal(checkpoints.length,1);
    assert.deepEqual((await run('preview',{revision:checkpoints[0].id})).entries,[a,b]);
    renameSync(remote+'.offline',remote);
    await run('restore',{snapshot:snapshot(),replace:true});
    await assert.rejects(run('sync',{scheduled:true}),/Empty local store/);
    assert.equal(git('-C',remote,'rev-parse','refs/heads/main'),commits[0]);
  `);
  },
  25000
);
