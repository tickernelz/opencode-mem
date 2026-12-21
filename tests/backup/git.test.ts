import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { GitStore } from "../../src/backup/git.js";
import type { Entry } from "../../src/backup/types.js";

let root: string, remote: string, cache: string, store: GitStore;
const branch = "sync/main";
const entries: Entry[] = [
  {
    kind: "memory",
    id: "../../escape\n.git/hooks/post-update",
    data: { text: "🦊\nend", score: 3 },
  },
  { kind: "skill", id: "build", data: { enabled: true } },
];
function git(args: string[], input = "") {
  return execFileSync("git", args, {
    cwd: remote,
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_COMMITTER_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.org",
      GIT_COMMITTER_EMAIL: "test@example.org",
    },
  }).trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mem git-"));
  cache = join(root, "cache");
  remote = join(root, "remote.git");
  mkdirSync(remote);
  git(["init", "--bare", "-q", "--initial-branch=main"]);
  store = new GitStore(cache, remote, branch);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("offline snapshots survive reopen and round-trip without a checkout", async () => {
  expect(await store.fetch()).toBeNull();
  await store.test();
  const message = "initial 🦊\n\ncommit refs/heads/injected";
  renameSync(remote, remote + ".offline");
  const first = await store.commit(entries, null, message);
  const reopened = new GitStore(cache, remote, branch);
  expect(await reopened.read(first)).toEqual(entries);
  expect(existsSync(join(cache, "manifest.json"))).toBe(false);
  expect(existsSync(join(cache, "index"))).toBe(false);
  renameSync(remote + ".offline", remote);
  expect(await reopened.push(first)).toBe(true);
  expect(git(["ls-tree", "--name-only", first]).split("\n")).toEqual([
    "manifest.json",
    expect.stringMatching(/^memory-[0-9a-f]{64}\.json$/),
    expect.stringMatching(/^skill-[0-9a-f]{64}\.json$/),
  ]);
  const second = await reopened.commit([], first, "delete all");
  expect(await reopened.push(second)).toBe(true);
  const reader = new GitStore(join(root, "reader"), remote, branch);
  expect(await reader.fetch()).toBe(second);
  expect(await reader.read(second)).toEqual([]);
  expect(await reader.read(first)).toEqual(entries);
  const history = await reader.history(second);
  expect(history).toEqual([
    { id: second, time: expect.any(Number), message: "delete all" },
    { id: first, time: expect.any(Number), message },
  ]);
  expect(history[0]!.time).toBe(Number(git(["log", "-1", "--format=%ct", second])) * 1000);
});

test("tombstones persist across writers until the exact key is recreated", async () => {
  const prompt: Entry = { kind: "prompt", id: "build", data: {} };
  const memory = `memory:${entries[0]!.id}`;
  const first = await store.commit([...entries, prompt], null, "initial");
  expect(await store.deleted(first)).toEqual([]);
  const removed = await store.commit([prompt], first, "remove memory and skill");
  expect(await store.deleted(removed)).toEqual([memory, "skill:build"]);
  const empty = await store.commit([], removed, "remove prompt");
  expect(await store.push(first)).toBe(true);
  expect(await store.push(removed)).toBe(true);
  expect(await store.push(empty)).toBe(true);
  const reader = new GitStore(join(root, "reader"), remote, branch);
  expect(await reader.fetch()).toBe(empty);
  expect(await reader.deleted(empty)).toEqual([memory, "prompt:build", "skill:build"]);
  const restored = await reader.commit(entries, empty, "recreate");
  expect(await reader.deleted(restored)).toEqual(["prompt:build"]);
  expect(await reader.read(restored)).toEqual(entries);
  expect(await reader.deleted(removed)).toEqual([memory, "skill:build"]);
  const sibling = await reader.commit([...entries, prompt], first, "sibling");
  expect(await reader.deleted(sibling)).toEqual([]);
});

function replaceManifest(sha: string, deleted: unknown) {
  const manifest = JSON.parse(git(["show", `${sha}:manifest.json`]));
  manifest.deleted = deleted;
  const blob = git(["hash-object", "-w", "--stdin"], JSON.stringify(manifest, null, 2) + "\n");
  const listing = git(["ls-tree", sha]).replace(/[a-f0-9]{40}(?=\tmanifest\.json)/, blob);
  const tree = git(["mktree"], listing + "\n");
  const commit = git(["commit-tree", tree, "-m", "fixture"]);
  git(["update-ref", `refs/heads/${branch}`, commit]);
  return commit;
}

