import type { MemPluginInput } from "../host/mem-host.js";
import { getTags } from "../memory/tags.js";
import { log } from "../shared/logger.js";
import { CONFIG } from "../config.js";
import { userPromptManager } from "./user-prompt/user-prompt-manager.js";
import { userProfileManager } from "./user-profile/user-profile-manager.js";
import { sortProfileItems } from "../shared/utils/profile.js";
import type { UserProfileData } from "./user-profile/types.js";
import { tryAcquireProfileLearningLock } from "./user-profile/learning-lock.js";

import {
  buildUserAnalysisContext,
  resolveProfileLanguageName,
} from "./profile-analysis-prompts.js";
import { analyzeUserProfile, buildLearningPaths } from "./profile-analysis.js";

export { resolveProfileLanguageName };
export {
  USER_PROFILE_LLM_CONFIDENCE_MAX,
  createUserProfileAnalysisSchema,
  createUserProfileToolSchema,
} from "./profile-analysis-schema.js";

let isLearningRunning = false;

export function shouldRunAutomaticProfileCleanup(
  previousPromptCount: number,
  addedPromptCount: number,
  interval: number = CONFIG.userProfileAutoCleanupInterval
): boolean {
  if (!CONFIG.userProfileAutoCleanupEnabled || !Number.isInteger(interval) || interval <= 0) {
    return false;
  }
  return (
    Math.floor(previousPromptCount / interval) <
    Math.floor((previousPromptCount + addedPromptCount) / interval)
  );
}

async function runAutomaticProfileCleanup(userId: string, directory: string): Promise<void> {
  try {
    const profile = await userProfileManager.getActiveProfile(userId);
    if (!profile) return;
    const profileData: UserProfileData = JSON.parse(profile.profileData);
    const itemCount =
      profileData.preferences.length + profileData.patterns.length + profileData.workflows.length;
    if (itemCount < 2) return;

    const { aiCleanupProfile } = await import("./user-profile/ai-cleanup.js");
    const result = await aiCleanupProfile(profileData, directory);
    if (result.diff.merged.length === 0 && result.diff.removed.length === 0) return;

    const updated = await userProfileManager.updateProfile(
      profile.id,
      result.cleaned,
      0,
      `Automatic AI cleanup: ${result.diff.merged.length} merged, ${result.diff.removed.length} removed`
    );
    log("user-profile-learning: automatic cleanup complete", {
      userId,
      updated,
      merged: result.diff.merged.length,
      removed: result.diff.removed.length,
    });
  } catch (error) {
    log("user-profile-learning: automatic cleanup failed", { userId, error: String(error) });
  }
}

