import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "../config.js";
import { embeddingService } from "../embedding/embedding.js";
import { log } from "../shared/logger.js";
import { ensureTursoReady } from "../storage/turso/ready.js";
import { tursoConnectionManager } from "../storage/turso/connection-manager.js";
import { tursoShardManager } from "../storage/turso/shard-manager.js";
import { tursoVectorSearch } from "../storage/turso/vector-search.js";
import { formatTagsForEmbedding } from "../storage/turso/vector-utils.js";
import { tryAcquireDreamingLock } from "./dreaming-lock.js";
import { sanitizeMemoryContent } from "./privacy.js";
import { dreamSkillsEnabled, maybeSubmitDreamSkill } from "./dreaming-skills.js";

import {
  findNearDuplicateGroupsForDreaming,
  isDreamingCrossProjectEnabled,
  type DreamingNearDupGroup,
} from "./dreaming-groups.js";
import {
  decideDreamingAction,
  isExternalDreamingConfigured,
  isOpencodeDreamingConfigured,
} from "./dreaming-decision.js";
export * from "./dreaming-groups.js";
export { decideDreamingAction, buildMergePrompt } from "./dreaming-decision.js";
/**
 * Resolve explicit soft-delete targets for a dreaming merge/update/supersede.
 * Empty, omitted, or entirely invalid dropIds never expand to "everyone else".
 * Returns null when there is nothing safe to drop (caller must skip mutation).
 */
export function resolveDreamingDropIds(
  memberIds: Set<string>,
  keepId: string,
  dropIds: string[] | undefined
): string[] | null {
  if (!memberIds.has(keepId)) return null;
  const resolved = [...new Set((dropIds || []).filter((id) => memberIds.has(id) && id !== keepId))];
  return resolved.length > 0 ? resolved : null;
}

export interface DreamingRunResult {
  groupsConsidered: number;
  groupsMerged: number;
  groupsSkipped: number;
  groupsFailed: number;
  groupsFlagged: number;
  memoriesSoftDeleted: number;
}

interface DreamingState {
  lastRunAt: number;
}

function statePath(): string {
  return join(CONFIG.storagePath, "dreaming-state.json");
}

function readState(): DreamingState {
  try {
    const path = statePath();
    if (!existsSync(path)) return { lastRunAt: 0 };
    const raw = JSON.parse(readFileSync(path, "utf-8")) as DreamingState;
    return { lastRunAt: Number(raw.lastRunAt) || 0 };
  } catch {
    return { lastRunAt: 0 };
  }
}

function writeState(state: DreamingState): void {
  const dir = CONFIG.storagePath;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(statePath(), JSON.stringify(state), "utf-8");
}

export class DreamingService {
  private isRunning = false;

  getStatus() {
    const state = readState();
    return {
      enabled: CONFIG.dreaming.enabled,
      intervalHours: CONFIG.dreaming.intervalHours,
      maxGroupsPerRun: CONFIG.dreaming.maxGroupsPerRun,
      trashRetentionDays: CONFIG.dreaming.trashRetentionDays,
      relatedThreshold: CONFIG.dreaming.relatedThreshold,
      crossProject: CONFIG.dreaming.crossProject,
      crossProjectEffective: isDreamingCrossProjectEnabled(),
      isRunning: this.isRunning,
      lastRunAt: state.lastRunAt || null,
    };
  }

  async shouldRun(): Promise<boolean> {
    if (!CONFIG.dreaming.enabled) return false;
    if (this.isRunning) return false;
    if (!CONFIG.autoCaptureProviderStatus?.ready) return false;
    const state = readState();
    const intervalMs = CONFIG.dreaming.intervalHours * 60 * 60 * 1000;
    return Date.now() - state.lastRunAt >= intervalMs;
  }

