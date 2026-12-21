export type Entry = {
  kind: "memory" | "profile" | "skill" | "prompt";
  id: string;
  data: Record<string, unknown>;
};
export type Snapshot = { version: 1; entries: Entry[] };
export type Inventory = Map<string, Entry>;
export const keyOf = (entry: Entry) => `${entry.kind}:${entry.id}`;
export function index(entries: Entry[]): Inventory {
  const result = new Map<string, Entry>();
  for (const e of entries) {
    const key = keyOf(e);
    if (result.has(key)) throw new Error("Duplicate backup identity");
    result.set(key, e);
  }
  return result;
}
export function sorted(entries: Inventory) {
  return [...entries.keys()].sort().map((key) => entries.get(key)!);
}
