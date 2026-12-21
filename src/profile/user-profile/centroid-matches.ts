import { log } from "../../shared/logger.js";
import { cosineSimilarityNumbers, l2Normalize } from "../../shared/utils/math.js";
import {
  ensureArray,
  initItem,
  lazyMigrateAlpha,
  mergeConfirmedMatch,
  syncConfidence,
} from "./profile-items.js";

const CENTROID_EMA_WEIGHT = 0.85;
const CENTROID_EMA_WEIGHT_COMPLEMENT = 0.15;

export function updateCentroid(centroid: number[], newEmb: Float32Array): number[] {
  const newEmbArr = Array.from(newEmb);
  return l2Normalize(
    centroid.map(
      (v, i) => CENTROID_EMA_WEIGHT * v + CENTROID_EMA_WEIGHT_COMPLEMENT * (newEmbArr[i] ?? 0)
    )
  );
}

interface Match<T> {
  existing: T[];
  newItem: T;
  itemType: string;
  newEmb: Float32Array;
  top1Idx: number;
  top1Score: number;
  driftThreshold: number;
}

export function mergeStrongMatch<T extends { category?: string; description: string }>({
  existing,
  newItem,
  itemType,
  newEmb,
  top1Idx,
  top1Score,
  driftThreshold,
  top1SameCat,
  sameCatStrong,
}: Match<T> & { top1SameCat: boolean; sameCatStrong: number }) {
  let matchCount = 0;
  const existingItem = existing[top1Idx]!;
  const oldFreq = (existingItem as any).frequency || 1;
  const centroid = (existingItem as any).centroid as number[];
  const anchor = (existingItem as any).anchor as number[];

  const updatedCentroid = updateCentroid(centroid, newEmb);

  let driftBelowCount = ((existingItem as any).driftBelowCount as number) || 0;
  if (anchor && anchor.length === updatedCentroid.length) {
    const driftScore = cosineSimilarityNumbers(updatedCentroid, anchor);
    if (driftScore < driftThreshold) {
      driftBelowCount++;
    } else {
      driftBelowCount = 0;
    }
  }

  if (driftBelowCount >= 2) {
    const driftCentroid = Array.from(newEmb);
    const driftAnchor = driftCentroid;
    const frozenItem = { ...existingItem };
    (frozenItem as any).centroid = centroid;
    (frozenItem as any).driftBelowCount = driftBelowCount;
    existing[top1Idx] = frozenItem as T;
    existing.push(initItem(newItem, itemType, driftCentroid, driftAnchor) as T);

    log("profile drift fuse: frozen existing, new item created", {
      type: itemType,
      idx: top1Idx,
      driftBelowCount,
      driftScore: anchor
        ? Math.round(cosineSimilarityNumbers(updatedCentroid, anchor) * 100) / 100
        : null,
    });
    return null;
  }
  const combined = mergeConfirmedMatch(existingItem, newItem, itemType, top1SameCat) as T;
  (combined as any).centroid = updatedCentroid;
  (combined as any).anchor = anchor;
  (combined as any).driftBelowCount = driftBelowCount;
  (combined as any).weakHitCount = 0;
  (combined as any).lastWeakHitAt = null;

  if (
    top1Score > 0.9 &&
    top1SameCat &&
    newItem.description.length < (existingItem as any).description?.length
  ) {
    (combined as any).description = newItem.description;
  }

  existing[top1Idx] = combined;
  matchCount++;

  if (top1SameCat) {
    const mergeIndices: number[] = [];
    for (let j = 0; j < existing.length; j++) {
      if (j === top1Idx) continue;
      const other = existing[j];
      if (!other || other.category !== existingItem.category) continue;
      const otherCentroid = (other as any).centroid as number[] | undefined;
      if (!otherCentroid) continue;
      const crossScore = cosineSimilarityNumbers(Array.from(newEmb), otherCentroid);
      if (crossScore >= sameCatStrong) {
        mergeIndices.push(j);
        lazyMigrateAlpha(combined as any);
        lazyMigrateAlpha(other as any);
        (combined as any).alpha += (other as any).alpha || 1;
        (combined as any).beta = ((combined as any).beta || 1) + ((other as any).beta || 1);
        const oldFreq = (combined as any).frequency || 1;
        (combined as any).frequency += (other as any).frequency || 1;
        (combined as any).evidence = [
          ...new Set([
            ...ensureArray((combined as any).evidence),
            ...ensureArray((other as any).evidence),
          ]),
        ].slice(0, 10);
        const combinedCentroid = (combined as any).centroid as number[];
        const w1 = oldFreq / (oldFreq + ((other as any).frequency || 1));
        const w2 = ((other as any).frequency || 1) / (oldFreq + ((other as any).frequency || 1));
        const mergedCentroid = l2Normalize(
          combinedCentroid.map((v, i) => w1 * v + w2 * (otherCentroid[i] ?? 0))
        );
        (combined as any).centroid = mergedCentroid;
        syncConfidence(combined as any);
        matchCount++;
        log("profile matched: cross-validation merge", {
          type: itemType,
          idx: top1Idx,
          mergedIdx: j,
          cat: other.category,
          crossScore: Math.round(crossScore * 100) / 100,
          mergedAlpha: Math.round((combined as any).alpha),
          combinedFreq: (combined as any).frequency,
        });
      }
    }
    for (let i = mergeIndices.length - 1; i >= 0; i--) {
      existing.splice(mergeIndices[i]!, 1);
    }
  }

  const driftInfo =
    anchor && anchor.length === updatedCentroid.length
      ? {
          driftScore: Math.round(cosineSimilarityNumbers(updatedCentroid, anchor) * 100) / 100,
          driftBelowCount,
        }
      : {};

  log("profile matched: embedding strong", {
    type: itemType,
    idx: top1Idx,
    cat: existingItem.category,
    score: Math.round(top1Score * 100) / 100,
    sameCat: top1SameCat,
    frequency: `${oldFreq}→${(combined as any).frequency || "?"}`,
    ...driftInfo,
  });

  return { combined, matchCount };
}