test("legacy v1 snapshots can seed new deletions", async () => {
  const first = await store.commit(entries, null, "initial");
  await store.push(first);
  const legacy = replaceManifest(first, undefined);
  expect(await store.fetch()).toBe(legacy);
  expect(await store.deleted(legacy)).toEqual([]);
  expect(await store.read(legacy)).toEqual(entries);
  const next = await store.commit(entries.slice(0, 1), legacy, "remove");
  expect(await store.deleted(next)).toEqual(["skill:build"]);
});

test("rejects malformed, duplicate, unsorted and live tombstones", async () => {
  const first = await store.commit(entries, null, "initial");
  await store.push(first);
  for (const invalid of [
    null,
    "skill:x",
    [42],
    ["unknown:x"],
    ["profile:"],
    ["skill:x", "skill:x"],
    ["skill:x", "memory:y"],
    ["skill:build"],
  ]) {
    replaceManifest(first, invalid);
    await expect(store.fetch()).rejects.toThrow("corrupt");
  }
});

test("stale writers can retry on the latest remote without losing local work", async () => {
  const other = new GitStore(join(root, "other"), remote, branch);
  const base = await store.commit([], null, "base");
  expect(await store.push(base)).toBe(true);
  expect(await other.fetch()).toBe(base);
  const a = await store.commit(entries.slice(0, 1), base, "a");
  const b = await other.commit(entries.slice(1), base, "b");
  expect(await store.push(a)).toBe(true);
  expect(await other.push(b)).toBe(false);
  expect(await other.fetch()).toBe(a);
  expect(await other.read(b)).toEqual(entries.slice(1));
  const merged = await other.commit(entries, a, "retry");
  expect(await other.push(merged)).toBe(true);
  expect(await store.fetch()).toBe(merged);
  expect(git(["rev-parse", `${merged}^`])).toBe(a);
});

test("a late competing writer wins both branch creation and update", async () => {
  const other = new GitStore(join(root, "other"), remote, branch);
  const native = store["git"];
  const run = native.run.bind(native);
  let parent: string | null = null;
  for (const phase of ["create", "update"]) {
    const planned = await store.commit(entries, parent, phase);
    const winner: string = await other.commit([], parent, phase);
    native.run = async (args, ...rest) => {
      if (args[0] === "push") expect(await other.push(winner)).toBe(true);
      return run(args, ...rest);
    };
    expect(await store.push(planned)).toBe(false);
    expect(git(["rev-parse", `refs/heads/${branch}`])).toBe(winner);
    expect(await store.fetch()).toBe(winner);
    parent = winner;
  }
});

test("refuses deletion and rewind both before push and after the tip check", async () => {
  const ref = `refs/heads/${branch}`;
  const base = await store.commit([], null, "root");
  const parent = await store.commit(entries, base, "parent");
  expect(await store.push(parent)).toBe(false);
  expect(await store.push(base)).toBe(true);
  expect(await store.push(parent)).toBe(true);
  expect(await store.fetch()).toBe(parent);
  const next = await store.commit([], parent, "planned");
  const native = store["git"];
  const run = native.run.bind(native);
  for (const late of [false, true]) {
    for (const rewind of [true, false]) {
      const change = () =>
        git(rewind ? ["update-ref", ref, base, parent] : ["update-ref", "-d", ref, parent]);
      if (!late) change();
      native.run = (args, ...rest) => {
        if (late && args[0] === "push") change();
        return run(args, ...rest);
      };
      expect(await store.push(next)).toBe(false);
      expect(git(["for-each-ref", "--format=%(objectname)", ref])).toBe(rewind ? base : "");
      git(["update-ref", ref, parent]);
    }
  }
  native.run = run;
  expect(await store.push(next)).toBe(true);
  expect(await store.push(next)).toBe(true);
});

