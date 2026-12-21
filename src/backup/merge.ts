import { isDeepStrictEqual as equal } from "node:util";
import type { BackupConfig } from "../config/schema.js";
import type { Entry, Inventory } from "./types.js";

export function included(e: Entry, { include, exclude }: BackupConfig) {
  if (e.kind === "skill") return include.skills;
  if (e.kind === "prompt") return include.prompts;
  if (e.kind === "profile") return include.profile;
  const d = e.data;
  if (d.scope === "project" ? !include.projectMemories : !include.userMemories) return false;
  return (
    !exclude.projects.some((p) => p === d.projectId || p === d.projectName) &&
    !(d.tags as string[]).some((t) => exclude.tags.includes(t))
  );
}
export function changes(from: Inventory, to: Inventory) {
  let added = 0,
    updated = 0,
    deleted = 0;
  const entries: Entry[] = [];
  const deletedKeys: string[] = [];
  for (const [k, e] of to) {
    if (equal(from.get(k), e)) continue;
    if (from.has(k)) updated++;
    else added++;
    entries.push(e);
  }
  for (const [k, e] of from)
    if (!to.has(k)) {
      deleted++;
      deletedKeys.push(k);
      entries.push(e);
    }
  return { added, updated, deleted, deletedKeys, entries };
}
function group(entry: Entry) {
  return entry.kind === "memory"
    ? `memory:${entry.data.projectId ?? entry.data.scope}`
    : entry.kind;
}

// A missing database or project may look like an intentional bulk delete.
export function emptiesGroup(from: Inventory, to: Inventory, deletedKeys: string[]) {
  if (!deletedKeys.length) return false;
  const remaining = new Set([...to.values()].map(group));
  return deletedKeys.some((key) => !remaining.has(group(from.get(key)!)));
}

function combine(base: Entry | undefined, local: Entry | undefined, remote: Entry | undefined) {
  if (!base || !local || !remote || base.kind !== "memory") return null;
  const data: Entry["data"] = {};
  for (const field of new Set([
    ...Object.keys(base.data),
    ...Object.keys(local.data),
    ...Object.keys(remote.data),
  ])) {
    const b = base.data[field],
      l = local.data[field],
      r = remote.data[field];
    let value;
    if (equal(l, r) || equal(b, r)) value = l;
    else if (equal(b, l)) value = r;
    else if (field === "updatedAt") value = Math.max(Number(l), Number(r));
    else if (field === "tags" && Array.isArray(b) && Array.isArray(l) && Array.isArray(r)) {
      value = [...new Set([...l, ...r])]
        .filter((tag) => !b.includes(tag) || (l.includes(tag) && r.includes(tag)))
        .sort();
    } else return null;
    if (value !== undefined) data[field] = value;
  }
  return { ...base, data };
}
export type Conflict = { key: string; local: Entry | null; remote: Entry | null };
export function merge(
  config: BackupConfig,
  base: Inventory,
  local: Inventory,
  remote: Inventory,
  deleted: Set<string>,
  pending: Set<string>,
  keep: Set<string>
) {
  const outbound = new Map(remote),
    inbound = new Map(local);
  const conflicts: Conflict[] = [];
  for (const key of new Set([...base.keys(), ...local.keys(), ...remote.keys()])) {
    const b = base.get(key),
      l = local.get(key),
      r = remote.get(key);
    // Filter transitions must never be treated as deletions or overwrite excluded rows.
    if ([b, l, r].some((e) => e && !included(e, config)) || equal(l, r)) continue;
    let next: Entry | undefined | null;
    if (config.git.mode === "backup") next = l;
    else if (pending.has(key)) next = null;
    else if (!b && !r && deleted.has(key) && !keep.has(key)) next = null;
    else if (equal(b, l)) next = r;
    else if (equal(b, r)) next = l;
    else next = combine(b, l, r);
    if (next === null) {
      conflicts.push({ key, local: l ?? null, remote: r ?? null });
      continue;
    }
    if (next) {
      outbound.set(key, next);
      inbound.set(key, next);
    } else {
      outbound.delete(key);
      inbound.delete(key);
    }
  }
  return { outbound, inbound, conflicts };
}
