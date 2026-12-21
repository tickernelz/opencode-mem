import { CONFIG } from "../../config.js";
import { EmbeddingService } from "../../embedding/embedding.js";
import { log } from "../../shared/logger.js";
import { cosineSimilarityNumbers } from "../../shared/utils/math.js";
import { type ColdBufferStore, COLD_BUFFER_DEFAULT_KEY } from "./cold-buffer-store.js";
import {
  combineThree,
  initItem,
  isMilestone,
  lazyMigrateAlpha,
  mergeConfirmedMatch,
  minEvidenceForEvolve,
  normalizeDescription,
  syncConfidence,
} from "./profile-items.js";
import {
  mergeStrongMatch,
  mergeSameCategoryWeakMatch,
  updateCentroid,
} from "./centroid-matches.js";
import type { evolveAndUpdate } from "./profile-evolution.js";

/**
 * Gamma sampler (Marsaglia-Tsang 2000).
 * Used by sampleBeta for Thompson Sampling weak-hit upgrades.
 */
function sampleGamma(shape: number): number {
  if (shape < 1) {
    const u = Math.random();
    return sampleGamma(shape + 1) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    let x: number, v: number;
    do {
      x = randn();
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = Math.random();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
function randn(): number {
  let u = 0,
    v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}
function sampleBeta(alpha: number, beta: number): number {
  const x = sampleGamma(alpha);
  const y = sampleGamma(beta);
  return x / (x + y);
}

export async function mergeItems<T extends { category?: string; description: string }>(
  buffers: ColdBufferStore,
  evolve: typeof evolveAndUpdate,
  existing: T[],
  incoming: T[],
  itemType: "preference" | "pattern" | "workflow",
  embedService?: EmbeddingService,
  profileId?: string,
  directory?: string
): Promise<T[]> {
  const embed = embedService ?? EmbeddingService.getInstance();
  const useEmbedding = embed.isWarmedUp;
  const minDescLen = CONFIG.userProfileEmbeddingMinDescriptionLength;
  const sameCatStrong = CONFIG.userProfileEmbeddingThresholdSameCat;
  const sameCatWeak = CONFIG.userProfileEmbeddingThresholdSameCatWeak;
  const crossCatStrong = CONFIG.userProfileEmbeddingThresholdCrossCat;
  const crossCatWeak = CONFIG.userProfileEmbeddingThresholdCrossCatWeak;
  const driftThreshold = CONFIG.userProfileCentroidDriftThreshold;

  if (!useEmbedding) {
    log("profile embedding skipped: model not warmed up");
  }

  for (const item of existing) {
    lazyMigrateAlpha(item as any);
    if ((item as any).lastSeen === undefined)
      (item as any).lastSeen = (item as any).lastUpdated || Date.now();
    if ((item as any).evidence === undefined) (item as any).evidence = [];

    if (useEmbedding && item.description.length >= minDescLen && !(item as any).centroid) {
      try {
        const emb = await embed.embed(normalizeDescription(item.description), {
          task: "document",
        });
        const arr = Array.from(emb);
        (item as any).centroid = arr;
        (item as any).anchor = arr;
        log("profile centroid migrated", { desc: item.description.substring(0, 30) });
      } catch (e) {
        log("profile centroid migration failed", {
          desc: item.description.substring(0, 30),
          error: String(e),
        });
      }
    }
  }

  let matchCount = 0;
  let newCount = 0;
  // Scope the cold buffer to this profile so we only drain items observed for the
  // same user (see COLD_BUFFER_DEFAULT_KEY for the unattributed case).
  const coldBuffer = buffers.getColdBuffer(profileId);
  if (useEmbedding && (coldBuffer as any)[itemType + "s"].length > 0) {
    const buffered = [...(coldBuffer as any)[itemType + "s"]];
    (coldBuffer as any)[itemType + "s"] = [];
    buffers.saveColdBuffers();
    log("profile cold start: draining buffer", {
      type: itemType,
      profileId: profileId || COLD_BUFFER_DEFAULT_KEY,
      bufferSize: buffered.length,
    });
    incoming = [...buffered, ...incoming];
  }
  log("profile merge start", {
    type: itemType,
    existingCount: existing.length,
    incomingCount: incoming.length,
    embeddingReady: useEmbedding,
  });

  for (const newItem of incoming) {
    const exactIdx = existing.findIndex(
      (e) => e.category === newItem.category && e.description === newItem.description
    );

    if (exactIdx >= 0) {
      const oldFreq = (existing[exactIdx] as any).frequency || 1;
      existing[exactIdx] = mergeConfirmedMatch(existing[exactIdx], newItem, itemType, true);
      matchCount++;
      log("profile matched: exact", {
        type: itemType,
        idx: exactIdx,
        cat: newItem.category,
        frequency: `${oldFreq}→${(existing[exactIdx] as any).frequency || "?"}`,
      });
      continue;
    }

    if (useEmbedding && newItem.description.length >= minDescLen) {
      let top1Score = 0;
      let top1Idx = -1;
      let top1SameCat = false;
      let top1Band: "strong" | "weak" | null = null;
      let top2Score = 0;
      let top2Idx = -1;
      let top2SameCat = false;
      let top2Band: "strong" | "weak" | null = null;

      const newEmb = await embed.embed(normalizeDescription(newItem.description), {
        task: "document",
      });

      for (let i = 0; i < existing.length; i++) {
        const existingItem = existing[i];
        if (!existingItem) continue;

        const centroid = (existingItem as any).centroid as number[] | undefined;
        if (!centroid) continue;

        const score = cosineSimilarityNumbers(Array.from(newEmb), centroid);
        const sameCat = existingItem.category === newItem.category;

        const strongThreshold = sameCat ? sameCatStrong : crossCatStrong;
        const weakThreshold = sameCat ? sameCatWeak : crossCatWeak;

        let band: "strong" | "weak";
        if (score >= strongThreshold) {
          band = "strong";
        } else if (score >= weakThreshold) {
          band = "weak";
        } else {
          continue;
        }

        if (score > top1Score) {
          top2Score = top1Score;
          top2Idx = top1Idx;
          top2SameCat = top1SameCat;
          top2Band = top1Band;
          top1Score = score;
          top1Idx = i;
          top1SameCat = sameCat;
          top1Band = band;
        } else if (score > top2Score) {
          top2Score = score;
          top2Idx = i;
          top2SameCat = sameCat;
          top2Band = band;
        }
      }

      if (
        top1Idx >= 0 &&
        top1Band === "strong" &&
        top2Idx >= 0 &&
        top2Band === "strong" &&
        top1SameCat &&
        top2SameCat
      ) {
        const item1 = existing[top1Idx]!;
        const item2 = existing[top2Idx]!;
        const newEmbArr = Array.from(newEmb);
        const threeWayResult = combineThree(item1, item2, newItem, itemType, newEmbArr, top1Score);
        existing[top1Idx] = threeWayResult as T;
        const removeIdx = top2Idx;
        existing.splice(removeIdx, 1);
        matchCount += 2;
        log("profile matched: three-way merge", {
          type: itemType,
          idx1: top1Idx,
          idx2: removeIdx,
          cat: item1.category,
          score1: Math.round(top1Score * 100) / 100,
          score2: Math.round(top2Score * 100) / 100,
          freq1: (item1 as any).frequency,
          freq2: (item2 as any).frequency,
          combinedFreq: (threeWayResult as any).frequency,
        });
        if (
          isMilestone((threeWayResult as any).frequency || 1) &&
          (threeWayResult as any).evidence?.length >= minEvidenceForEvolve(itemType)
        ) {
          await evolve(threeWayResult as any, itemType, profileId, directory);
        }
        continue;
      }

      if (top1Idx >= 0 && (top1Band === "strong" || (top1Band === "weak" && top1SameCat))) {
        const match = { existing, newItem, itemType, newEmb, top1Idx, top1Score, driftThreshold };
        const result =
          top1Band === "strong"
            ? mergeStrongMatch({ ...match, top1SameCat, sameCatStrong })
            : mergeSameCategoryWeakMatch(match);
        if (!result) {
          newCount++;
          continue;
        }
        const { combined } = result;
        matchCount += result.matchCount;
        const newFreq = (combined as any).frequency || 1;
        if (
          isMilestone(newFreq) &&
          (combined as any).evidence?.length >= minEvidenceForEvolve(itemType)
        ) {
          await evolve(combined as any, itemType, profileId, directory);
        }

        continue;
      }

      if (top1Idx >= 0 && top1Band === "weak") {
        const existingItem = existing[top1Idx]!;

        const weakAlpha = ((existingItem as any).weakAlpha || 1) + top1Score;
        const weakBeta = ((existingItem as any).weakBeta || 1) + (1 - top1Score);
        const effectiveAlpha = weakAlpha;
        const effectiveBeta = weakBeta;
        const upgraded =
          effectiveAlpha + effectiveBeta > 7
            ? effectiveAlpha / (effectiveAlpha + effectiveBeta) >= 0.45
            : sampleBeta(effectiveAlpha, effectiveBeta) >= 0.5;
        if (upgraded) {
          const oldFreq = (existingItem as any).frequency || 1;
          const centroid = (existingItem as any).centroid as number[];
          const anchor = (existingItem as any).anchor as number[];
          const updatedCentroid = updateCentroid(centroid, newEmb);

          const combined = mergeConfirmedMatch(existingItem, newItem, itemType, false) as T;
          (combined as any).centroid = updatedCentroid;
          (combined as any).anchor = anchor;
          (combined as any).alpha += 0.5;
          (combined as any).weakAlpha = 1;
          (combined as any).weakBeta = 1;
          (combined as any).driftBelowCount = (existingItem as any).driftBelowCount || 0;
          syncConfidence(combined as any);

          existing[top1Idx] = combined;
          matchCount++;
          log("profile matched: weak upgrade (thompson)", {
            type: itemType,
            idx: top1Idx,
            cat: existingItem.category,
            score: Math.round(top1Score * 100) / 100,
            weakAlpha: Math.round(weakAlpha * 100) / 100,
            weakBeta: Math.round(weakBeta * 100) / 100,
            forced: effectiveAlpha + effectiveBeta > 7,
            frequency: `${oldFreq}→${(combined as any).frequency || "?"}`,
            incomingDesc: (newItem.description || "").substring(0, 40),
          });

          const newFreq = (combined as any).frequency || 1;
          if (
            isMilestone(newFreq) &&
            (combined as any).evidence?.length >= minEvidenceForEvolve(itemType)
          ) {
            await evolve(combined as any, itemType, profileId, directory);
          }

          continue;
        }
        if (effectiveAlpha + effectiveBeta <= 7) {
          (existingItem as any).weakAlpha = effectiveAlpha;
          (existingItem as any).weakBeta = effectiveBeta;
        } else {
          (existingItem as any).weakAlpha = 1;
          (existingItem as any).weakBeta = 1;
        }
        (existingItem as any).lastSeen = Date.now();
        (existingItem as any).lastWeakHitAt = Date.now();
        log("profile weak hit (thompson)", {
          type: itemType,
          idx: top1Idx,
          cat: existingItem.category,
          score: Math.round(top1Score * 100) / 100,
          weakAlpha: Math.round(weakAlpha * 100) / 100,
          weakBeta: Math.round(weakBeta * 100) / 100,
          forcedReset: effectiveAlpha + effectiveBeta > 7,
          incomingDesc: (newItem.description || "").substring(0, 40),
        });
        continue;
      }
    }

    if (!useEmbedding && newItem.description.length >= minDescLen) {
      const isExplicit =
        (newItem as any).category === "explicit" ||
        (Array.isArray((newItem as any).evidence) &&
          (newItem as any).evidence.includes("manual-write"));
      if (!isExplicit) {
        (coldBuffer as any)[itemType + "s"].push(newItem);
        if ((coldBuffer as any)[itemType + "s"].length > 50) {
          (coldBuffer as any)[itemType + "s"].shift();
        }
        buffers.saveColdBuffers();
        log("profile cold start: buffered", {
          type: itemType,
          profileId: profileId || COLD_BUFFER_DEFAULT_KEY,
          cat: newItem.category,
          bufferSize: (coldBuffer as any)[itemType + "s"].length,
        });
        continue;
      }
    }

    let initCentroid: number[] | undefined;
    let initAnchor: number[] | undefined;
    if (useEmbedding && newItem.description.length >= minDescLen) {
      try {
        const emb = await embed.embed(normalizeDescription(newItem.description), {
          task: "document",
        });
        initCentroid = Array.from(emb);
        initAnchor = initCentroid;
      } catch {
        // keep the item without an embedding centroid
      }
    }

    existing.push(initItem(newItem, itemType, initCentroid, initAnchor) as T);
    newCount++;
    log("profile no match: appended new", {
      type: itemType,
      cat: newItem.category,
      desc: (newItem.description || "").substring(0, 40),
    });
  }

  log("profile merge done", {
    type: itemType,
    matched: matchCount,
    appended: newCount,
    existingAfter: existing.length,
  });

  return existing as T[];
}
