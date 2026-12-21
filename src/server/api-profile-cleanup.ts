import { log } from "../shared/logger.js";
import { type UserProfileData } from "../profile/user-profile/types.js";
import { sortProfileItems } from "../shared/utils/profile.js";
import { toPublicProfileData } from "../profile/user-profile/profile-utils.js";
import { type ApiResponse } from "./api-common.js";

// Temporary storage for pending AI cleanup results (userId → result)
const pendingCleanups = new Map<
  string,
  {
    cleaned: UserProfileData;
    oldProfileData: UserProfileData;
    diff: any;
    allMerged: Array<{ ids: string[]; result: string }>;
    allRemovedIds: string[];
    includeIds?: string[];
    profileVersion: number;
    expiresAt: number;
  }
>();

export async function handleAICleanup(
  userId?: string,
  includeIds?: string[],
  profileVersion?: number,
  directory?: string
): Promise<ApiResponse<any>> {
  try {
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { getTags } = await import("../memory/tags.js");
    const { aiCleanupProfile, aiCleanupProfileFromIndexed, filterProfileForCleanup } =
      await import("../profile/user-profile/ai-cleanup.js");

    let targetUserId = userId;
    if (!targetUserId) {
      const tags = getTags(process.cwd());
      targetUserId = tags.user.userEmail || "unknown";
    }

    const profile = await userProfileManager.getActiveProfile(targetUserId);
    if (!profile) {
      return { success: false, error: "No profile found to clean up" };
    }
    if (profileVersion !== undefined && profile.version !== profileVersion) {
      return { success: false, error: "Profile changed. Reload it before running AI cleanup." };
    }

    const profileData: UserProfileData = JSON.parse(profile.profileData);
    profileData.preferences = sortProfileItems(profileData.preferences as any[], "confidence");
    profileData.patterns = sortProfileItems(profileData.patterns as any[], "frequency");
    profileData.workflows = sortProfileItems(profileData.workflows as any[], "frequency");

    let indexed;
    let result;
    const scopedIds = includeIds && includeIds.length > 0 ? includeIds : undefined;
    if (scopedIds) {
      indexed = filterProfileForCleanup(profileData, scopedIds);
      result = await aiCleanupProfileFromIndexed(indexed, directory);
    } else {
      result = await aiCleanupProfile(profileData, directory);
    }

    pendingCleanups.set(targetUserId, {
      cleaned: result.cleaned,
      oldProfileData: profileData,
      diff: result.diff,
      allMerged: result.diff?.merged || [],
      allRemovedIds: (result.diff?.removed || []).map((r: any) => r.id),
      includeIds: scopedIds,
      profileVersion: profile.version,
      expiresAt: Date.now() + 30 * 60 * 1000,
    });

    return {
      success: true,
      data: {
        // Strip embeddings only on the HTTP response; pendingCleanups keeps
        // full vectors for apply/merge.
        old: toPublicProfileData(profileData),
        new: toPublicProfileData(result.cleaned),
        changes: result.diff,
      },
    };
  } catch (error) {
    log("handleAICleanup: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

/**
 * Merge an AI-cleanup result into a full profile.
 * When includeIds is set, only scoped items are mutated; everything else is preserved.
 */
export function mergeCleanupIntoProfile(args: {
  currentProfile: UserProfileData;
  oldProfileData: UserProfileData;
  cleanedData: UserProfileData;
  includeIds?: string[];
  acceptedMerged?: string[][];
  acceptedRemoved?: string[];
  allMerged?: Array<{ ids: string[]; result: string }>;
  allRemovedIds?: string[];
  /** True when the client sent acceptance arrays (even if empty = reject all). */
  explicitAcceptance?: boolean;
}): UserProfileData {
  const {
    currentProfile,
    oldProfileData,
    cleanedData,
    includeIds,
    acceptedMerged = [],
    acceptedRemoved = [],
    allMerged = [],
    allRemovedIds = [],
    explicitAcceptance = false,
  } = args;

  // Start from cleaned data, then restore any rejected removals/merges.
  const scopedResult: UserProfileData = {
    preferences: [...cleanedData.preferences],
    patterns: [...cleanedData.patterns],
    workflows: [...cleanedData.workflows],
  };

  if (explicitAcceptance) {
    for (const id of acceptedRemoved) {
      removeItemFromProfile(scopedResult, oldProfileData, id);
    }

    for (const ids of acceptedMerged) {
      for (let i = 1; i < ids.length; i++) {
        removeItemFromProfile(scopedResult, oldProfileData, ids[i] ?? "");
      }
    }

    const acceptedTargetIds = new Set(acceptedMerged.map((g) => g[0]));
    for (const merge of allMerged) {
      const groupIds = merge.ids;
      if (groupIds.length <= 1) continue;
      if (acceptedTargetIds.has(groupIds[0])) continue;
      removeOneByDescription(scopedResult, merge.result, itemTypeFromId(groupIds[0] ?? ""));
      for (const id of groupIds) {
        if (id) pushItemFromProfile(scopedResult, oldProfileData, id);
      }
    }

    const acceptedRemovedSet = new Set(acceptedRemoved);
    for (const removedId of allRemovedIds) {
      if (acceptedRemovedSet.has(removedId)) continue;
      pushItemFromProfile(scopedResult, oldProfileData, removedId);
    }
  }

  // Full-profile cleanup: cleaned (+ acceptance) replaces the whole profile.
  if (!includeIds || includeIds.length === 0) {
    return scopedResult;
  }

  // Partial selection: mutate only the analyzed scope inside the current full profile.
  const result: UserProfileData = {
    preferences: [...currentProfile.preferences],
    patterns: [...currentProfile.patterns],
    workflows: [...currentProfile.workflows],
  };

  for (const id of includeIds) {
    removeItemFromProfile(result, oldProfileData, id);
  }

  result.preferences.push(...scopedResult.preferences);
  result.patterns.push(...scopedResult.patterns);
  result.workflows.push(...scopedResult.workflows);

  return result;
}

function pushItemFromProfile(target: UserProfileData, source: UserProfileData, id: string): void {
  const srcItem = findItemById(source, id);
  if (!srcItem) return;
  const { id: _id, ...rest } = srcItem as any;
  if (id.startsWith("pref_")) target.preferences.push(rest);
  else if (id.startsWith("pat_")) target.patterns.push(rest);
  else if (id.startsWith("wf_")) target.workflows.push(rest);
}

export async function handleApplyCleanup(userId?: string, body?: any): Promise<ApiResponse<any>> {
  try {
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { getTags } = await import("../memory/tags.js");

    let targetUserId = userId;
    if (!targetUserId) {
      const tags = getTags(process.cwd());
      targetUserId = tags.user.userEmail || "unknown";
    }

    const pending = pendingCleanups.get(targetUserId);
    if (!pending) {
      return { success: false, error: "No pending cleanup found. Run AI cleanup first." };
    }

    if (Date.now() > pending.expiresAt) {
      pendingCleanups.delete(targetUserId);
      return { success: false, error: "Cleanup session expired. Run AI cleanup again." };
    }

    const profile = await userProfileManager.getActiveProfile(targetUserId);
    if (!profile) {
      return { success: false, error: "Profile not found" };
    }
    if (profile.version !== pending.profileVersion) {
      pendingCleanups.delete(targetUserId);
      return { success: false, error: "Profile changed. Run AI cleanup again." };
    }

    const cleanedData = body?.profile || pending.cleaned;
    const acceptedMerged: string[][] = Array.isArray(body?.acceptedMerged)
      ? body.acceptedMerged
      : [];
    const acceptedRemoved: string[] = Array.isArray(body?.acceptedRemoved)
      ? body.acceptedRemoved
      : [];
    const explicitAcceptance =
      Array.isArray(body?.acceptedMerged) || Array.isArray(body?.acceptedRemoved);
    const existingData: UserProfileData = JSON.parse(profile.profileData);

    const result = mergeCleanupIntoProfile({
      currentProfile: existingData,
      oldProfileData: pending.oldProfileData,
      cleanedData,
      includeIds: pending.includeIds,
      acceptedMerged,
      acceptedRemoved,
      allMerged: pending.allMerged,
      allRemovedIds: pending.allRemovedIds,
      explicitAcceptance,
    });

    const partial = (pending.includeIds && pending.includeIds.length > 0) || explicitAcceptance;

    const success = await userProfileManager.updateProfile(
      profile.id,
      result,
      0,
      partial ? "AI cleanup applied (partial)" : "AI cleanup applied"
    );

    if (!success) {
      return { success: false, error: "Profile was modified by another session. Please retry." };
    }

    pendingCleanups.delete(targetUserId);

    return {
      success: true,
      data: {
        message: partial ? "Partial cleanup applied" : "Cleanup applied successfully",
        version: profile.version + 1,
      },
    };
  } catch (error) {
    log("handleApplyCleanup: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

function itemTypeFromId(id: string): string {
  if (id.startsWith("pref_")) return "preferences";
  if (id.startsWith("pat_")) return "patterns";
  return "workflows";
}
function findItemById(profile: UserProfileData, id: string): any | null {
  if (typeof id !== "string" || !id.includes("_")) return null;
  const parts = id.split("_");
  const prefix = parts[0];
  const idx = parseInt(parts[1] || "", 10);
  if (isNaN(idx)) return null;

  if (prefix === "pref") return profile.preferences[idx] || null;
  if (prefix === "pat") return profile.patterns[idx] || null;
  if (prefix === "wf") return profile.workflows[idx] || null;

  return null;
}
function removeItemFromProfile(
  target: UserProfileData,
  source: UserProfileData,
  id: string
): boolean {
  const sourceItem = findItemById(source, id);
  if (!sourceItem) return false;
  const itemType = itemTypeFromId(id) as keyof Pick<
    UserProfileData,
    "preferences" | "patterns" | "workflows"
  >;
  const items = target[itemType] as any[];
  const sourceKey = profileItemIdentityKey(sourceItem);
  const index = items.findIndex((item) => profileItemIdentityKey(item) === sourceKey);
  if (index < 0) return false;
  items.splice(index, 1);
  return true;
}
function profileItemIdentityKey(item: any): string {
  return JSON.stringify({
    category: item.category ?? null,
    description: item.description ?? null,
    steps: Array.isArray(item.steps) ? item.steps : null,
  });
}
function removeOneByDescription(profile: UserProfileData, desc: string, itemType: string): boolean {
  const items = profile[
    itemType as keyof Pick<UserProfileData, "preferences" | "patterns" | "workflows">
  ] as any[];
  const index = items.findIndex((item) => item.description === desc);
  if (index < 0) return false;
  items.splice(index, 1);
  return true;
}

export async function handleUpdateProfileItem(body?: any): Promise<ApiResponse<any>> {
  try {
    const { userProfileManager } = await import("../profile/user-profile/user-profile-manager.js");
    const { getTags } = await import("../memory/tags.js");

    const tags = getTags(process.cwd());
    const userId = tags.user.userEmail || "unknown";
    if (!userId) return { success: false, error: "Unable to resolve user identity" };

    const profile = await userProfileManager.getActiveProfile(userId);
    if (!profile) return { success: false, error: "No profile found" };

    const { type, index, action, category, description, steps } = body || {};
    if (!type || index === undefined || !action) {
      return { success: false, error: "type, index, and action are required" };
    }
    if (!["preferences", "patterns", "workflows"].includes(type)) {
      return { success: false, error: "type must be preferences, patterns, or workflows" };
    }
    if (!["edit", "delete"].includes(action)) {
      return { success: false, error: "action must be edit or delete" };
    }

    const profileData: UserProfileData = JSON.parse(profile.profileData);
    const items: any[] = (profileData as any)[type] || [];
    // Re-sort to match handleGetUserProfile's display order
    const metric = type === "preferences" ? "confidence" : "frequency";
    const sorted = sortProfileItems(items as any[], metric);

    if (index < 0 || index >= sorted.length) {
      return { success: false, error: "index out of range" };
    }

    if (action === "delete") {
      sorted.splice(index, 1);
    } else {
      const item = sorted[index];
      if (!item) return { success: false, error: "Item not found" };
      if (category !== undefined && type !== "workflows") item.category = category;
      if (description !== undefined && description !== item.description) {
        item.description = description;
        item.centroid = undefined;
        item.anchor = undefined;
      }
      if (steps !== undefined && Array.isArray(steps) && type === "workflows") item.steps = steps;
    }

    (profileData as any)[type] = sorted;

    const changeSummary =
      action === "delete"
        ? `Deleted ${type.slice(0, -1)} at index ${index}`
        : `Edited ${type.slice(0, -1)} at index ${index}`;

    const success = await userProfileManager.updateProfile(
      profile.id,
      profileData,
      0,
      changeSummary
    );
    if (!success)
      return { success: false, error: "Profile was modified by another session. Please retry." };

    return {
      success: true,
      data: { message: `${action} successful`, version: profile.version + 1 },
    };
  } catch (error) {
    log("handleUpdateProfileItem: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
