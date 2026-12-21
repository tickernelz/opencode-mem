import { createHash } from "node:crypto";
import type { Entry } from "./types.js";
import type { NativeGit } from "./git-native.js";

const manifest = "manifest.json";
const limit = 128 * 1024 * 1024;
const corrupt = () => new Error("Unrelated or corrupt opencode-mem Git snapshot");

export function oid(value: string): string {
  if (!/^[0-9a-f]{40}$/.test(value)) throw new Error("Invalid Git SHA");
  return value;
}

function filename(entry: Entry) {
  if (
    !entry ||
    !["memory", "profile", "skill", "prompt"].includes(entry.kind) ||
    typeof entry.id !== "string" ||
    !entry.id ||
    !entry.data ||
    typeof entry.data !== "object" ||
    Array.isArray(entry.data) ||
    Object.keys(entry).length !== 3
  )
    throw corrupt();
  return `${entry.kind}-${createHash("sha256").update(JSON.stringify(entry.id)).digest("hex")}.json`;
}

function json(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n";
}
interface Snapshot {
  entries: Entry[];
  deleted: string[];
  parents: string[];
}

function entryKey(entry: Entry) {
  return `${entry.kind}:${entry.id}`;
}

function metadata(files: string[], deleted?: string[]) {
  return json({ format: "opencode-mem", version: 1, files, deleted });
}

function readDeleted(text: string, files: string[]): string[] {
  // Original v1 manifests had no deletion history.
  if (text === metadata(files)) return [];
  let deleted: unknown;
  try {
    deleted = JSON.parse(text).deleted;
  } catch {
    throw corrupt();
  }
  if (!Array.isArray(deleted) || text !== metadata(files, deleted)) throw corrupt();
  for (const [index, key] of deleted.entries()) {
    if (
      typeof key !== "string" ||
      !/^(?:memory|profile|skill|prompt):[\s\S]+$/.test(key) ||
      (index > 0 && key <= deleted[index - 1])
    )
      throw corrupt();
  }
  return deleted;
}
function data(text: string) {
  return `data ${Buffer.byteLength(text)}\n${text}\n`;
}

// Only generated paths and full object IDs appear in commands. All user
// content, including the message, is byte-framed fast-import data.
export function snapshot(
  entries: Entry[],
  parent: string | null,
  message: string,
  ref: string,
  previous: Snapshot | null
) {
  const deleted = new Set(previous?.deleted);
  for (const entry of previous?.entries ?? []) deleted.add(entryKey(entry));
  const files = new Map<string, string>();
  for (const entry of entries) {
    const name = filename(entry);
    if (files.has(name)) throw new Error("Duplicate Git entry");
    const text = json(entry);
    if (filename(JSON.parse(text)) !== name) throw corrupt();
    files.set(name, text);
    deleted.delete(entryKey(entry));
  }
  files.set(manifest, metadata([...files.keys()].sort(), [...deleted].sort()));
  if (message.includes("\0")) throw new Error("Invalid Git commit message");
  const commands = [
    `commit ${ref}\nmark :1\ncommitter opencode-mem <sync@opencode-mem.invalid> ${Math.floor(Date.now() / 1000)} +0000\n`,
    data(message),
    parent === null ? "" : `from ${oid(parent)}\n`,
    "deleteall\n",
  ];
  let bytes = 0;
  for (const [name, text] of files) {
    bytes += Buffer.byteLength(text) + 64;
    if (bytes > limit) throw new Error("Git snapshot too large");
    commands.push(`M 100644 inline ${name}\n`, data(text));
  }
  return commands.join("") + "\nget-mark :1\ndone\n";
}

export async function readSnapshot(git: NativeGit, sha: string): Promise<Snapshot> {
  const { stdout } = await git.run(["rev-list", "--parents", "-1", oid(sha), "--"]);
  const [commit, ...parents] = stdout.trim().split(" ");
  // rev-list peels annotated tags; only accept the commit itself.
  if (commit !== sha) throw corrupt();
  const tree = (await git.run(["ls-tree", "-z", sha])).stdout.split("\0");
  tree.pop();
  const files = new Map<string, string>();
  for (const line of tree) {
    const match =
      /^100644 blob ([a-f0-9]{40})\t(manifest\.json|(?:memory|profile|skill|prompt)-[a-f0-9]{64}\.json)$/.exec(
        line
      );
    if (!match || files.has(match[2]!)) throw corrupt();
    files.set(match[2]!, match[1]!);
  }
  if (!files.has(manifest)) throw corrupt();
  const batch = Buffer.from(
    (await git.run(["cat-file", "--batch"], [...files.values()].join("\n") + "\n")).stdout
  );
  const entries: Entry[] = [];
  let deleted: string[] = [];
  let offset = 0;
  for (const [name, id] of files) {
    const newline = batch.indexOf(10, offset);
    if (newline < 0) throw corrupt();
    const header = batch.toString("utf8", offset, newline);
    const size = Number(header.split(" ")[2]);
    if (header !== `${id} blob ${size}` || !Number.isSafeInteger(size) || size < 0) throw corrupt();
    const end = newline + 1 + size;
    if (batch[end] !== 10) throw corrupt();
    const text = batch.toString("utf8", newline + 1, end);
    offset = end + 1;
    if (name === manifest) {
      deleted = readDeleted(text, [...files.keys()].filter((key) => key !== manifest).sort());
    } else {
      let entry: Entry;
      try {
        entry = JSON.parse(text);
      } catch {
        throw corrupt();
      }
      if (filename(entry) !== name) throw corrupt();
      entries.push(entry);
    }
  }
  if (offset !== batch.length) throw corrupt();
  const tombstones = new Set(deleted);
  if (entries.some((entry) => tombstones.has(entryKey(entry)))) throw corrupt();
  return { entries, deleted, parents: parents.map(oid) };
}
