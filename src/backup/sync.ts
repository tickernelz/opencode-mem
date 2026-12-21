import { join } from "node:path";
import type { BackupConfig } from "../config/schema.js";
import { GitStore } from "./git.js";
import { changes, emptiesGroup, merge, type Conflict } from "./merge.js";
import { digest } from "./files.js";
import { index, sorted, type Inventory, type Entry } from "./types.js";

export type State = {
  base: string | null;
  pending: string | null;
  checkpoint?: { sha: string; hash: string; time: number };
  approved: boolean;
  lastSync: number | null;
  error: string | null;
  conflicts: Conflict[];
  keep: string[];
};
export const fresh = (): State => ({
  base: null,
  pending: null,
  approved: false,
  lastSync: null,
  error: null,
  conflicts: [],
  keep: [],
});
export type Context = {
  config: BackupConfig;
  dir: string;
  state: State;
  persist: () => void;
  checkSettings?: () => void;
  validate: (entries: Entry[]) => Inventory;
  apply: (from: Inventory, to: Inventory) => Promise<void>;
};
export function store({ config, dir }: Context) {
  const { remote, branch, sshKeyPath } = config.git;
  return new GitStore(join(dir, "git"), remote, branch, sshKeyPath);
}

export async function plan(ctx: Context, local: Inventory, git = store(ctx)) {
  const { state, config } = ctx;
  const tip = await git.fetch();
  if (state.base && (!tip || !(await git.isAncestor(state.base, tip))))
    throw new Error("Remote history was removed or rewritten; sync stopped");
  const resumeBackup =
    config.git.mode === "backup" && !!tip && !state.base && !state.approved && !state.pending;
  const base = state.base ? ctx.validate(await git.read(state.base)) : index([]);
  const remote = tip ? ctx.validate(await git.read(tip)) : index([]);
  if (
    config.git.mode === "backup" &&
    tip !== state.base &&
    tip !== state.pending &&
    (!resumeBackup || changes(remote, local).entries.length)
  )
    throw new Error(
      "Backup destination has independent history. Restore the latest matching snapshot before resuming, or use sync mode."
    );
  const deleted = new Set(tip ? await git.deleted(tip) : []);
  const result = merge(
    config,
    base,
    local,
    remote,
    deleted,
    new Set(state.conflicts.map((c) => c.key)),
    new Set(state.keep)
  );
  ctx.validate(sorted(result.outbound));
  const outgoing = changes(remote, result.outbound);
  const preview = {
    ...outgoing,
    resumeBackup,
    incoming: changes(local, result.inbound),
    conflicts: result.conflicts.length,
    token: digest([
      ctx.dir,
      resumeBackup,
      tip,
      state.base,
      sorted(local),
      sorted(result.outbound),
      result.conflicts,
    ]),
  };
  const needsReview =
    emptiesGroup(remote, result.outbound, outgoing.deletedKeys) ||
    emptiesGroup(local, result.inbound, preview.incoming.deletedKeys);
  return { ...result, tip, preview, needsReview };
}

export async function checkpoint(ctx: Context, entries: Entry[]) {
  const { state } = ctx;
  const hash = digest(entries);
  if (state.checkpoint?.hash === hash) return;
  const sha = await store(ctx).commit(entries, state.checkpoint?.sha ?? null, "Local checkpoint");
  state.checkpoint = { sha, hash, time: Date.now() };
  ctx.persist();
}
export async function synchronize(
  ctx: Context,
  local: Inventory,
  token?: string,
  scheduled = false
) {
  const { state, config } = ctx;
  const bootstrap =
    scheduled && !state.approved && config.git.autoApprove && !state.base && !state.pending;
  if (!state.approved && !token && !bootstrap)
    throw new Error("Preview and approve Git sync first");
  const git = store(ctx);
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = await plan(ctx, local, git);
    // A competing first writer can populate an empty remote between attempts.
    // Re-check the bootstrap policy against every freshly fetched tip.
    if (
      bootstrap &&
      p.tip &&
      (config.git.mode !== "sync" || local.size || p.preview.entries.length || p.conflicts.length)
    )
      throw new Error("Preview and approve Git sync first");
    if ((token || (!state.approved && !bootstrap)) && token !== p.preview.token)
      throw new Error("Sync preview expired. Preview again.");
    if (scheduled && p.needsReview)
      throw new Error("Empty local store or data group: preview deletions manually");
    ctx.checkSettings?.();
    let head = p.tip;
    if (!head || p.preview.entries.length) {
      const message = `Memory snapshot: +${p.preview.added} ~${p.preview.updated} -${p.preview.deleted}`;
      const name = config.git.deviceName;
      const label = /^[\w .-]{1,48}$/.test(name) ? ` (${name})` : "";
      head = await git.commit(sorted(p.outbound), head, message + label);
      state.pending = head;
      ctx.persist();
      ctx.checkSettings?.();
      if (!(await git.push(head))) {
        if (token) throw new Error("Remote changed. Preview again.");
        await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 200));
        continue;
      }
    }
    // Retain the old base until every guarded local write succeeds. Replaying a
    // partially applied remote delta is idempotent, including after a crash.
    ctx.checkSettings?.();
    await ctx.apply(local, p.inbound);
    state.base = head;
    state.pending = null;
    state.conflicts = p.conflicts;
    state.keep = [];
    state.approved = true;
    ctx.persist();
    return;
  }
  throw new Error("Remote changed repeatedly. Retry sync later.");
}