test("reuses validated snapshots without sharing caller mutations or growing refs on fast-forward", async () => {
  const first = await store.commit(entries, null, "first");
  await store.push(first);
  const next = await store.commit(entries.slice(0, 1), first, "next");
  const dir = join(root, "reader");
  const reader = new GitStore(dir, remote, branch);
  const commands: string[] = [];
  for (const client of [reader, new GitStore(dir, remote, branch)]) {
    const native = client["git"];
    const run = native.run.bind(native);
    native.run = (args, ...rest) => {
      commands.push(args[0]!);
      return run(args, ...rest);
    };
    expect(await client.fetch()).toBe(first);
    expect(await client.fetch()).toBe(first);
    const copy = await client.read(first);
    copy[0]!.data.text = "mutated";
    copy.pop();
    expect(await client.read(first)).toEqual(entries);
    await client.history(first);
  }
  expect(commands.filter((cmd) => cmd === "fetch")).toHaveLength(1);
  expect(commands.filter((cmd) => cmd === "ls-tree")).toHaveLength(2);
  await store.push(next);
  expect(await reader.fetch()).toBe(next);
  (await reader.deleted(next)).pop();
  expect(await reader.deleted(next)).toEqual(["skill:build"]);
  expect(git(["-C", dir, "for-each-ref", "--format=%(objectname)"])).toBe(next);
});

test("accepts GitHub SSH remotes including the alternate SSH port", () => {
  for (const url of [
    "git@github.com:owner/repo.git",
    "ssh://git@github.com/owner/repo.git",
    "ssh://git@ssh.github.com:443/owner/repo.git",
  ]) {
    expect(() => new GitStore(cache, url, branch)).not.toThrow();
  }
});

test("rejects invalid explicit SSH identities without preventing offline checkpoints", async () => {
  for (const path of ["relative", root, join(root, "missing")]) {
    const client = new GitStore(cache, "git@example.invalid:owner/repo.git", branch, path);
    await expect(client.fetch()).rejects.toThrow("backup.git.sshKeyPath");
    expect(await client.commit([], null, "offline")).toHaveLength(40);
  }
  expect(await new GitStore(cache, remote, branch, "unused").fetch()).toBeNull();
});