export async function performUserProfileLearning(
  ctx: MemPluginInput,
  directory: string
): Promise<void> {
  if (isLearningRunning) return;
  if (!CONFIG.autoCaptureProviderStatus || !CONFIG.autoCaptureProviderStatus.ready) {
    log("user-profile-learning: skipped (provider not ready)", {
      issues: CONFIG.autoCaptureProviderStatus?.issues ?? ["status undefined"],
    });
    return;
  }

  // Set before the first await so a same-process re-entry bounces off the flag
  // instead of queueing behind this run and running a second analysis.
  //
  // `isLearningRunning` only guards re-entry inside one process. Prompt selection
  // is a plain SELECT and the batch is marked only after the LLM responds, so
  // without cross-process exclusion two instances sharing this storage would
  // analyze the same prompts and the slower writer would clobber the faster
  // one's profile update. Contention skips this round; the next idle retries.
  isLearningRunning = true;
  let releaseLearningLock: (() => Promise<void> | void) | null = null;
  try {
    releaseLearningLock = await tryAcquireProfileLearningLock(directory);
    if (!releaseLearningLock) {
      log("user-profile-learning: skipped (another process holds the learning lock)");
      return;
    }

    const count = await userPromptManager.countUnanalyzedForUserLearning();
    const threshold = CONFIG.userProfileAnalysisInterval;

    log("user-profile-learning: check", { count, threshold });

    if (count < threshold) {
      return;
    }

    const prompts = await userPromptManager.getPromptsForUserLearning(threshold);

    if (prompts.length === 0) {
      return;
    }

    const tags = getTags(directory);
    const userId = tags.user.userEmail || "unknown";

    let existingProfile = await userProfileManager.getActiveProfile(userId);
    const analysisStartTime = Date.now();

    let validationPrompt: string | undefined;
    let validationPrefKeys: string[] | undefined;
    if (existingProfile && CONFIG.userProfileValidationEnabled) {
      const profileData: UserProfileData = JSON.parse(existingProfile.profileData);
      const { data: decayed } = userProfileManager.decayInMemory(profileData);

      for (const arr of [decayed.preferences, decayed.patterns, decayed.workflows] as any[][]) {
        for (const item of arr) {
          if (item.pendingValidation && (item.lastSeen || 0) < analysisStartTime) {
            item.pendingValidation = false;
            item.alpha = (item.alpha || 1) + 1;
            userProfileManager.syncConfidence(item);
          }
        }
      }

      existingProfile = { ...existingProfile, profileData: JSON.stringify(decayed) };

      const topPrefs = (
        sortProfileItems(decayed.preferences as any[], "confidence") as any[]
      ).slice(0, 5);
      const topPats = (sortProfileItems(decayed.patterns as any[], "frequency") as any[]).slice(
        0,
        3
      );
      const hasValidator = topPrefs.length >= 5;
      if (hasValidator) {
        const allValidated = [...topPrefs, ...topPats];
        validationPrefKeys = allValidated.map(
          (p: any) => `${p.category || "_"}||${(p.description || "").substring(0, 30)}`
        );
        log("user-profile-learning: validation enabled", {
          topPrefs: topPrefs.map(
            (p: any) => `[${p.category}] ${(p.description || "").substring(0, 30)}`
          ),
          topPats: topPats.map(
            (p: any) => `[${p.category}] ${(p.description || "").substring(0, 30)}`
          ),
        });
        validationPrompt = `## Task 3: Validate Existing Profile Entries

CRITICAL: Complete Tasks 1-2 (new observations) FIRST. This task is separate — only check whether the entries below still match recent behavior. Do NOT let these descriptions influence your new observations.

${allValidated.map((p: any, i: number) => `${i}. [${p.category || "_"}] ${(p.description || "").substring(0, 30)} (conf: ${Math.round((p.confidence || 0) * 100) / 100})`).join("\n")}

For each entry above, judge whether recent prompts confirm or contradict it. Output:
{"validations": [{"index": 0, "verdict": "confirmed|contradicted|no_evidence|inaccurate|oversimplified", "reason": "one sentence"}]}

Rules:
- confirmed: recent prompts show clear evidence
- contradicted: recent prompts show the user has changed
- inaccurate: the description is directionally wrong (opposite behavior seen)
- oversimplified: the description is too vague, missing important nuance
- no_evidence: recent prompts don't address this topic
- Only mark contradicted if there is explicit evidence the user's behavior has changed`;
      } else {
        log("user-profile-learning: validation skipped", {
          prefCount: topPrefs.length,
          reason: "needs ≥ 5 preferences",
        });
      }
    } else if (existingProfile) {
      const profileData: UserProfileData = JSON.parse(existingProfile.profileData);
      const { data: decayed } = userProfileManager.decayInMemory(profileData);

      for (const arr of [decayed.preferences, decayed.patterns, decayed.workflows] as any[][]) {
        for (const item of arr) {
          if (item.pendingValidation && (item.lastSeen || 0) < analysisStartTime) {
            item.pendingValidation = false;
            item.alpha = (item.alpha || 1) + 1;
            userProfileManager.syncConfidence(item);
          }
        }
      }

      existingProfile = { ...existingProfile, profileData: JSON.stringify(decayed) };
    }

    const context = buildUserAnalysisContext(prompts, existingProfile, validationPrompt);
    const langName = await resolveProfileLanguageName(prompts);

    const analysisResult = await analyzeUserProfile(context, existingProfile, langName, directory);

    log("user-profile-learning: analyze done", { hasResult: !!analysisResult });

    if (!analysisResult) {
      await userPromptManager.markMultipleAsUserLearningCaptured(prompts.map((p) => p.id));
      if (prompts.length >= 10 && existingProfile) {
        buildLearningPaths(prompts, existingProfile.id, directory).catch(() => {});
      }
      return;
    }

    const { raw: llmResult, merged: initialMerged } = analysisResult;
    let cleanupPreviousPromptCount = 0;

    if (existingProfile) {
      let updatedProfileData = initialMerged!;
      const MAX_RETRIES = 2;
      let retries = 0;
      let success = false;

      while (!success && retries <= MAX_RETRIES) {
        if (retries > 0) {
          existingProfile = await userProfileManager.getActiveProfile(userId);
          if (!existingProfile) break;
          const retryProfileData: UserProfileData = JSON.parse(existingProfile.profileData);
          const { data: decayedRetry } = userProfileManager.decayInMemory(retryProfileData);
          existingProfile = { ...existingProfile, profileData: JSON.stringify(decayedRetry) };
          updatedProfileData = await userProfileManager.mergeProfileData(
            decayedRetry,
            llmResult,
            undefined,
            existingProfile.id,
            directory
          );
          log("user-profile-learning: retry merge", {
            retry: retries,
            profileId: existingProfile.id,
          });
        }
        cleanupPreviousPromptCount = existingProfile.totalPromptsAnalyzed;

        let changeSummary = generateChangeSummary(
          JSON.parse(existingProfile.profileData),
          updatedProfileData
        );

        const validationSummary = await applyValidations(
          updatedProfileData,
          llmResult,
          existingProfile.id,
          directory,
          validationPrefKeys
        );
        if (validationSummary) {
          changeSummary = changeSummary + "; " + validationSummary;
        }

        success = await userProfileManager.updateProfile(
          existingProfile.id,
          updatedProfileData,
          prompts.length,
          changeSummary
        );
        if (!success) {
          log("User profile update conflict, retrying", {
            profileId: existingProfile.id,
            userId,
            retry: retries,
          });
        }
        retries++;
      }

      if (!success) {
        // Mark the batch anyway so the same prompts are not retried forever
        // (token burn + repeated toasts on every subsequent idle).
        log("User profile update conflict: exhausted retries", {
          profileId: existingProfile?.id,
          userId,
        });
        await userPromptManager.markMultipleAsUserLearningCaptured(prompts.map((p) => p.id));
        return;
      }

      await userPromptManager.markMultipleAsUserLearningCaptured(prompts.map((p) => p.id));
    } else {
      await userProfileManager.createProfile(
        userId,
        tags.user.displayName || "Unknown",
        tags.user.userName || "unknown",
        tags.user.userEmail || "unknown",
        llmResult,
        prompts.length
      );
      await userPromptManager.markMultipleAsUserLearningCaptured(prompts.map((p) => p.id));
    }

    if (shouldRunAutomaticProfileCleanup(cleanupPreviousPromptCount, prompts.length)) {
      await runAutomaticProfileCleanup(userId, directory);
    }

    if (CONFIG.showUserProfileToasts) {
      await ctx.client?.tui
        .showToast({
          body: {
            title: "User Profile Updated",
            message: `Analyzed ${prompts.length} of ${count} pending prompts and updated your profile`,
            variant: "success",
            duration: 3000,
          },
        })
        .catch(() => {});
    }
  } catch (error) {
    // Guard against corrupt stored profileData (JSON.parse throws) and any other
    // fault: this runs fire-and-forget from the idle timer, so an uncaught rejection
    // would surface as an unhandled promise rejection. The caller (src/index.ts idle
    // timer) already wraps this call in its own try/catch, and issue #265 requires
    // provider errors to propagate instead of being masked, so rethrow after logging.
    log("user-profile-learning: aborted", { error: String(error) });
    throw error;
  } finally {
    // Release only when the lock was actually acquired (contention return,
    // acquisition failure, and any throw before acquisition all leave it null).
    // The flag resets in a nested finally so it stays raised while the release
    // await is in flight — otherwise a same-process re-entry could slip in and
    // find the cross-process lock already gone — and it still resets when the
    // release itself rejects.
    try {
      await releaseLearningLock?.();
    } finally {
      isLearningRunning = false;
    }
  }
}

