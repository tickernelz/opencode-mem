import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { log } from "../shared/logger.js";
import { type ApiResponse, type TagInfo } from "./api-common.js";

function tagInfoFromDistinctRow(t: Record<string, unknown>): TagInfo | null {
  if (!t.container_tag) return null;
  return {
    tag: String(t.container_tag),
    // Project captures store the project root as display_name, which reads as a
    // full path in the tag picker. Prefer the basename; user tags keep theirs.
    displayName: t.project_name
      ? String(t.project_name)
      : t.display_name
        ? String(t.display_name)
        : undefined,
    userName: t.user_name ? String(t.user_name) : undefined,
    userEmail: t.user_email ? String(t.user_email) : undefined,
    projectPath: t.project_path ? String(t.project_path) : undefined,
    projectName: t.project_name ? String(t.project_name) : undefined,
    gitRepoUrl: t.git_repo_url ? String(t.git_repo_url) : undefined,
  };
}

async function collectDistinctTags(
  scope: "user" | "project",
  marker: "_user_" | "_project_"
): Promise<TagInfo[]> {
  const shards = await tursoShardManager.getAllShards(scope, "");
  const tagsMap = new Map<string, TagInfo>();
  for (const shard of shards) {
    const db = await tursoConnectionManager.getConnection(shard.dbPath);
    const tags = await tursoVectorSearch.getDistinctTags(db);
    for (const t of tags) {
      const tagInfo = tagInfoFromDistinctRow(t);
      if (!tagInfo || tagsMap.has(tagInfo.tag) || !tagInfo.tag.includes(marker)) continue;
      tagsMap.set(tagInfo.tag, tagInfo);
    }
  }
  return Array.from(tagsMap.values());
}

export async function handleListTags(
  projectDirectory?: string
): Promise<ApiResponse<{ project: TagInfo[]; user: TagInfo[] }>> {
  try {
    await ensureTursoReady();
    // Tags are stored as SQLite metadata; embedding model is not needed.
    // Calling warmup() here would block on local transformer init in the worker
    // thread and hang every read API. Only handlers that compute similarity
    // (e.g. handleSearch) should warm up the embedding service.
    //
    // Return both scopes: the unfiltered explorer list and /api/v2/stats total
    // already include user + project memories, so the tag dropdown must too.
    const [project, user, labels] = await Promise.all([
      collectDistinctTags("project", "_project_"),
      collectDistinctTags("user", "_user_"),
      tursoShardManager.getTagLabels(),
    ]);
    // A new installation has no captured tags yet. Offer the host project so
    // the explorer can create the first memory without inventing a scope.
    if (projectDirectory && project.length === 0) {
      const { getProjectTagInfo } = await import("../memory/tags.js");
      const current = getProjectTagInfo(projectDirectory);
      project.push({
        tag: current.tag,
        projectName: current.projectName,
        projectPath: current.projectPath,
        displayName: current.projectName || current.displayName,
      });
    }
    // Labels live beside the memories so a rename survives later captures,
    // which would otherwise reintroduce the capture-time display_name.
    const withLabels = (tags: TagInfo[]): TagInfo[] =>
      tags.map((tag) => {
        const label = labels.get(tag.tag);
        return label ? { ...tag, displayName: label } : tag;
      });
    return { success: true, data: { project: withLabels(project), user: withLabels(user) } };
  } catch (error) {
    log("handleListTags: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

/** Container tag shape: `{prefix}_{project|user}_{16 hex}`. */
const TAG_SHAPE_RE = /^[A-Za-z0-9_-]+_(?:project|user)_[a-f0-9]{16}$/;
const MAX_TAG_LABEL_LENGTH = 120;

/**
 * Give a tag a human label. The label is stored once per tag instead of being
 * rewritten onto every memory row, so later captures cannot resurrect the
 * capture-time display_name.
 */
export async function handleSetTagLabel(
  containerTag: string,
  displayName: string
): Promise<ApiResponse<{ tag: string; displayName: string }>> {
  try {
    await ensureTursoReady();
    const tag = String(containerTag || "").trim();
    if (!TAG_SHAPE_RE.test(tag)) {
      return { success: false, error: "Invalid container tag" };
    }
    // Control characters would break the picker and the prompt-context tags.
    const label = Array.from(String(displayName || ""))
      .filter((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code >= 0x20 && code !== 0x7f;
      })
      .join("")
      .trim();
    if (!label) {
      return { success: false, error: "Label is required" };
    }
    if (label.length > MAX_TAG_LABEL_LENGTH) {
      return { success: false, error: `Label must be at most ${MAX_TAG_LABEL_LENGTH} characters` };
    }

    await tursoShardManager.setTagLabel(tag, label);
    return { success: true, data: { tag, displayName: label } };
  } catch (error) {
    log("handleSetTagLabel: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
