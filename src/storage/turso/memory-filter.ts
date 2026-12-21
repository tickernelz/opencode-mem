import type { MemoryListFilters } from "./types.js";

/** Active (non-trashed) rows. Legacy DBs without deleted_at treat NULL as active. */
export const ACTIVE_MEMORY_SQL = `(deleted_at IS NULL)`;
export const ACTIVE_MEMORY_ALIAS_SQL = `(m.deleted_at IS NULL)`;

export function memoryFilter(containerTag: string, filters: MemoryListFilters = {}) {
  const conditions = [ACTIVE_MEMORY_ALIAS_SQL];
  const args: Array<string | number> = [];
  if (containerTag !== "") {
    conditions.push("m.container_tag = ?");
    args.push(containerTag);
  }
  if (filters.excludePinned) conditions.push("COALESCE(m.is_pinned, 0) = 0");
  if (filters.excludeSessionId !== undefined) {
    // Indexed session_id only (schema v2+ backfill). Null/empty stays eligible.
    conditions.push("NULLIF(m.session_id, '') IS NOT ?");
    args.push(filters.excludeSessionId);
  }
  if (filters.createdAfter !== undefined) {
    conditions.push("m.created_at > ?");
    args.push(filters.createdAfter);
  }
  return { sql: conditions.join(" AND "), args };
}

export function parseMetadata(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "string") return undefined;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