function generateChangeSummary(oldProfile: UserProfileData, newProfile: UserProfileData): string {
  const changes: string[] = [];

  const prefDiff = newProfile.preferences.length - oldProfile.preferences.length;
  if (prefDiff > 0) changes.push(`+${prefDiff} preferences`);

  const patternDiff = newProfile.patterns.length - oldProfile.patterns.length;
  if (patternDiff > 0) changes.push(`+${patternDiff} patterns`);

  const workflowDiff = newProfile.workflows.length - oldProfile.workflows.length;
  if (workflowDiff > 0) changes.push(`+${workflowDiff} workflows`);

  return changes.length > 0 ? changes.join(", ") : "Profile refinement";
}

async function applyValidations(
  profileData: UserProfileData,
  llmResult: UserProfileData,
  profileId: string,
  directory: string,
  prefKeys?: string[]
): Promise<string | null> {
  const validations = (llmResult as any).validations as
    | Array<{
        index: number;
        verdict: string;
        reason: string;
      }>
    | undefined;
  if (!validations?.length || !prefKeys?.length) return null;

  const allItems = [...profileData.preferences, ...profileData.patterns];
  const results: string[] = [];
  let confirmed = 0;
  let contradicted = 0;
  let inaccurate = 0;
  let oversimplified = 0;

  for (const v of validations) {
    const key = prefKeys[v.index];
    if (!key) continue;
    const item = allItems.find(
      (i) => `${i.category || "_"}||${(i.description || "").substring(0, 30)}` === key
    );
    if (!item) {
      log("user-profile-learning: validation match failed", { index: v.index, key });
      continue;
    }

    if (v.verdict === "confirmed") {
      item.alpha = (item.alpha || 1) + 0.5;
      userProfileManager.syncConfidence(item);
      confirmed++;
      results.push(`confirmed [${v.index}] ${v.reason}`);
    } else if (v.verdict === "contradicted") {
      const oldAlpha = item.alpha || 1;
      item.alpha = oldAlpha * 0.75;
      item.beta = (item.beta || 1) + oldAlpha * 0.25;
      userProfileManager.syncConfidence(item);
      contradicted++;
      results.push(`contradicted [${v.index}] ${v.reason}`);
    } else if (v.verdict === "inaccurate") {
      const oldAlpha = item.alpha || 1;
      item.alpha = oldAlpha * 0.6;
      item.beta = (item.beta || 1) + oldAlpha * 0.4;
      userProfileManager.syncConfidence(item);
      inaccurate++;
      results.push(`inaccurate [${v.index}] ${v.reason}`);
    } else if (v.verdict === "oversimplified") {
      const oldAlpha = item.alpha || 1;
      item.alpha = oldAlpha * 0.85;
      item.beta = (item.beta || 1) + oldAlpha * 0.15;
      userProfileManager.syncConfidence(item);
      oversimplified++;
      results.push(`oversimplified [${v.index}] ${v.reason}`);
      const evidence = (item as any).evidence;
      if (Array.isArray(evidence) && evidence.length >= 3) {
        const itemType = profileData.preferences.includes(item) ? "preference" : "pattern";
        // Await so the in-place description/centroid mutation completes before the
        // caller serializes updatedProfileData — otherwise the evolved description is
        // included or lost nondeterministically. Failures stay non-fatal.
        try {
          await userProfileManager.evolveAndUpdate(item, itemType, profileId, directory);
        } catch {
          // description evolution is best-effort
        }
      }
    } else {
      results.push(`no_evidence [${v.index}] ${v.reason}`);
    }
  }

  if (results.length > 0) {
    log("user-profile-learning: validation results", { validated: results });
  }
  if (confirmed === 0 && contradicted === 0 && inaccurate === 0 && oversimplified === 0)
    return null;

  return `validated: ${confirmed} confirmed, ${contradicted} contradicted, ${inaccurate} inaccurate, ${oversimplified} oversimplified`;
}
