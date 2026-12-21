import { ensureTursoReady } from "../storage/turso/ready.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { log } from "../shared/logger.js";
import {
  type ApiResponse,
  type PaginatedResponse,
  getAllMemoryShards,
  extractScopeFromTag,
} from "./api-common.js";
import {
  type Source,
  type Key,
  memorySource,
  promptSource,
  countKeys,
  readKeys,
  linksById,
  hydrate,
} from "./timeline-store.js";

type Ref = { source: Source; id: string };
type Group = { key: Key; refs: Ref[] };

async function sourcesFor(tags: string[]) {
  const sources: Source[] = [];
  if (!tags.length) {
    for (const shard of await getAllMemoryShards()) sources.push(await memorySource(shard));
  } else {
    await ensureTursoReady();
    for (const tag of tags) {
      const { scope, hash } = extractScopeFromTag(tag);
      for (const shard of await tursoShardManager.getAllShards(scope, hash))
        sources.push(await memorySource(shard, tag));
    }
  }
  return sources;
}

// A prompt can sort far ahead of its memory. Resolve both directions before
// merging a batch, so even a page ending between the two has the right offset.
async function* groups(
  source: Source,
  memories: Source[],
  prompts: Source | undefined,
  size: number,
  start: number
) {
  for (let offset = start; ; offset += size) {
    const keys = await readKeys(source, size, offset, !!prompts);
    const ids = keys.flatMap((k) => (k.link ? [k.link] : []));
    const partners = new Map<string, string>();
    if (prompts && ids.length) {
      for (const other of source === prompts ? memories : [prompts]) {
        for (const [id, link] of await linksById(other, ids)) partners.set(id, link);
      }
    }
    for (const key of keys) {
      const refs = [{ source, id: key.id }];
      if (prompts && key.link && partners.get(key.link) === key.id) {
        // Keep a zero-width cursor for paired prompts. Skipping them here
        // would exhaust an all-paired prompt store just to prime the merge.
        if (source === prompts) refs.length = 0;
        else refs.push({ source: prompts, id: key.link });
      }
      yield { key, refs };
    }
    if (keys.length < size) return;
  }
}
function precedes(a: Group, b: Group) {
  return (
    Number(a.key.is_pinned) - Number(b.key.is_pinned) ||
    Number(a.key.created_at) - Number(b.key.created_at) ||
    a.refs.length - b.refs.length
  );
}
async function pageRefs(
  memories: Source[],
  prompts: Source | undefined,
  offset: number,
  size: number
) {
  const sources = prompts ? [...memories, prompts] : memories;
  const start = sources.length === 1 ? offset : 0;
  let skip = offset - start;
  const streams = [];
  for (const source of sources) {
    const stream = groups(source, memories, prompts, Math.max(32, size), start);
    streams.push({ stream, head: (await stream.next()).value });
  }
  const refs: Ref[] = [];
  while (refs.length < size) {
    let best;
    for (const cursor of streams) {
      if (cursor.head && (!best?.head || precedes(cursor.head, best.head) > 0)) best = cursor;
    }
    if (!best?.head) break;
    for (const ref of best.head.refs) {
      if (skip > 0) skip--;
      else if (refs.length < size) refs.push(ref);
    }
    if (refs.length < size) best.head = (await best.stream.next()).value;
  }
  return refs;
}
async function loadPage(refs: Ref[]) {
  const bySource = new Map<Source, string[]>();
  for (const { source, id } of refs) {
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source)!.push(id);
  }
  const items = new Map<string, unknown>();
  for (const [source, ids] of bySource) {
    for (const item of await hydrate(source, ids)) items.set(source.kind + item.id, item);
  }
  return refs.map(({ source, id }) => items.get(source.kind + id)).filter(Boolean);
}
export async function handleListMemories(
  tag?: string | string[],
  page = 1,
  pageSize = 20,
  includePrompts = true
): Promise<ApiResponse<PaginatedResponse<any> & { memoryTotal: number }>> {
  try {
    const tags = [
      ...new Set((Array.isArray(tag) ? tag : [tag ?? ""]).map((t) => t.trim()).filter(Boolean)),
    ];
    page = Number.isSafeInteger(page) && page > 0 ? page : 1;
    pageSize = Number.isSafeInteger(pageSize) && pageSize > 0 ? Math.min(pageSize, 500) : 20;
    const memories = await sourcesFor(tags);
    const promptDb = includePrompts ? await promptSource(tags) : undefined;
    const promptCount = promptDb ? await countKeys(promptDb) : 0;
    const prompts = promptCount ? promptDb : undefined;
    let memoryTotal = 0;
    for (const source of memories) memoryTotal += await countKeys(source);
    const total = memoryTotal + promptCount;
    const offset = (page - 1) * pageSize;
    const items =
      offset >= total ? [] : await loadPage(await pageRefs(memories, prompts, offset, pageSize));
    return {
      success: true,
      data: { items, total, memoryTotal, page, pageSize, totalPages: Math.ceil(total / pageSize) },
    };
  } catch (error) {
    log("handleListMemories: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
