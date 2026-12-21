import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { releaseTursoLock, unlinkTursoLockIfUnchanged } from "../storage/turso/operation-lock.js";
import type { Snapshot } from "./types.js";

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function atomic(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true });
  renameSync(tmp, path);
}
function readText(path: string, stat = lstatSync(path)) {
  if (!stat.isFile() || stat.size > 128 * 1024 * 1024)
    throw new Error("Invalid or oversized backup file");
  return readFileSync(path, "utf8");
}
export function read(path: string) {
  return JSON.parse(readText(path)) as unknown;
}
export function acquire(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "backup.lock");
  const id = randomUUID();
  if (existsSync(path)) {
    const stat = lstatSync(path);
    let contents: string | undefined;
    try {
      contents = readText(path, stat);
      const owner = JSON.parse(contents) as { pid: number };
      if (Number.isSafeInteger(owner.pid) && owner.pid > 0) process.kill(owner.pid, 0);
    } catch (error) {
      const stale =
        (error as NodeJS.ErrnoException).code === "ESRCH" ||
        (error instanceof SyntaxError && Date.now() - stat.mtimeMs > 60000);
      if (stale && contents !== undefined) unlinkTursoLockIfUnchanged(path, stat, contents);
    }
  }
  try {
    writeFileSync(path, JSON.stringify({ id, pid: process.pid }), { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error("Backup lock unavailable; another operation may be running");
  }
  return () => releaseTursoLock(path, id);
}
const pattern = /^(safety|snapshot)-(\d{13})-([0-9a-f]{64})\.json$/;
export function history(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((id) => {
      const m = pattern.exec(id);
      return m && lstatSync(join(dir, id)).isFile()
        ? [
            {
              id,
              time: Number(m[2]),
              message: m[1] === "safety" ? "Before local changes" : "Local backup",
            },
          ]
        : [];
    })
    .sort((a, b) => b.time - a.time);
}
export function load(dir: string, id: string) {
  const m = pattern.exec(id);
  if (!m) throw new Error("Unknown backup revision");
  const value = read(join(dir, id));
  if (digest(value) !== m[3]) throw new Error("Backup checksum mismatch");
  return value;
}
export function save(dir: string, snapshot: Snapshot, days: number, safety = false) {
  const hash = digest(snapshot);
  const previous = history(dir);
  let revision = previous[0]?.id;
  if (!revision?.endsWith(hash + ".json") || digest(load(dir, revision)) !== hash) {
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 128 * 1024 * 1024)
      throw new Error("Backup exceeds 128 MiB");
    revision = `${safety ? "safety" : "snapshot"}-${Date.now()}-${hash}.json`;
    atomic(join(dir, revision), snapshot);
  }
  for (const item of previous.slice(1))
    if (item.time < Date.now() - days * 86400000) unlinkSync(join(dir, item.id));
  return revision;
}
