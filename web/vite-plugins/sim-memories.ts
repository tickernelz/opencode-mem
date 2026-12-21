export type MemoryItem = {
  id: string;
  type: "memory" | "prompt";
  content: string;
  tags?: string[];
  displayName?: string;
  projectName?: string;
  isPinned?: boolean;
  createdAt?: string;
  updatedAt?: string;
  linkedMemoryId?: string;
  linkedPromptId?: string;
  memoryType?: string;
  [key: string]: unknown;
};

export type MemoriesFile = { items: MemoryItem[] };

function memoryTime(value: unknown): number {
  if (typeof value === "string" || typeof value === "number") {
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : 0;
  }
  return 0;
}

function sortMemories(items: MemoryItem[]) {
  return [...items].sort((a, b) => {
    const pinA = a.type === "memory" && a.isPinned ? 1 : 0;
    const pinB = b.type === "memory" && b.isPinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    return memoryTime(b.createdAt) - memoryTime(a.createdAt);
  });
}

export function paginate(items: MemoryItem[], page: number, pageSize: number) {
  const sorted = sortMemories(items);
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    items: sorted.slice(start, start + pageSize),
    total,
    memoryTotal: items.filter((item) => item.type === "memory").length,
    page: safePage,
    pageSize,
    totalPages,
  };
}

export function filterItems(items: MemoryItem[], opts: { tags?: string[]; q?: string }) {
  let next = items;
  if (opts.tags?.length) {
    const needles = opts.tags.map((tag) => tag.toLowerCase());
    next = next.filter((item) =>
      needles.some(
        (tag) =>
          item.displayName?.toLowerCase() === tag ||
          item.projectName?.toLowerCase() === tag ||
          item.tags?.some((t) => t.toLowerCase() === tag)
      )
    );
  }
  if (opts.q) {
    const needle = opts.q.toLowerCase();
    next = next.filter(
      (item) =>
        item.content.toLowerCase().includes(needle) ||
        item.tags?.some((t) => t.toLowerCase().includes(needle)) ||
        item.displayName?.toLowerCase().includes(needle)
    );
  }
  return next;
}
