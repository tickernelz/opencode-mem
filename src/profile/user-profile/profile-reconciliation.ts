import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";
import { cosineSimilarityNumbers } from "../../shared/utils/math.js";
import { loadOpencodeProvider } from "../../ai/opencode-provider-loader.js";
import { bearerAuthHeader } from "../../ai/local-endpoint.js";
import { ensureArray, lazyMigrateAlpha, syncConfidence } from "./profile-items.js";

export class ProfileReconciler {
  private dedupCheckedCache: Set<string> = new Set();

  async detectConflicts(
    items: any[],
    itemType: string,
    _profileId: string,
    directory?: string
  ): Promise<void> {
    const candidates: { a: any; b: any; cos: number }[] = [];
    const limit = items.length;
    for (let i = 0; i < limit; i++) {
      for (let j = i + 1; j < limit; j++) {
        if (items[i].category !== items[j].category) continue;
        const c1 = items[i].centroid as number[] | undefined;
        const c2 = items[j].centroid as number[] | undefined;
        if (!c1 || !c2) continue;
        const cos = cosineSimilarityNumbers(c1, c2);
        if (cos >= 0.65 && cos < 0.9) {
          candidates.push({ a: items[i], b: items[j], cos });
        }
      }
    }
    if (candidates.length === 0) return;
    const maxChecks = 3;
    candidates.sort((x, y) => y.cos - x.cos);
    let checked = 0;
    const removeIndices: number[] = [];
    for (const { a, b, cos } of candidates) {
      if (checked >= maxChecks) break;
      if (removeIndices.includes(items.indexOf(a)) || removeIndices.includes(items.indexOf(b)))
        continue;
      const conflict = await this.checkConflict(a.description, b.description, directory);
      if (conflict) {
        checked++;
        const keeper = (a.frequency || 0) >= (b.frequency || 0) ? a : b;
        const removed = keeper === a ? b : a;
        lazyMigrateAlpha(keeper);
        lazyMigrateAlpha(removed);
        const oldAlpha = keeper.alpha || 1;
        keeper.alpha *= 0.75;
        keeper.beta = (keeper.beta || 1) + 0.25 * oldAlpha;
        keeper.alpha += removed.alpha || 0;
        keeper.frequency = (keeper.frequency || 0) + (removed.frequency || 0);
        keeper.evidence = [
          ...new Set([...ensureArray(keeper.evidence), ...ensureArray(removed.evidence)]),
        ].slice(0, 10);
        if (itemType === "workflow") {
          keeper.steps =
            keeper.steps?.length >= (removed.steps?.length || 0) ? keeper.steps : removed.steps;
        }
        const removedIdx = items.indexOf(removed);
        if (removedIdx >= 0) removeIndices.push(removedIdx);
        syncConfidence(keeper);
        log("profile conflict detected: resolved", {
          type: itemType,
          keeper: (keeper.description || "").substring(0, 40),
          removed: (removed.description || "").substring(0, 40),
          cos: Math.round(cos * 100) / 100,
          alphaDrop: `${Math.round(oldAlpha)}→${Math.round(keeper.alpha)}`,
        });
      }
    }
    for (let i = removeIndices.length - 1; i >= 0; i--) {
      items.splice(removeIndices[i]!, 1);
    }
  }