test.skipIf(process.platform === "win32")(
  "passes an explicit SSH identity as one literal argument through Git",
  async () => {
    const key = join(root, "private 'key' $HOME; & test");
    writeFileSync(key, "fixture", { mode: 0o600 });
    const output = join(root, "args");
    writeFileSync(
      join(root, "ssh"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${output.replaceAll("'", "'\\''")}'\nexit 1\n`,
      { mode: 0o755 }
    );
    const original = process.env.PATH;
    try {
      process.env.PATH = [root, original].join(delimiter);
      for (const identity of [key, ""]) {
        const client = new GitStore(
          cache,
          "ssh://git@example.invalid:443/owner/repo.git",
          branch,
          identity
        );
        await expect(client.fetch()).rejects.toThrow("Git ls-remote failed");
        const args = (await Bun.file(output).text()).split("\n");
        expect(args).toContain("StrictHostKeyChecking=yes");
        expect(args.includes("IdentitiesOnly=yes")).toBe(Boolean(identity));
        expect(args.includes("-i")).toBe(Boolean(identity));
        if (identity) expect(args[args.indexOf("-i") + 1]).toBe(key);
      }
    } finally {
      process.env.PATH = original;
    }
  }
);

test("distinguishes remote rewrites from missing history without network access", async () => {
  const base = await store.commit([], null, "root");
  const previous = await store.commit(entries, base, "previous");
  expect(await store.push(base)).toBe(true);
  expect(await store.push(previous)).toBe(true);
  const reader = new GitStore(join(root, "reader"), remote, branch);
  expect(await reader.fetch()).toBe(previous);
  git(["update-ref", `refs/heads/${branch}`, base, previous]);
  const replacement = await store.commit([], base, "replacement");
  expect(await store.push(replacement)).toBe(true);
  expect(await reader.fetch()).toBe(replacement);
  git(["-C", join(root, "reader"), "gc", "--prune=now"]);
  renameSync(remote, remote + ".offline");
  expect(await reader.isAncestor(base, replacement)).toBe(true);
  expect(await reader.isAncestor(previous, previous)).toBe(true);
  expect(await reader.isAncestor(previous, base)).toBe(false);
  expect(await reader.isAncestor(previous, replacement)).toBe(false);
  await expect(reader.isAncestor("HEAD", replacement)).rejects.toThrow();
  await expect(reader.isAncestor(base, "--help")).rejects.toThrow();
  await expect(reader.isAncestor("f".repeat(40), replacement)).rejects.toThrow();
});

test.skipIf(process.platform === "win32")(
  "ignores relative, project and symlinked Git executables for client and helpers",
  () => {
    const project = join(root, "project");
    const cwd = join(project, "nested");
    const bin = join(project, "bin");
    const alias = join(root, "alias");
    const sentinel = join(root, "executed");
    for (const dir of [cwd, bin, alias, join(project, ".git")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho ran > "${sentinel}"\nexit 1\n`, {
      mode: 0o755,
    });
    symlinkSync(join(bin, "git"), join(alias, "git"));
    const moduleUrl = new URL("../../src/backup/git.ts", import.meta.url).href;
    const script = `import { GitStore } from ${JSON.stringify(moduleUrl)};
    const store = new GitStore(process.env.CACHE,process.env.REMOTE,"main");
    const sha = await store.commit([],null,"safe");
    if (!await store.push(sha)) throw new Error("push failed");`;
    const run = (path: string) =>
      Bun.spawnSync([process.execPath, "-e", script], {
        cwd,
        env: { ...process.env, PATH: path, CACHE: cache, REMOTE: remote },
        stderr: "pipe",
      });
    const unsafe = ["", ".", "../bin", bin, alias].join(delimiter);
    const blocked = run(unsafe);
    expect(blocked.exitCode).not.toBe(0);
    expect(blocked.stderr.toString()).toContain("No trusted Git executable");
    const fallback = run([unsafe, process.env.PATH].join(delimiter));
    expect(fallback.exitCode).toBe(0);
    expect(existsSync(sentinel)).toBe(false);
  }
);

test("rejects unrelated branches and incomplete or unsafe trees", async () => {
  const tree = git(["mktree"]);
  const foreign = git(["commit-tree", tree, "-m", "foreign"]);
  git(["update-ref", "refs/heads/main", foreign]);
  await expect(store.test()).rejects.toThrow();
  git(["update-ref", `refs/heads/${branch}`, foreign]);
  await expect(store.fetch()).rejects.toThrow();
  const local = await store.commit([], null, "offline");
  await expect(store.push(local)).rejects.toThrow();
  git(["update-ref", "-d", `refs/heads/${branch}`]);
  git(["update-ref", "-d", "refs/heads/main"]);
  const valid = await store.commit(entries, null, "valid");
  await store.push(valid);
  const listing = git(["ls-tree", valid]).split("\n");
  const malformed = git(["hash-object", "-w", "--stdin"], "{invalid");
  const unknown = git(
    ["hash-object", "-w", "--stdin"],
    git(["show", `${valid}:manifest.json`]).replace('"version": 1', '"version": 2') + "\n"
  );
  for (const rows of [
    listing.map((row) => (row.includes("memory-") ? row.replace(/[a-f0-9]{40}/, malformed) : row)),
    listing.map((row) =>
      row.includes("manifest.json") ? row.replace(/[a-f0-9]{40}/, unknown) : row
    ),
    listing.slice(0, 1),
    [...listing, listing[1]!.replace(/^100644/, "120000").replace(/\t.*/, "\tlink")],
    listing.map((row) => row.replace("memory-", "prompt-")),
  ]) {
    const bad = git(["mktree"], rows.join("\n") + "\n");
    git(["update-ref", `refs/heads/${branch}`, git(["commit-tree", bad, "-m", "broken"])]);
    await expect(store.fetch()).rejects.toThrow();
  }
}, 30_000);

test("rejects command, credential, path and revision injection", async () => {
  for (const url of [
    "--upload-pack=bad",
    "ext::bad",
    "file:///tmp/git",
    "../vault",
    "http://example.org/repo",
    "https://user:secret@example.org/a",
    "https://example.org/a?token=x",
    "ssh://-oProxyCommand=x/repo",
    "git@example.org:../repo",
  ])
    expect(() => new GitStore(cache, url, branch)).toThrow();
  for (const ref of ["-x", "a:b", "../x", "x.lock", "a\nb"])
    expect(() => new GitStore(cache, remote, ref)).toThrow();
  await expect(store.read("HEAD")).rejects.toThrow();
  await expect(store.commit([], "--help", "bad")).rejects.toThrow();
  await expect(store.commit([...entries, ...entries], null, "duplicate")).rejects.toThrow();
  await expect(new GitStore(cache, root, branch).test()).rejects.toThrow();
  await expect(new GitStore(remote, remote, branch).test()).rejects.toThrow();
});

test("disables local transport hooks and rejects command-bearing config", async () => {
  const hook = join(remote, "hooks", "pre-receive");
  mkdirSync(join(remote, "hooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\ntouch executed\nexit 1\n", { mode: 0o755 });
  const sha = await store.commit([], null, "safe");
  expect(await store.push(sha)).toBe(true);
  expect(existsSync(join(remote, "executed"))).toBe(false);
  git(["config", "uploadpack.packObjectsHook", "bad"]);
  await expect(store.test()).rejects.toThrow();
});
