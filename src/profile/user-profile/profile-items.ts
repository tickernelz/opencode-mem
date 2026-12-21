import { PROFILE_DEFAULTS } from "../constants.js";
import { CONFIG } from "../../config.js";
import type { UserProfileData } from "./types.js";
import { log } from "../../shared/logger.js";
import { l2Normalize } from "../../shared/utils/math.js";

const THREE_WAY_CENTROID_W1 = 0.45;
const THREE_WAY_CENTROID_W2 = 0.45;
const THREE_WAY_CENTROID_W3 = 0.1;

/**
 * Language-agnostic text normalization for embedding comparison.
 * Strips punctuation and collapses whitespace — the embedding model
 * handles semantic similarity naturally without word-level rules.
 */
export function normalizeDescription(text: string): string {
  return text
    .trim()
    .replace(/[，,。！？；;：:、\n\r.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Merge a new confirmed observation into an existing profile entry.
 * ONLY call for confirmed matches (exact, strong sameCat/crossCat, Thompson upgrade).
 * Do NOT call for forced merge or cross-validation — those handle fields directly.
 */
export function mergeConfirmedMatch(
  existing: any,
  newItem: any,
  itemType: string,
  sameCat: boolean
): any {
  lazyMigrateAlpha(existing);
  const evidence = [
    ...new Set([
      newItem.description,
      ...ensureArray(newItem.evidence),
      ...ensureArray(existing.evidence),
    ]),
  ].slice(0, 10);

  if (sameCat) {
    const result = {
      ...existing,
      alpha: existing.alpha + 1,
      beta: existing.beta ?? 1,
      weakAlpha: 1,
      weakBeta: 1,
      frequency: (existing.frequency || 1) + 1,
      evidence,
      lastSeen: Date.now(),
      lastMatchTime: Date.now(),
      ...(itemType === "workflow" && newItem.steps?.length ? { steps: newItem.steps } : {}),
    };
    syncConfidence(result);
    return result;
  }

  const result = {
    ...existing,
    alpha: existing.alpha + 0.5,
    beta: existing.beta ?? 1,
    weakAlpha: 1,
    weakBeta: 1,
    evidence,
    lastSeen: Date.now(),
    lastMatchTime: Date.now(),
    ...(itemType === "workflow" && newItem.steps?.length ? { steps: newItem.steps } : {}),
  };
  syncConfidence(result);
  return result;
}

export function initItem(
  newItem: any,
  itemType: string,
  centroid?: number[],
  anchor?: number[]
): any {
  const hasEvidence = Array.isArray(newItem.evidence) && newItem.evidence.length > 0;
  const item = {
    ...newItem,
    alpha: hasEvidence ? 1 : 0.3,
    beta: hasEvidence ? 1 : 1.5,
    weakAlpha: 1,
    weakBeta: 1,
    confidence: hasEvidence ? (newItem.confidence ?? 0.5) : 0.2,
    frequency: 1,
    lastSeen: Date.now(),
    lastMatchTime: Date.now(),
    firstSeen: Date.now(),
    evidence: newItem.evidence ?? [],
    weakHitCount: 0,
    driftBelowCount: 0,
    pendingValidation: true,
    centroid,
    anchor,
    ...(itemType === "workflow" && newItem.steps?.length ? { steps: newItem.steps } : {}),
  };
  syncConfidence(item);
  return item;
}

/**
 * Three-way merge: item1 + item2 + newItem → single combined entry.
 * Called when top-1 and top-2 both strongly match the same new observation
 * within the same category, confirming they describe the same behavior.
 */
export function combineThree(
  item1: any,
  item2: any,
  newItem: any,
  itemType: string,
  newEmb: number[],
  top1Score: number
): any {
  lazyMigrateAlpha(item1);
  lazyMigrateAlpha(item2);
  const freq = (item1.frequency || 1) + (item2.frequency || 1) + 1;
  const evidenceSources = [
    ...ensureArray(newItem.evidence),
    ...ensureArray(item1.evidence),
    ...ensureArray(item2.evidence),
  ];
  const evidence = [...new Set(evidenceSources)].slice(0, 10);
  const centroid = l2Normalize(
    item1.centroid.map(
      (v: number, i: number) =>
        THREE_WAY_CENTROID_W1 * v +
        THREE_WAY_CENTROID_W2 * (item2.centroid[i] ?? 0) +
        THREE_WAY_CENTROID_W3 * (newEmb[i] ?? 0)
    )
  );
  const anchor = item1.anchor;
  const newIsShorter = newItem.description.length < (item1.description?.length || Infinity);
  const description = top1Score > 0.9 && newIsShorter ? newItem.description : item1.description;
  const steps =
    itemType === "workflow" && (item1.steps || item2.steps)
      ? item1.steps?.length && item1.steps.length >= (item2.steps?.length || 0)
        ? item1.steps
        : item2.steps
      : newItem.steps;
  const result = {
    ...item1,
    description,
    frequency: freq,
    evidence,
    centroid,
    anchor,
    alpha: (item1.alpha || 1) + (item2.alpha || 1) + 1,
    beta: (item1.beta || 1) + (item2.beta || 1),
    weakAlpha: 1,
    weakBeta: 1,
    weakHitCount: 0,
    driftBelowCount: 0,
    lastSeen: Date.now(),
    lastMatchTime: Date.now(),
    ...(steps ? { steps } : {}),
  };
  syncConfidence(result);
  return result;
}

export function ensureArray(val: any): any[] {
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      log("ensureArray: failed to parse JSON string, returning []", {
        val: String(val).substring(0, 100),
        error: String(e),
      });
      return [];
    }
  }
  return Array.isArray(val) ? val : [];
}

export function isMilestone(frequency: number): boolean {
  if (frequency <= 20) return [2, 5, 10, 20].includes(frequency);
  return frequency % 20 === 0;
}

export function minEvidenceForEvolve(_itemType: string): number {
  return 4;
}

export function syncConfidence(item: any): void {
  const alpha = item.alpha ?? 1;
  const beta = item.beta ?? 1;
  const betaMean = alpha / (alpha + beta);
  const days = CONFIG.userProfileConfidenceDecayDays;
  const decayThreshold =
    (Number.isFinite(days) && days > 0 ? days : PROFILE_DEFAULTS.userProfileConfidenceDecayDays) *
    86400000;
  const freq = item.frequency || 1;
  const halfLife = decayThreshold * (1 + Math.log2(1 + freq));
  const now = Date.now();
  const age = now - (item.lastSeen ?? now);
  const ageMs = Math.max(0, age - decayThreshold);
  const timeFactor = Math.exp((-Math.LN2 * ageMs) / halfLife);
  const matchTime = item.lastMatchTime ?? item.lastSeen ?? now;
  const matchAge = (now - matchTime) / (24 * 60 * 60 * 1000);
  const trendMultiplier = 0.8 + 0.2 * Math.exp(-matchAge / 30);
  item.confidence = betaMean * Math.min(timeFactor, trendMultiplier);
}

export function lazyMigrateAlpha(item: any): void {
  const needsAlphaMigration = item.alpha === undefined || (item.alpha === 0.5 && item.beta === 1.5);
  if (needsAlphaMigration) {
    const conf = Math.max(0, Math.min(1, item.confidence ?? 1.0));
    item.alpha = conf / (1 - conf + 0.01);
    item.beta = 1;
  }
  item.weakAlpha = item.weakAlpha ?? 1;
  item.weakBeta = item.weakBeta ?? 1;
  item.lastMatchTime = item.lastMatchTime ?? item.lastSeen ?? Date.now();
  item.firstSeen = item.firstSeen ?? item.lastSeen ?? Date.now();
  if (item.pendingValidation === undefined) {
    item.pendingValidation = false;
  }
  syncConfidence(item);
}

export function decayInMemory(data: UserProfileData): {
  data: UserProfileData;
  hasChanges: boolean;
} {
  const now = Date.now();

  const prefResult = decayItems(data.preferences, now);
  const patResult = decayItems(data.patterns, now);
  const wfResult = decayItems(data.workflows, now);

  return {
    data: {
      ...data,
      preferences: prefResult.items,
      patterns: patResult.items,
      workflows: wfResult.items,
    },
    hasChanges: prefResult.hasChanges || patResult.hasChanges || wfResult.hasChanges,
  };
}

function decayItems<T extends Record<string, any>>(
  items: T[],
  now: number
): { items: T[]; hasChanges: boolean; before: number; removed: number } {
  const before = items.length;
  let hasChanges = false;

  const filtered = items.filter((item) => {
    lazyMigrateAlpha(item as any);

    if ((item as any).lastSeen === undefined) (item as any).lastSeen = now;
    if ((item as any).evidence === undefined) (item as any).evidence = [];

    const oldConf = (item as any).confidence;
    syncConfidence(item as any);
    if ((item as any).confidence !== oldConf) hasChanges = true;

    const age = now - (item.lastSeen ?? now);
    const ageDays = age / (24 * 60 * 60 * 1000);
    const staleDays = CONFIG.userProfileStaleDays ?? 2;
    const minEvidence =
      CONFIG.userProfileMinEvidenceForRetention ??
      PROFILE_DEFAULTS.userProfileMinEvidenceForRetention;
    const evidenceCount = Array.isArray((item as any).evidence) ? (item as any).evidence.length : 0;

    // Remove inactive, low-evidence items using configured retention thresholds.
    if (ageDays > staleDays && evidenceCount < minEvidence) {
      log("profile decay: removed stale", {
        cat: (item as any).category || (item as any).description?.substring(0, 30),
        evidenceCount,
        minEvidence,
        ageDays: Math.round(ageDays),
        staleDays,
      });
      hasChanges = true;
      return false;
    }

    return true;
  });

  return { items: filtered, hasChanges, before, removed: before - filtered.length };
}
