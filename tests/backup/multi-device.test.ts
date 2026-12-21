import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fresh, plan, store, synchronize, type Context } from "../../src/backup/sync.js";
import { index, keyOf, sorted, type Entry, type Inventory } from "../../src/backup/types.js";
import { normalizeBackup } from "../../src/config/backup.js";

let root: string, remote: string;
const timeout = 60_000;

function git(...args: string[]) {
  return execFileSync("git", ["--git-dir", remote, ...args], { encoding: "utf8" }).trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mem-sync-"));
  remote = join(root, "remote.git");
  git("init", "--bare", "-q", "--initial-branch=main");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function memory(id: string, fields: Entry["data"] = {}): Entry {
  return {
    kind: "memory",
    id,
    data: { scope: "user", content: id, tags: [], updatedAt: 1, ...fields },
  };
}

function device(name: string, ...entries: Entry[]) {
  let local: Inventory = index(entries);
  const attempts: string[] = [];
  const state = fresh();
  const ctx: Context = {
    config: normalizeBackup({
      enabled: true,
      provider: "git",
      git: { remote, mode: "sync", deviceName: name },
    }),
    dir: join(root, name),
    state,
    persist() {
      if (state.pending) attempts.push(state.pending);
    },
    validate: index,
    async apply(from, to) {
      expect(from).toEqual(local);
      local = new Map(to);
    },
  };
  return {
    ctx,
    state,
    attempts,
    put(entry: Entry) {
      local.set(keyOf(entry), entry);
    },
    remove(entry: Entry) {
      local.delete(keyOf(entry));
    },
    contents: () => sorted(local),
    plan: () => plan(ctx, local),
    async approve() {
      const { preview } = await plan(ctx, local);
      await synchronize(ctx, local, preview.token);
      expect(state.approved).toBe(true);
      attempts.length = 0;
    },
    sync: () => synchronize(ctx, local),
    scheduled: () => synchronize(ctx, local, undefined, true),
  };
}

test(
  "unattended bootstrap only initializes an empty remote or receives on an empty sync device",
  async () => {
    const first = device("first", memory("first"));
    await expect(first.scheduled()).rejects.toThrow(/approve/);
    first.ctx.config.git.autoApprove = true;
    await first.scheduled();
    expect(first.state.approved).toBe(true);
    const second = device("second");
    second.ctx.config.git.autoApprove = true;
    await second.scheduled();
    expect(second.contents()).toEqual(first.contents());
    const third = device("third", memory("third"));
    third.ctx.config.git.autoApprove = true;
    await expect(third.scheduled()).rejects.toThrow(/approve/);
    expect(third.state.approved).toBe(false);
    const replacement = device("new-writer", memory("first"));
    replacement.ctx.config.git.mode = "backup";
    replacement.ctx.config.git.autoApprove = true;
    await expect(replacement.scheduled()).rejects.toThrow(/approve/);
    expect(git("rev-parse", "main")).toBe(first.state.base!);
  },
  timeout
);

async function pair(...entries: Entry[]) {
  const a = device("a", ...entries),
    b = device("b");
  await a.approve();
  await b.approve();
  expect(b.contents()).toEqual(a.contents());
  expect(b.state.base).toBe(a.state.base);
  return { a, b };
}

test(
  "approved concurrent writers retry a non-fast-forward and converge without extra commits",
  async () => {
    const { a, b } = await pair();
    const base = a.state.base!;
    const left = memory("left"),
      right = memory("right");
    a.put(left);
    b.put(right);
    await Promise.all([a.sync(), b.sync()]);
    const [winner, retry] = a.attempts.length === 1 ? [a, b] : [b, a];
    expect(winner.attempts).toHaveLength(1);
    expect(retry.attempts).toHaveLength(2);
    const rejected = retry.attempts[0]!;
    const tip = retry.attempts[1]!;
    expect(await store(retry.ctx).isAncestor(base, rejected)).toBe(true);
    expect(await store(retry.ctx).isAncestor(rejected, tip)).toBe(false);
    expect(git("rev-list", "main").split("\n")).toEqual([tip, winner.state.base!, base]);
    await winner.sync();
    for (const d of [a, b]) {
      expect(d.contents()).toEqual([left, right]);
      expect((await d.plan()).preview).toMatchObject({
        entries: [],
        incoming: { entries: [] },
        conflicts: 0,
      });
      await d.sync();
      expect(d.state).toMatchObject({ base: tip, pending: null, conflicts: [] });
      expect(d.contents()).toEqual([left, right]);
    }
    expect(git("rev-parse", "main")).toBe(tip);
  },
  timeout
);

test(
  "same-field conflicts persist while unrelated changes flow both ways",
  async () => {
    const { a, b } = await pair(memory("shared"));
    const remoteEdit = memory("shared", { content: "A" }),
      localEdit = memory("shared", { content: "B" });
    const left = memory("left"),
      right = memory("right");
    a.put(remoteEdit);
    a.put(left);
    b.put(localEdit);
    b.put(right);
    await a.sync();
    const conflict = { key: keyOf(localEdit), local: localEdit, remote: remoteEdit };
    const p = await b.plan();
    expect(p.conflicts).toEqual([conflict]);
    expect(p.preview).toMatchObject({
      entries: [right],
      incoming: { entries: [left] },
      conflicts: 1,
    });
    await b.sync();
    const tip = b.state.base!;
    await a.sync();
    await b.sync();
    expect(a.contents()).toEqual([left, right, remoteEdit]);
    expect(b.contents()).toEqual([left, right, localEdit]);
    expect(b.state.conflicts).toEqual([conflict]);
    expect(git("rev-parse", "main")).toBe(tip);
  },
  timeout
);

test(
  "fieldwise merge combines edits, tag additions and removals, and the later timestamp",
  async () => {
    const { a, b } = await pair(memory("shared", { tags: ["keep", "remove"] }));
    a.put(memory("shared", { content: "edited", tags: ["keep", "z"], updatedAt: 4 }));
    b.put(memory("shared", { pinned: true, tags: ["a", "keep", "remove"], updatedAt: 3 }));
    await a.sync();
    const merged = memory("shared", {
      content: "edited",
      pinned: true,
      tags: ["a", "keep", "z"],
      updatedAt: 4,
    });
    expect((await b.plan()).preview).toMatchObject({
      updated: 1,
      incoming: { updated: 1 },
      conflicts: 0,
    });
    await b.sync();
    await a.sync();
    expect(a.contents()).toEqual([merged]);
    expect(b.contents()).toEqual([merged]);
  },
  timeout
);

test(
  "offline deletion survives a failed sync and conflicts only with a concurrent edit",
  async () => {
    const gone = memory("gone"),
      shared = memory("shared"),
      edited = memory("shared", { content: "changed" });
    const { a, b } = await pair(gone, shared);
    b.remove(gone);
    b.remove(shared);
    renameSync(remote, remote + ".offline");
    try {
      await expect(b.sync()).rejects.toThrow();
      expect(b.state.base).toBe(a.state.base);
      expect(b.contents()).toEqual([]);
    } finally {
      renameSync(remote + ".offline", remote);
    }
    a.put(edited);
    await a.sync();
    expect((await b.plan()).preview).toMatchObject({ deleted: 1, entries: [gone], conflicts: 1 });
    await b.sync();
    await a.sync();
    expect(a.contents()).toEqual([edited]);
    expect(b.contents()).toEqual([]);
    expect(b.state.conflicts).toEqual([{ key: keyOf(shared), local: null, remote: edited }]);
    expect(await store(a.ctx).deleted(a.state.base!)).toEqual([keyOf(gone)]);
  },
  timeout
);

test(
  "tombstones prevent resurrection on a new device until explicit keep-local resolution",
  async () => {
    const gone = memory("gone"),
      other = memory("other");
    const { a, b } = await pair(gone);
    a.remove(gone);
    await a.sync();
    b.put(other);
    await b.sync();
    expect(b.contents()).toEqual([other]);
    const c = device("c", gone);
    await c.approve();
    await c.sync();
    expect(c.state.base).toBe(b.state.base);
    expect(c.state.conflicts).toEqual([{ key: keyOf(gone), local: gone, remote: null }]);
    expect(c.contents()).toEqual([gone, other]);
    expect(await store(c.ctx).deleted(c.state.base!)).toEqual([keyOf(gone)]);
    c.state.conflicts = [];
    c.state.keep = [keyOf(gone)];
    await c.sync();
    expect(c.state.keep).toEqual([]);
    await a.sync();
    expect(a.contents()).toEqual([gone, other]);
    expect(await store(a.ctx).deleted(a.state.base!)).toEqual([]);
  },
  timeout
);

test(
  "a recovered one-way backup needs an exact match and fresh explicit approval",
  async () => {
    const shared = memory("shared");
    const original = device("original", shared),
      replacement = device("replacement");
    original.ctx.config.git.mode = replacement.ctx.config.git.mode = "backup";
    await original.approve();
    const first = original.state.base;
    await expect(replacement.plan()).rejects.toThrow(/independent history/);
    replacement.put(shared);
    const { preview } = await replacement.plan();
    expect(preview.resumeBackup).toBe(true);
    await expect(replacement.scheduled()).rejects.toThrow(/approve/);
    await replacement.approve();
    expect(replacement.state.base).toBe(first);
    expect((await replacement.plan()).preview.resumeBackup).toBe(false);
    replacement.put(memory("second"));
    await replacement.scheduled();
    expect(git("rev-parse", "main^")).toBe(first!);
    await expect(original.plan()).rejects.toThrow(/independent history/);
  },
  timeout
);

test(
  "removing the final memory of one project requires review on both devices",
  async () => {
    const item = memory("project", { scope: "project", projectId: "0123456789abcdef" });
    const { a, b } = await pair(item, memory("unrelated"));
    a.remove(item);
    const original = git("rev-parse", "main");
    await expect(a.scheduled()).rejects.toThrow(/preview deletions/);
    expect(git("rev-parse", "main")).toBe(original);
    expect((await a.plan()).preview.deletedKeys).toEqual([keyOf(item)]);
    await a.approve();
    await expect(b.scheduled()).rejects.toThrow(/preview deletions/);
    expect(b.contents()).toContainEqual(item);
    expect((await b.plan()).preview.incoming.deletedKeys).toEqual([keyOf(item)]);
    await b.approve();
    expect(b.contents()).toEqual(a.contents());
  },
  timeout
);

test(
  "turning backups off during commit cancels publication",
  async () => {
    const a = device("a", memory("initial"));
    await a.approve();
    const first = a.state.base!;
    a.put(memory("unpublished"));
    a.ctx.checkSettings = () => {
      if (a.state.pending) throw new Error("Backup settings changed");
    };
    await expect(a.scheduled()).rejects.toThrow(/settings changed/);
    expect(git("rev-parse", "main")).toBe(first);
    expect(a.state.base).toBe(first);
  },
  timeout
);

test(
  "a remote rewind stops planning and sync without advancing state or applying changes",
  async () => {
    const { a, b } = await pair(memory("first"));
    const initial = a.state.base!;
    a.put(memory("second"));
    await a.sync();
    await b.sync();
    b.put(memory("third"));
    const before = structuredClone(b.state);
    git("update-ref", "refs/heads/main", initial, a.state.base!);
    await expect(b.plan()).rejects.toThrow(/removed or rewritten/);
    await expect(b.sync()).rejects.toThrow(/removed or rewritten/);
    expect(b.state).toEqual(before);
    expect(b.contents()).toEqual([memory("first"), memory("second"), memory("third")]);
    expect(git("rev-parse", "main")).toBe(initial);
  },
  timeout
);
