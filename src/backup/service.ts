import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { CONFIG } from "../config.js";
import { BACKUP_STATE_DIR } from "../config/paths.js";
import { validateRemote } from "./git-native.js";
import { applyMemory, readMemories } from "./memories.js";
import { applyExtra, readExtras } from "./extras.js";
import { parseMemory } from "./memory-schema.js";
import { parseExtra } from "./extra-schema.js";
import { acquire, atomic, digest, history, load, read, save } from "./files.js";
import { changes, included } from "./merge.js";
import { checkpoint, fresh, plan, store, synchronize, type Context, type State } from "./sync.js";
import { index, keyOf, sorted, type Inventory, type Entry, type Snapshot } from "./types.js";

type Input = {
  action: string;
  snapshot?: Snapshot;
  revision?: string;
  keys?: string[];
  replace?: boolean;
  token?: string;
  key?: string;
  choice?: "local" | "remote" | "both";
  scheduled?: boolean;
};
function validate(entries: Entry[]) {
  if (!Array.isArray(entries)) throw new Error("Invalid snapshot");
  return index(entries.map((e) => (e?.kind === "memory" ? parseMemory(e) : parseExtra(e))));
}
function snapshot(map: Inventory): Snapshot {
  return { version: 1, entries: sorted(map) };
}
function context() {
  const config = CONFIG.backup;
  const { provider, git, include, exclude } = config;
  const source = [
    CONFIG.storagePath,
    CONFIG.memoryBackend,
    CONFIG.markdownPath,
    CONFIG.containerTagPrefix,
  ];
  const dir = join(
    BACKUP_STATE_DIR,
    digest([
      source,
      provider,
      provider === "git" ? [git.remote, git.branch, git.mode] : config.local.path,
      include,
      exclude,
    ])
  );
  const path = join(dir, "state.json");
  const state = existsSync(path) ? (read(path) as State) : fresh();
  const persist = () => atomic(path, state);
  const safety = join(BACKUP_STATE_DIR, "safety", digest(source));
  const selected = (e: Entry) => included(e, config);
  const filtered = (map: Inventory) => index(sorted(map).filter(selected));
  async function apply(from: Inventory, to: Inventory) {
    const delta = changes(from, to);
    if (!delta.entries.length) return;
    if (delta.updated || delta.deleted)
      save(safety, snapshot(filtered(from)), config.local.retentionDays, true);
    // A copy must exist before replacing its source during Keep both.
    for (const e of delta.entries.sort(
      (a, b) => Number(from.has(keyOf(a))) - Number(from.has(keyOf(b)))
    )) {
      checkSettings();
      const key = keyOf(e);
      const write = e.kind === "memory" ? applyMemory : applyExtra;
      await write(from.get(key) ?? null, to.get(key) ?? null);
    }
  }
  function checkSettings() {
    if (
      !equal(config, CONFIG.backup) ||
      !equal(source, [
        CONFIG.storagePath,
        CONFIG.memoryBackend,
        CONFIG.markdownPath,
        CONFIG.containerTagPrefix,
      ])
    )
      throw new Error("Backup settings changed. Retry.");
  }
  return {
    config,
    dir,
    state,
    persist,
    validate,
    apply,
    safety,
    filtered,
    selected,
    checkSettings,
  };
}
type Service = ReturnType<typeof context>;
async function revisions(ctx: Service) {
  const { config, state, safety } = ctx;
  const items = history(safety);
  items.push(...history(config.local.path));
  if (config.provider === "git" && config.enabled) {
    try {
      const git = store(ctx);
      if (state.checkpoint) items.push(...(await git.history(state.checkpoint.sha)));
      const tip = await git.fetch().catch((error) => {
        if (state.base) return state.base;
        throw error;
      });
      if (tip) items.push(...(await git.history(tip)));
    } catch (error) {
      // A broken remote must not hide independent local recovery points.
      if (!items.length) throw error;
    }
  }
  return items.sort((a, b) => b.time - a.time);
}
async function revision(ctx: Service, id: string) {
  if (id.startsWith("safety-")) return load(ctx.safety, id);
  if (id.startsWith("snapshot-") || ctx.config.provider === "local")
    return load(ctx.config.local.path, id);
  if (!ctx.config.enabled || !/^[0-9a-f]{40}$/.test(id)) throw new Error("Unknown Git revision");
  const git = store(ctx);
  // Already-listed revisions remain restorable if the network disappears before confirmation.
  for (const tip of [ctx.state.checkpoint?.sha, ctx.state.base]) {
    if (tip && (id === tip || (await git.isAncestor(id, tip).catch(() => false))))
      return { version: 1, entries: await git.read(id) };
  }
  if (!(await revisions(ctx)).some((r) => r.id === id)) throw new Error("Unknown Git revision");
  return { version: 1, entries: await git.read(id) };
}
async function restore(ctx: Service, local: Inventory, input: Input) {
  const source = (input.snapshot ??
    (input.revision && (await revision(ctx, input.revision)))) as Snapshot;
  if (source?.version !== 1) throw new Error("Unsupported backup version");
  const entries = ctx.filtered(validate(source.entries));
  if (input.keys && input.replace) throw new Error("Cannot replace with a partial selection");
  const target = new Map(local);
  if (input.replace) for (const [k, e] of local) if (ctx.selected(e)) target.delete(k);
  const selection = input.keys ?? [...entries.keys()];
  for (const key of selection) {
    const e = entries.get(key);
    if (!e || (local.has(key) && !ctx.selected(local.get(key)!)))
      throw new Error("Unknown or excluded entry");
    target.set(key, e);
  }
  const delta = changes(local, target);
  const token = digest([ctx.dir, sorted(local), sorted(target), selection, input.replace === true]);
  if (input.action === "restore") {
    if (input.token !== undefined && input.token !== token)
      throw new Error("Restore preview expired. Preview again.");
    await ctx.apply(local, target);
    // Explicit restoration is allowed to recreate a previously deleted ID.
    if (ctx.config.provider === "git")
      ctx.state.keep = [...new Set([...ctx.state.keep, ...selection])];
    ctx.persist();
  }
  return { ...delta, entries: sorted(entries), token };
}
function conflictToken(ctx: Context, conflict: State["conflicts"][number]) {
  return digest([ctx.dir, conflict]);
}
async function resolve(ctx: Context, local: Inventory, input: Input) {
  const conflict = ctx.state.conflicts.find((c) => c.key === input.key);
  if (
    !conflict ||
    !input.choice ||
    input.token !== conflictToken(ctx, conflict) ||
    !equal(local.get(conflict.key) ?? null, conflict.local)
  )
    throw new Error("Conflict changed. Sync again.");
  const { key, remote } = conflict;
  if (input.choice !== "local") {
    const target = new Map(local);
    if (input.choice === "both") {
      if (conflict.local?.kind !== "memory" || remote?.kind !== "memory")
        throw new Error("Both versions must be memories");
      const copy = { ...conflict.local, id: "mem_" + randomUUID() };
      target.set(keyOf(copy), copy);
    }
    if (remote) target.set(key, remote);
    else target.delete(key);
    await ctx.apply(local, target);
  } else ctx.state.keep.push(key);
  ctx.state.conflicts = ctx.state.conflicts.filter((c) => c.key !== key);
  ctx.persist();
}
function gitDestination(config: Context["config"]) {
  try {
    validateRemote(config.git.remote);
    return `${config.git.remote} · ${config.git.branch}`;
  } catch {
    return "Invalid Git destination";
  }
}
async function execute(ctx: Service, input: Input) {
  const { state, config, filtered } = ctx;
  const { enabled, provider, git, intervalMinutes, include } = config;
  const { action } = input;
  if (action === "status") {
    const { lastSync, error, conflicts, approved } = state;
    return {
      enabled,
      destination: enabled
        ? provider === "local"
          ? config.local.path
          : gitDestination(config)
        : undefined,
      provider,
      mode: git.mode,
      intervalMinutes,
      lastSync,
      failed: !!error,
      autoApprove: git.autoApprove,
      error,
      conflicts: conflicts.map((c) => ({ ...c, token: conflictToken(ctx, c) })),
      approved: provider === "local" || approved,
    };
  }
  if (action === "history") return revisions(ctx);
  if (action === "test") {
    if (!enabled || provider !== "git") throw new Error("Git backup is disabled");
    await store(ctx).test();
    return { success: true };
  }
  const memories = include.projectMemories || include.userMemories ? await readMemories() : [];
  const local = index([...memories, ...(await readExtras(include))]);
  const data = snapshot(filtered(local));
  if (action === "download") return data;
  ctx.checkSettings();
  if (action === "snapshot")
    return { success: true, revision: save(config.local.path, data, config.local.retentionDays) };
  if (action === "restore" || (action === "preview" && (input.snapshot || input.revision)))
    return restore(ctx, local, input);
  if (!enabled) throw new Error("Automatic backup is disabled");
  if (action === "resolve") {
    await resolve(ctx, local, input);
    return { success: true };
  }
  if (action === "preview" && provider === "git") return (await plan(ctx, local)).preview;
  if (action === "checkpoint" && provider === "git" && state.approved) {
    await checkpoint(ctx, data.entries);
    return { success: true };
  }
  if (action !== "sync") throw new Error("Unsupported backup operation");
  if (provider === "local") save(config.local.path, data, config.local.retentionDays);
  else {
    if (!input.scheduled && !input.token) throw new Error("Preview and approve Git sync first");
    await synchronize(ctx, local, input.token, input.scheduled);
  }
  state.lastSync = Date.now();
  state.error = null;
  ctx.persist();
  return { success: true };
}
export async function backupAction(input: unknown): Promise<unknown> {
  const request = input as Input;
  if (request.action === "status") return execute(context(), request);
  const release = acquire(BACKUP_STATE_DIR);
  try {
    const ctx = context();
    try {
      return await execute(ctx, request);
    } catch (error) {
      if (request.action === "sync" || request.action === "checkpoint") {
        ctx.state.error =
          error instanceof Error && error.message.startsWith("Empty local store")
            ? "Automatic sync paused: review deletion of an entire project or data category with memory sync."
            : "Backup failed. Check source, destination and connection, then retry.";
        ctx.persist();
      }
      throw error;
    }
  } finally {
    release();
  }
}