export function mergeSameCategoryWeakMatch<T extends { category?: string; description: string }>({
  existing,
  newItem,
  itemType,
  newEmb,
  top1Idx,
  top1Score,
  driftThreshold,
}: Match<T>) {
  const existingItem = existing[top1Idx]!;
  const existingDriftBelow = ((existingItem as any).driftBelowCount as number) || 0;
  const centroid = (existingItem as any).centroid as number[];
  const anchor = (existingItem as any).anchor as number[];
  const updatedCentroid = updateCentroid(centroid, newEmb);

  let driftBelowCount = existingDriftBelow;
  if (anchor && anchor.length === updatedCentroid.length) {
    const driftScore = cosineSimilarityNumbers(updatedCentroid, anchor);
    if (driftScore < driftThreshold) {
      driftBelowCount = existingDriftBelow + 1;
    } else {
      driftBelowCount = 0;
    }
  }

  if (driftBelowCount >= 2) {
    const driftCentroid = Array.from(newEmb);
    const driftAnchor = driftCentroid;
    const frozenItem = { ...existingItem };
    (frozenItem as any).centroid = centroid;
    (frozenItem as any).driftBelowCount = driftBelowCount;
    existing[top1Idx] = frozenItem as T;
    existing.push(initItem(newItem, itemType, driftCentroid, driftAnchor) as T);

    log("profile drift fuse: forced merge path, frozen existing", {
      type: itemType,
      idx: top1Idx,
      driftBelowCount,
      driftScore: anchor
        ? Math.round(cosineSimilarityNumbers(updatedCentroid, anchor) * 100) / 100
        : null,
    });
    return null;
  }
  const combined = { ...existingItem };
  (combined as any).alpha = ((existingItem as any).alpha || 1) + top1Score * 1.0;
  (combined as any).frequency = ((existingItem as any).frequency || 1) + 1;
  (combined as any).evidence = [
    ...new Set([
      (newItem as any).description || newItem.description,
      ...ensureArray((newItem as any).evidence),
      ...ensureArray((existingItem as any as any).evidence),
    ]),
  ].slice(0, 10);
  (combined as any).weakAlpha = 1;
  (combined as any).weakBeta = 1;
  (combined as any).weakHitCount = 0;
  (combined as any).lastWeakHitAt = null;
  (combined as any).lastMatchTime = Date.now();
  (combined as any).centroid = updatedCentroid;
  (combined as any).anchor = anchor;
  (combined as any).driftBelowCount = driftBelowCount;
  syncConfidence(combined as any);

  existing[top1Idx] = combined;

  const driftInfo =
    anchor && anchor.length === updatedCentroid.length
      ? {
          driftScore: Math.round(cosineSimilarityNumbers(updatedCentroid, anchor) * 100) / 100,
          driftBelowCount,
        }
      : {};

  log("profile matched: same-cat forced merge", {
    type: itemType,
    idx: top1Idx,
    cat: existingItem.category,
    score: Math.round(top1Score * 100) / 100,
    confidence: `${Math.round(((existingItem as any).confidence || 0) * 100) / 100}→${Math.round((combined as any).confidence * 100) / 100}`,
    frequency: `${(existingItem as any).frequency || 1}→${(combined as any).frequency || "?"}`,
    ...driftInfo,
  });

  return { combined, matchCount: 1 };
}