  async maybeRun(directory?: string): Promise<DreamingRunResult | null> {
    if (!(await this.shouldRun())) return null;
    try {
      return await this.run(directory);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("another process") || message.includes("already running")) {
        log("dreaming: skipped due to lock contention", { error: message });
        return null;
      }
      if (message === "dreaming_provider_unavailable") {
        log("dreaming: skipped (provider unavailable)", { error: message });
        return null;
      }
      throw error;
    }
  }

  /** Manual or gated run. Does not re-check interval; caller uses maybeRun for that. */
  async run(directory?: string): Promise<DreamingRunResult> {
    if (this.isRunning) {
      throw new Error("Dreaming already running");
    }
    const releaseLock = tryAcquireDreamingLock();
    if (!releaseLock) {
      throw new Error("Dreaming already running in another process");
    }
    this.isRunning = true;
    const result: DreamingRunResult = {
      groupsConsidered: 0,
      groupsMerged: 0,
      groupsSkipped: 0,
      groupsFailed: 0,
      groupsFlagged: 0,
      memoriesSoftDeleted: 0,
    };

    try {
      await ensureTursoReady();
      const groups = await findNearDuplicateGroupsForDreaming();
      const batch = groups.slice(0, CONFIG.dreaming.maxGroupsPerRun);
      result.groupsConsidered = batch.length;

      if (batch.length === 0) {
        writeState({ lastRunAt: Date.now() });
        return result;
      }

      if (!isOpencodeDreamingConfigured() && !isExternalDreamingConfigured()) {
        log("dreaming: skipped (no opencode or external structured-output provider)");
        throw new Error("dreaming_provider_unavailable");
      }

      let abortedForProvider = false;

      for (const group of batch) {
        try {
          const allowSkill = dreamSkillsEnabled();
          const decision = await decideDreamingAction(group, directory, allowSkill);

          const memberIds = new Set([
            group.representative.id,
            ...group.duplicates.map((d) => d.id),
          ]);

          if (decision.action === "keep") {
            result.groupsSkipped++;
            continue;
          }

          if (decision.action === "flag") {
            const flagged = await this.applyFlag(group, decision.reason);
            if (flagged) result.groupsFlagged++;
            else result.groupsSkipped++;
            continue;
          }

          if (
            (decision.action !== "merge" &&
              decision.action !== "update" &&
              decision.action !== "supersede") ||
            !decision.content?.trim()
          ) {
            result.groupsSkipped++;
            continue;
          }

          const keepId = decision.keepId ?? "";
          const content = sanitizeMemoryContent(decision.content).trim();
          // Never invent drop targets: empty/omitted/invalid dropIds skip the group
          // instead of soft-deleting every peer (issue #530).
          const finalDrop = resolveDreamingDropIds(memberIds, keepId, decision.dropIds);

          if (!finalDrop || !content) {
            result.groupsSkipped++;
            continue;
          }

          const metaKey = decision.action === "supersede" ? "supersededBy" : "mergedInto";
          // Always preserve the keep row's own container_tag (critical for
          // cross-project groups where keepId may not be the representative).
          const outcome = await this.applyDreamingAction(
            keepId,
            content,
            finalDrop,
            metaKey,
            decision.action
          );
          if (outcome.applied) {
            result.groupsMerged++;
            result.memoriesSoftDeleted += outcome.softDeleted;
            if (allowSkill) await maybeSubmitDreamSkill(decision.skill, group, content);
          } else {
            result.groupsSkipped++;
          }
        } catch (error) {
          result.groupsFailed++;
          const errMsg = error instanceof Error ? error.message : String(error);
          log("dreaming: group failed", {
            error: errMsg,
            opencode: CONFIG.opencodeProvider
              ? `${CONFIG.opencodeProvider}/${CONFIG.opencodeModel}${CONFIG.opencodeVariant ? ` variant=${CONFIG.opencodeVariant}` : ""}`
              : null,
            external:
              CONFIG.memoryModel && CONFIG.memoryApiUrl
                ? `${CONFIG.memoryProvider}/${CONFIG.memoryModel}`
                : null,
          });
          // Auth / provider outages will fail every remaining group the same way.
          if (/ProviderRequestError|API_KEY is not set|401|Unauthorized/i.test(errMsg)) {
            const processed =
              result.groupsMerged +
              result.groupsSkipped +
              result.groupsFlagged +
              result.groupsFailed;
            const remaining = Math.max(0, result.groupsConsidered - processed);
            result.groupsFailed += remaining;
            abortedForProvider = true;
            log("dreaming: aborting remaining groups after provider failure", { remaining });
            break;
          }
        }
      }

      const onlyFailures =
        result.groupsConsidered > 0 &&
        result.groupsMerged === 0 &&
        result.groupsFlagged === 0 &&
        result.groupsSkipped === 0 &&
        result.groupsFailed > 0 &&
        (abortedForProvider || result.groupsFailed === result.groupsConsidered);
      if (onlyFailures) {
        // Do not advance the schedule when nothing could be processed.
        log("dreaming: run complete with only failures; not advancing lastRunAt", result);
      } else {
        writeState({ lastRunAt: Date.now() });
        log("dreaming: run complete", result);
      }
      return result;
    } finally {
      this.isRunning = false;
      releaseLock();
    }
  }

  private async applyFlag(group: DreamingNearDupGroup, reason?: string): Promise<boolean> {
    const ids = [group.representative.id, ...group.duplicates.map((d) => d.id)];
    const shards = [
      ...(await tursoShardManager.getAllShards("user", "")),
      ...(await tursoShardManager.getAllShards("project", "")),
    ];
    let any = false;
    for (const id of ids) {
      for (const shard of shards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const row = await tursoVectorSearch.getMemoryById(db, id);
        if (!row) continue;
        if (Number(row.is_pinned ?? 0) === 1) break;
        const ok = await tursoVectorSearch.patchMemoryMetadata(
          db,
          id,
          {
            contradictionWith: ids.filter((other) => other !== id),
            contradictionReason: reason || "Unresolved contradiction during dreaming",
            contradictionFlaggedAt: Date.now(),
          },
          { preservePinned: true }
        );
        if (ok) any = true;
        break;
      }
    }
    return any;
  }

  private async applyDreamingAction(
    keepId: string,
    content: string,
    dropIds: string[],
    dropMetaKey: "mergedInto" | "supersededBy",
    action: "merge" | "update" | "supersede"
  ): Promise<{ applied: boolean; softDeleted: number }> {
    const shards = [
      ...(await tursoShardManager.getAllShards("user", "")),
      ...(await tursoShardManager.getAllShards("project", "")),
    ];

    const skipped = { applied: false, softDeleted: 0 };
    const snapshot = async (id: string) => {
      for (const shard of shards) {
        const db = await tursoConnectionManager.getConnection(shard.dbPath);
        const row = await tursoVectorSearch.getMemoryById(db, id);
        if (!row) continue;
        if (Number(row.is_pinned)) return null;
        const metadata = row.metadata == null ? null : String(row.metadata);
        const meta: Record<string, unknown> = metadata ? JSON.parse(metadata) : {};
        if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
          throw new Error("Invalid dreaming memory metadata");
        }
        return { db, id, row, metadata, meta, updatedAt: Number(row.updated_at) };
      }
      return null;
    };

    const keep = await snapshot(keepId);
    if (!keep) return skipped;
    const { row: keepRow, meta } = keep;
    const candidates = [];
    for (const id of dropIds) {
      const drop = await snapshot(id);
      if (drop) candidates.push(drop);
    }
    if (!candidates.length) return skipped;

    await embeddingService.warmup();
    const vector = await embeddingService.embedWithTimeout(content, { task: "document" });
    const existingTags = keepRow.tags ? String(keepRow.tags) : "";
    const tags = existingTags
      ? existingTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
    let tagsVector: Float32Array | undefined;
    if (tags.length > 0) {
      tagsVector = await embeddingService.embedWithTimeout(formatTagsForEmbedding(tags), {
        task: "document",
      });
    }

    const vectorJson = JSON.stringify(Array.from(vector));
    const tagsJson = tagsVector ? JSON.stringify(Array.from(tagsVector)) : null;
    const mergedFrom = new Set(Array.isArray(meta.mergedFrom) ? meta.mergedFrom : []);
    meta.source = typeof meta.source === "string" ? meta.source : "dreaming";
    meta.dreamingAction = action;

    // Shards cannot share a transaction. Match our exact trash write on rollback,
    // including a nonce so even a same-millisecond re-delete cannot be mistaken for it.
    const patch = { [dropMetaKey]: keepId, dreamingDropId: randomUUID() };
    const retired: typeof candidates = [];
    const deletedAt = Date.now();
    const errors: unknown[] = [];
    try {
      for (const drop of candidates) {
        const ok = await tursoVectorSearch.softDeleteVector(drop.db, drop.id, patch, {
          preservePinned: true,
          expectedUpdatedAt: drop.updatedAt,
          deletedAt,
        });
        if (!ok) continue;
        retired.push(drop);
        mergedFrom.add(drop.id);
      }
      if (!retired.length) return skipped;
      meta.mergedFrom = [...mergedFrom];
      const changes = await keep.db.run(
        `UPDATE memories SET content = ?, vector = vector32(?),
           tags_vector = ${tagsJson ? "vector32(?)" : "NULL"}, metadata = ?, updated_at = ?
         WHERE id = ? AND deleted_at IS NULL AND COALESCE(is_pinned, 0) = 0
           AND updated_at = ? AND content = ? AND tags IS ? AND metadata IS ? AND container_tag = ?`,
        [
          content,
          vectorJson,
          ...(tagsJson ? [tagsJson] : []),
          JSON.stringify(meta),
          Math.max(Date.now(), keep.updatedAt + 1),
          keepId,
          keep.updatedAt,
          String(keepRow.content),
          keepRow.tags == null ? null : existingTags,
          keep.metadata,
          String(keepRow.container_tag),
        ]
      );
      if (changes === 1) return { applied: true, softDeleted: retired.length };
    } catch (error) {
      errors.push(error);
    }

    for (const drop of retired) {
      try {
        const restored = await drop.db.run(
          `UPDATE memories SET deleted_at = NULL, metadata = ?, updated_at = ?
               WHERE id = ? AND deleted_at = ? AND updated_at = ? AND metadata = ?
                 AND COALESCE(is_pinned, 0) = 0 AND content = ? AND container_tag = ? AND tags IS ?`,
          [
            drop.metadata,
            drop.updatedAt,
            drop.id,
            deletedAt,
            deletedAt,
            JSON.stringify({ ...drop.meta, ...patch }),
            String(drop.row.content),
            String(drop.row.container_tag),
            drop.row.tags == null ? null : String(drop.row.tags),
          ]
        );
        if (!restored) log("dreaming: skipped rollback of changed drop", { id: drop.id });
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 1) throw new AggregateError(errors, "Dreaming write and rollback failed");
    if (errors.length) throw errors[0];
    return skipped;
  }
}

export const dreamingService = new DreamingService();