  private async checkSemanticDuplicate(
    descA: string,
    descB: string,
    directory?: string
  ): Promise<boolean> {
    const prompt = `Do these two descriptions refer to the same user behavior, preference, or pattern? Answer only whether they are semantically equivalent (same meaning, different wording).

A: "${descA}"
B: "${descB}"

Answer JSON only: { "duplicate": true|false, "reason": "one sentence explanation" }`;

    if (CONFIG.opencodeProvider && CONFIG.opencodeModel) {
      try {
        const { z } = await import("zod");
        const { generateStructuredOutput } = await loadOpencodeProvider();
        const { getOpenCodeClient } = await import("../../ai/profile-llm-client.js");

        let v2Client;
        try {
          v2Client = await getOpenCodeClient();
        } catch (e) {
          log("profile dedup check: native provider not connected", { error: String(e) });
        }

        if (v2Client) {
          const result: any = await Promise.race([
            generateStructuredOutput({
              client: v2Client,
              directory,
              providerID: CONFIG.opencodeProvider,
              modelID: CONFIG.opencodeModel,
              ...(CONFIG.opencodeVariant ? { variant: CONFIG.opencodeVariant } : {}),
              systemPrompt: "You are a semantic duplicate detector. Output valid JSON.",
              userPrompt: prompt,
              schema: z.object({ duplicate: z.boolean(), reason: z.string() }),
            }),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("dedup check timeout")), 30000)
            ),
          ]);
          return result.duplicate || false;
        }
      } catch (e) {
        log("profile dedup check: native provider failed", { error: String(e) });
      }
    }

    if (CONFIG.memoryModel && CONFIG.memoryApiUrl) {
      try {
        const response = await fetch(`${CONFIG.memoryApiUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...bearerAuthHeader(CONFIG.memoryApiKey),
          },
          body: JSON.stringify({
            model: CONFIG.memoryModel,
            messages: [
              {
                role: "system",
                content: "You are a semantic duplicate detector. Output valid JSON.",
              },
              { role: "user", content: prompt },
            ],
            temperature: 0,
            response_format: { type: "json_object" },
          }),
          signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) return false;
        const data: any = await response.json();
        const content = data.choices?.[0]?.message?.content;
        if (!content) return false;
        const parsed = JSON.parse(content);
        return parsed.duplicate || false;
      } catch (e) {
        log("profile dedup check: external API failed", { error: String(e) });
      }
    }

    return false;
  }

  async deduplicateItems(
    items: any[],
    itemType: string,
    profileId?: string,
    directory?: string
  ): Promise<void> {
    if (!profileId || items.length < 2) return;

    const checkedPairs = this.dedupCheckedCache;
    const maxLLMCalls = 5;
    let llmCalls = 0;
    let skippedCached = 0;

    const byCategory = new Map<string, typeof items>();
    for (const item of items) {
      const cat = item.category || "_uncategorized";
      if (!byCategory.has(cat)) byCategory.set(cat, []);
      byCategory.get(cat)!.push(item);
    }

    for (const [, group] of byCategory) {
      if (group.length < 2) continue;

      const candidates: { a: any; b: any; cos: number }[] = [];
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const c1 = group[i].centroid as number[] | undefined;
          const c2 = group[j].centroid as number[] | undefined;
          if (!c1 || !c2) continue;
          const cos = cosineSimilarityNumbers(c1, c2);
          if (cos >= 0.5) {
            candidates.push({ a: group[i], b: group[j], cos });
          }
        }
      }

      if (candidates.length === 0) continue;
      candidates.sort((x, y) => y.cos - x.cos);

      const removeIndices: number[] = [];
      let candidateIdx = 0;
      for (const { a, b, cos } of candidates) {
        candidateIdx++;
        if (llmCalls >= maxLLMCalls) {
          log("profile dedup: LLM call limit reached", {
            itemType,
            skipped: candidates.length - candidateIdx + 1,
          });
          break;
        }
        if (removeIndices.includes(items.indexOf(a)) || removeIndices.includes(items.indexOf(b)))
          continue;

        const pairKey = [a.description, b.description].sort().join("||").substring(0, 100);
        if (checkedPairs.has(pairKey)) {
          skippedCached++;
          continue;
        }

        llmCalls++;
        const isDuplicate = await this.checkSemanticDuplicate(
          a.description,
          b.description,
          directory
        );

        if (isDuplicate) {
          const keeper = (a.frequency || 0) >= (b.frequency || 0) ? a : b;
          const removed = keeper === a ? b : a;
          keeper.frequency = (keeper.frequency || 0) + (removed.frequency || 0);
          lazyMigrateAlpha(keeper);
          lazyMigrateAlpha(removed);
          keeper.alpha += removed.alpha || 0;
          keeper.beta = (keeper.beta || 1) + (removed.beta || 1);
          keeper.weakAlpha = (keeper.weakAlpha || 1) + ((removed.weakAlpha || 1) - 1);
          keeper.weakBeta = (keeper.weakBeta || 1) + ((removed.weakBeta || 1) - 1);
          keeper.lastSeen = Math.max(keeper.lastSeen || 0, removed.lastSeen || 0);
          keeper.lastMatchTime = Math.max(keeper.lastMatchTime || 0, removed.lastMatchTime || 0);
          syncConfidence(keeper);
          keeper.evidence = [
            ...new Set([...ensureArray(keeper.evidence), ...ensureArray(removed.evidence)]),
          ].slice(0, 10);
          keeper.pendingValidation = !!keeper.pendingValidation && !!removed.pendingValidation;
          if (itemType === "workflow") {
            keeper.steps =
              keeper.steps?.length >= (removed.steps?.length || 0) ? keeper.steps : removed.steps;
          }
          const removedIdx = items.indexOf(removed);
          if (removedIdx >= 0) removeIndices.push(removedIdx);
          checkedPairs.delete(pairKey);
          log("profile dedup: merged duplicate", {
            type: itemType,
            keeper: (keeper.description || "").substring(0, 40),
            removed: (removed.description || "").substring(0, 40),
            cos: Math.round(cos * 100) / 100,
            mergedFreq: keeper.frequency,
          });
        } else {
          checkedPairs.add(pairKey);
          log("profile dedup: no duplicate confirmed", {
            type: itemType,
            cos: Math.round(cos * 100) / 100,
          });
        }
      }

      for (let i = removeIndices.length - 1; i >= 0; i--) {
        items.splice(removeIndices[i]!, 1);
      }
    }

    log("profile dedup complete", {
      type: itemType,
      llmCalls,
      skippedCached,
      itemsAfter: items.length,
    });

    if (this.dedupCheckedCache.size > 1000) {
      const entries = [...this.dedupCheckedCache];
      this.dedupCheckedCache = new Set(entries.slice(500));
    }
  }

  private async checkConflict(descA: string, descB: string, directory?: string): Promise<boolean> {
    const prompt = `Are these two user preferences contradictory (opposing, incompatible)?

A: "${descA}"
B: "${descB}"

Answer JSON only: { "conflict": true|false, "reason": "one sentence explanation" }`;

    if (CONFIG.opencodeProvider && CONFIG.opencodeModel) {
      try {
        const { z } = await import("zod");
        const { generateStructuredOutput } = await loadOpencodeProvider();
        const { getOpenCodeClient } = await import("../../ai/profile-llm-client.js");

        let v2Client;
        try {
          v2Client = await getOpenCodeClient();
        } catch (e) {
          log("profile conflict check: native provider not connected", { error: String(e) });
        }

        if (v2Client) {
          const result: any = await Promise.race([
            generateStructuredOutput({
              client: v2Client,
              directory,
              providerID: CONFIG.opencodeProvider,
              modelID: CONFIG.opencodeModel,
              ...(CONFIG.opencodeVariant ? { variant: CONFIG.opencodeVariant } : {}),
              systemPrompt: "You are a preference contradiction detector. Output valid JSON.",
              userPrompt: prompt,
              schema: z.object({ conflict: z.boolean(), reason: z.string() }),
            }),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("conflict check timeout")), 30000)
            ),
          ]);
          return result.conflict || false;
        }
      } catch (e) {
        log("profile conflict check: native provider failed", { error: String(e) });
      }
    }

    if (CONFIG.memoryModel && CONFIG.memoryApiUrl) {
      try {
        const response = await fetch(`${CONFIG.memoryApiUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...bearerAuthHeader(CONFIG.memoryApiKey),
          },
          body: JSON.stringify({
            model: CONFIG.memoryModel,
            messages: [
              {
                role: "system",
                content: "You are a preference contradiction detector. Output valid JSON.",
              },
              { role: "user", content: prompt },
            ],
            temperature: 0,
            response_format: { type: "json_object" },
          }),
          signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) return false;
        const data: any = await response.json();
        const content = data.choices?.[0]?.message?.content;
        if (!content) return false;
        const parsed = (() => {
          try {
            return JSON.parse(content);
          } catch {
            const repaired = content
              .replace(
                /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])"([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g,
                '$1\\"$2'
              )
              .replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])"(?=\s*[,}\]])/g, '$1\\"');
            return JSON.parse(repaired);
          }
        })();
        return parsed.conflict || false;
      } catch (e) {
        log("profile conflict check: external API failed", { error: String(e) });
      }
    }

    return false;
  }
}
