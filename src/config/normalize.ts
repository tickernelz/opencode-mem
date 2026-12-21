import { DREAMING_RELATED_THRESHOLD } from "../memory/dreaming-defaults.js";
import { getDefaultInjectionMarkers } from "../capture/injected-prompt-filter.js";
import { log } from "../shared/logger.js";

export function normalizeMemoryBackend(value: unknown): "database" | "markdown" {
  if (value === "markdown") return "markdown";
  return "database";
}

export function normalizeAutoCaptureMaxContextBytes(value: number): number {
  if (!Number.isInteger(value) || value < 16384 || value > 16 * 1024 * 1024) {
    throw new Error(`Invalid autoCaptureMaxContextBytes config: ${value}`);
  }
  return value;
}

export type AutoCaptureProviderOrder = "opencode-first" | "external-first";

/** Invalid / unset values fall back to the historical default (opencode-first). */
export function normalizeAutoCaptureProviderOrder(value: unknown): AutoCaptureProviderOrder {
  return value === "external-first" ? "external-first" : "opencode-first";
}

export function normalizeAutoCleanupRetentionDays(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid autoCleanupRetentionDays config: ${value}`);
  }
  return value;
}

/**
 * Blank/whitespace-only opencodeVariant values are treated as unset so the
 * prompt bodies never carry an empty `variant` key.
 */
export function normalizeOpencodeVariant(value: string | undefined): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : undefined;
}

export function normalizeChatMessageRecall(value: unknown): "relevant" | "both" {
  if (value === "both" || value === "relevant") return value;
  if (value === "recent") {
    log(
      'chatMessage.recall "recent" was removed in 3.0; using "relevant". ' +
        'Update your config to "relevant" or "both".'
    );
  } else if (value !== undefined) {
    log(`unknown chatMessage.recall value ${JSON.stringify(value)}; using "relevant".`);
  }
  return "relevant";
}

export function normalizeChatMessageRecallScope(
  value: unknown
): "project" | "all-projects" | "default" {
  if (value === "project" || value === "all-projects" || value === "default") return value;
  return "default";
}

export function normalizeDreamingIntervalHours(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 24;
  }
  return Math.max(1, Math.trunc(value));
}

export function normalizeDreamingMaxGroupsPerRun(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 5;
  }
  return Math.max(1, Math.trunc(value));
}

export function normalizeDreamingTrashRetentionDays(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return 30;
  }
  return value;
}

export function normalizeSimilarityUnitInterval(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function normalizeOptionalSimilarityThreshold(
  value: unknown,
  fallback: number | undefined
): number | undefined {
  let numeric = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return fallback;
    numeric = Number(trimmed);
  }
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) {
    return fallback;
  }
  if (numeric < 0) return 0;
  if (numeric > 1) return 1;
  return numeric;
}

export function normalizeUpdateOnCaptureMaxCandidates(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 5;
  }
  return Math.max(1, Math.min(20, Math.trunc(value)));
}

export function normalizeDreamingRelatedThreshold(value: unknown): number {
  return normalizeSimilarityUnitInterval(value, DREAMING_RELATED_THRESHOLD);
}

/**
 * User-supplied markers extend the built-in set rather than replacing it, so
 * adding one marker cannot silently disable protection against all the others.
 */
export function normalizeInjectionMarkers(value: string[] | undefined): string[] {
  const defaults = getDefaultInjectionMarkers();
  if (value === undefined) return [...defaults];
  if (!Array.isArray(value)) {
    throw new Error(`Invalid chatMessage.injectionMarkers config: expected an array`);
  }

  const merged = [...defaults];
  for (const marker of value) {
    if (typeof marker !== "string") {
      throw new Error(
        `Invalid chatMessage.injectionMarkers entry: expected a string, got ${typeof marker}`
      );
    }
    const trimmed = marker.trim();
    if (!trimmed) continue;
    if (!merged.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
      merged.push(trimmed);
    }
  }
  return merged;
}
