import { CAPTURE_DEFAULTS } from "../../capture/constants.js";
import { isIdxDeleteMismatchError } from "../../storage/turso/error-classifiers.js";
import { escapeLikePattern } from "../../storage/turso/vector-utils.js";
import { CONFIG } from "../../config.js";
import type { SqlValue } from "../../storage/turso/turso-db.js";
import { log } from "../../shared/logger.js";

import { sanitizeMemoryContent } from "../../memory/privacy.js";
import { PromptCaptureStore } from "./prompt-capture-store.js";

export interface UserPrompt {
  id: string;
  sessionId: string;
  messageId: string;
  projectPath: string | null;
  content: string;
  createdAt: number;
  captured: boolean;
  userLearningCaptured: boolean;
  linkedMemoryId: string | null;
  capture_attempts: number;
  providerId: string | null;
  modelId: string | null;
}

export class UserPromptManager extends PromptCaptureStore {
  /** Share the migrated connection with the timeline reader, without a dummy query. */
  timelineConnection() {
    return this.ready();
  }

  async savePrompt(
    sessionId: string,
    messageId: string,
    projectPath: string,
    content: string
  ): Promise<string> {
    const db = await this.ready();
    const id = `prompt_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const now = Date.now();
    const changes = await db.run(
      `
      INSERT INTO user_prompts (id, session_id, message_id, project_path, content, created_at, captured)
      SELECT ?, ?, ?, ?, ?, ?, 0
      WHERE NOT EXISTS (
        SELECT 1 FROM user_prompts WHERE session_id = ? AND message_id = ?
      )
    `,
      [
        id,
        sessionId,
        messageId,
        projectPath,
        sanitizeMemoryContent(content),
        now,
        sessionId,
        messageId,
      ]
    );
    if (changes > 0) return id;

    const existing = await db.get(
      `SELECT id FROM user_prompts
       WHERE session_id = ? AND message_id = ?
       ORDER BY created_at ASC
       LIMIT 1`,
      [sessionId, messageId]
    );
    if (existing?.id) return String(existing.id);

    throw new Error("Failed to save or locate user prompt");
  }

  async getPendingPromptForMessage(
    sessionId: string,
    messageId: string,
    projectPath: string
  ): Promise<UserPrompt | null> {
    const db = await this.ready();
    const row = await db.get(
      `SELECT * FROM user_prompts WHERE session_id = ? AND message_id = ?
      AND captured IN (0, 2) AND REPLACE(project_path, '\\', '/') = ? ORDER BY created_at ASC LIMIT 1`,
      [sessionId, messageId, projectPath.replace(/\\/g, "/")]
    );
    return row ? this.rowToPrompt(row) : null;
  }

  async hasPendingCaptureSession(sessionId: string, projectPath: string): Promise<boolean> {
    const db = await this.ready();
    return !!(await db.get(
      `SELECT 1 FROM user_prompts WHERE session_id = ? AND captured IN (0, 2)
      AND REPLACE(project_path, '\\', '/') = ? LIMIT 1`,
      [sessionId, projectPath.replace(/\\/g, "/")]
    ));
  }

  async setPromptModel(messageId: string, providerId: string, modelId: string): Promise<void> {
    const db = await this.ready();
    await db.run(`UPDATE user_prompts SET provider_id = ?, model_id = ? WHERE message_id = ?`, [
      providerId,
      modelId,
      messageId,
    ]);
  }

  async getLastUncapturedPrompt(sessionId: string): Promise<UserPrompt | null> {
    const db = await this.ready();
    const maxRetries = CONFIG.autoCaptureMaxRetries ?? CAPTURE_DEFAULTS.autoCaptureMaxRetries;
    const row = await db.get(
      `
      SELECT * FROM user_prompts
      WHERE session_id = ? AND captured = 0 AND capture_attempts < ?
      ORDER BY created_at DESC
      LIMIT 1
    `,
      [sessionId, maxRetries]
    );
    return row ? this.rowToPrompt(row) : null;
  }

  /** Latest saved prompt text for a session (any capture state), for relevance recall. */
  async getLatestPromptTextForSession(sessionId: string): Promise<string | null> {
    const db = await this.ready();
    const row = await db.get(
      `
      SELECT content FROM user_prompts
      WHERE session_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `,
      [sessionId]
    );
    if (!row?.content) return null;
    const text = String(row.content).trim();
    return text.length > 0 ? text : null;
  }

  async getPreviousPromptTextsForSession(sessionId: string): Promise<string[]> {
    const db = await this.ready();
    const rows = await db.all(
      `SELECT content FROM user_prompts
       WHERE session_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 4 OFFSET 1`,
      [sessionId]
    );
    return rows.map((row) => String(row.content ?? ""));
  }

  async getUncapturedPromptsForSession(sessionId: string): Promise<UserPrompt[]> {
    const db = await this.ready();
    const maxRetries = CONFIG.autoCaptureMaxRetries ?? CAPTURE_DEFAULTS.autoCaptureMaxRetries;
    const rows = await db.all(
      `
      SELECT * FROM user_prompts
      WHERE session_id = ? AND captured = 0 AND capture_attempts < ?
      ORDER BY created_at ASC
    `,
      [sessionId, maxRetries]
    );
    return rows.map((row) => this.rowToPrompt(row));
  }

  async deletePrompt(promptId: string): Promise<void> {
    const db = await this.ready();
    await db.transaction("write", async (tx) => {
      await tx.run(`DELETE FROM pending_capture_evidence WHERE prompt_id = ?`, [promptId]);
      await tx.run(`DELETE FROM user_prompts WHERE id = ?`, [promptId]);
    });
  }

  async markAsCaptured(promptId: string): Promise<void> {
    const db = await this.ready();
    await db.transaction("write", async (tx) => {
      await tx.run(`UPDATE user_prompts SET captured = 1 WHERE id = ?`, [promptId]);
      await tx.run(`DELETE FROM pending_capture_evidence WHERE prompt_id = ?`, [promptId]);
    });
  }

  async claimPrompt(promptId: string): Promise<boolean> {
    const db = await this.ready();
    const changes = await db.run(
      `UPDATE user_prompts SET captured = 2 WHERE id = ? AND captured = 0`,
      [promptId]
    );
    return changes > 0;
  }

  async recordFailedAttempt(promptId: string): Promise<void> {
    const db = await this.ready();
    await db.run(`UPDATE user_prompts SET capture_attempts = capture_attempts + 1 WHERE id = ?`, [
      promptId,
    ]);
  }

  async releaseClaim(promptId: string): Promise<boolean> {
    const db = await this.ready();
    const changes = await db.run(
      `UPDATE user_prompts SET captured = 0 WHERE id = ? AND captured = 2`,
      [promptId]
    );
    return changes > 0;
  }

  async countUncapturedPrompts(): Promise<number> {
    const db = await this.ready();
    const maxRetries = CONFIG.autoCaptureMaxRetries ?? CAPTURE_DEFAULTS.autoCaptureMaxRetries;
    const row = await db.get(
      `SELECT COUNT(*) as count FROM user_prompts WHERE captured = 0 AND capture_attempts < ?`,
      [maxRetries]
    );
    return Number(row?.count ?? 0);
  }

  async getUncapturedPrompts(limit: number): Promise<UserPrompt[]> {
    const db = await this.ready();
    const maxRetries = CONFIG.autoCaptureMaxRetries ?? CAPTURE_DEFAULTS.autoCaptureMaxRetries;
    const rows = await db.all(
      `
      SELECT * FROM user_prompts
      WHERE captured = 0 AND capture_attempts < ?
      ORDER BY capture_attempts ASC, created_at ASC
      LIMIT ?
    `,
      [maxRetries, limit]
    );
    return rows.map((row) => this.rowToPrompt(row));
  }

  async markMultipleAsCaptured(promptIds: string[]): Promise<void> {
    if (promptIds.length === 0) return;
    const db = await this.ready();
    const placeholders = promptIds.map(() => "?").join(",");
    await db.transaction("write", async (tx) => {
      await tx.run(`UPDATE user_prompts SET captured = 1 WHERE id IN (${placeholders})`, promptIds);
      await tx.run(
        `DELETE FROM pending_capture_evidence WHERE prompt_id IN (${placeholders})`,
        promptIds
      );
    });
  }

  async countUnanalyzedForUserLearning(): Promise<number> {
    const db = await this.ready();
    const row = await db.get(
      `SELECT COUNT(*) as count FROM user_prompts WHERE user_learning_captured = 0`
    );
    return Number(row?.count ?? 0);
  }

  async getPromptsForUserLearning(limit: number): Promise<UserPrompt[]> {
    const db = await this.ready();
    const rows = await db.all(
      `
      SELECT * FROM user_prompts
      WHERE user_learning_captured = 0
      ORDER BY created_at ASC
      LIMIT ?
    `,
      [limit]
    );
    return rows.map((row) => this.rowToPrompt(row));
  }

  async markAsUserLearningCaptured(promptId: string): Promise<void> {
    const db = await this.ready();
    await db.run(`UPDATE user_prompts SET user_learning_captured = 1 WHERE id = ?`, [promptId]);
  }

  async markMultipleAsUserLearningCaptured(promptIds: string[]): Promise<void> {
    if (promptIds.length === 0) return;
    const db = await this.ready();
    const placeholders = promptIds.map(() => "?").join(",");
    await db.run(
      `UPDATE user_prompts SET user_learning_captured = 1 WHERE id IN (${placeholders})`,
      promptIds
    );
  }

  async deleteOldPrompts(
    cutoffTime: number
  ): Promise<{ deleted: number; linkedMemoryIds: string[] }> {
    const db = await this.ready();
    const linkedRows = await db.all(
      `
      SELECT linked_memory_id FROM user_prompts
      WHERE created_at < ? AND linked_memory_id IS NOT NULL
    `,
      [cutoffTime]
    );
    const linkedMemoryIds = linkedRows
      .map((row) => row.linked_memory_id)
      .filter((id): id is string => Boolean(id));

    try {
      const deleted = await db.transaction("write", async (tx) => {
        await tx.run(
          `DELETE FROM pending_capture_evidence WHERE prompt_id IN (SELECT id FROM user_prompts WHERE created_at < ?)`,
          [cutoffTime]
        );
        return tx.run(`DELETE FROM user_prompts WHERE created_at < ?`, [cutoffTime]);
      });
      return { deleted, linkedMemoryIds };
    } catch (error) {
      if (!isIdxDeleteMismatchError(error)) throw error;
      // Batch DELETE hit a desynced index entry; fall back to per-row deletes.
      log("deleteOldPrompts: IdxDelete on batch, falling back to per-row deletes", {
        error: String(error),
      });
      const rows = await db.all(`SELECT id FROM user_prompts WHERE created_at < ?`, [cutoffTime]);
      let deleted = 0;
      for (const row of rows) {
        const promptId = String(row.id);
        try {
          await db.transaction("write", async (tx) => {
            await tx.run(`DELETE FROM pending_capture_evidence WHERE prompt_id = ?`, [promptId]);
            await tx.run(`DELETE FROM user_prompts WHERE id = ?`, [promptId]);
          });
          deleted++;
        } catch (rowError) {
          if (isIdxDeleteMismatchError(rowError)) {
            const remaining = await db.get(`SELECT id FROM user_prompts WHERE id = ?`, [promptId]);
            if (!remaining) {
              deleted++;
              continue;
            }
          }
          log("deleteOldPrompts: per-row delete failed", {
            promptId,
            error: String(rowError),
          });
        }
      }
      return { deleted, linkedMemoryIds };
    }
  }

  async vacuum(): Promise<void> {
    const db = await this.ready();
    await db.run("VACUUM");
  }

  async linkMemoryToPrompt(promptId: string, memoryId: string): Promise<void> {
    const db = await this.ready();
    await db.run(`UPDATE user_prompts SET linked_memory_id = ? WHERE id = ?`, [memoryId, promptId]);
  }

  async getPromptById(promptId: string): Promise<UserPrompt | null> {
    const db = await this.ready();
    const row = await db.get(`SELECT * FROM user_prompts WHERE id = ?`, [promptId]);
    return row ? this.rowToPrompt(row) : null;
  }

  async getCapturedPrompts(projectPath?: string): Promise<UserPrompt[]> {
    const db = await this.ready();
    const rows = projectPath
      ? await db.all(
          `SELECT * FROM user_prompts
           WHERE captured = 1 AND REPLACE(project_path, '\\', '/') = ?
           ORDER BY created_at DESC`,
          [projectPath.replace(/\\/g, "/")]
        )
      : await db.all(`SELECT * FROM user_prompts WHERE captured = 1 ORDER BY created_at DESC`);
    return rows.map((row) => this.rowToPrompt(row));
  }

  async searchPrompts(
    query: string,
    projectPath?: string,
    limit: number = 20
  ): Promise<UserPrompt[]> {
    const db = await this.ready();
    const params: SqlValue[] = [`%${escapeLikePattern(query)}%`];
    let sql = `SELECT * FROM user_prompts WHERE content LIKE ? ESCAPE '\\' AND captured = 1`;
    if (projectPath) {
      sql += ` AND REPLACE(project_path, '\\', '/') = ?`;
      params.push(projectPath.replace(/\\/g, "/"));
    }
    sql += ` ORDER BY created_at DESC LIMIT ?`;
    params.push(limit);
    const rows = await db.all(sql, params);
    return rows.map((row) => this.rowToPrompt(row));
  }

  async getPromptsByIds(ids: string[]): Promise<UserPrompt[]> {
    if (ids.length === 0) return [];
    const db = await this.ready();
    const placeholders = ids.map(() => "?").join(",");
    const rows = await db.all(`SELECT * FROM user_prompts WHERE id IN (${placeholders})`, ids);
    return rows.map((row) => this.rowToPrompt(row));
  }

  async updateProjectPath(oldProjectPath: string, newProjectPath: string): Promise<number> {
    if (!oldProjectPath || !newProjectPath || oldProjectPath === newProjectPath) {
      return 0;
    }
    const db = await this.ready();
    const normalizedOldPath = oldProjectPath.replace(/\\/g, "/");
    return db.run(
      `UPDATE user_prompts
       SET project_path = ?
       WHERE REPLACE(project_path, '\\', '/') = ?`,
      [newProjectPath, normalizedOldPath]
    );
  }

  private rowToPrompt(row: Record<string, unknown>): UserPrompt {
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      messageId: String(row.message_id),
      projectPath: row.project_path ? String(row.project_path) : null,
      content: String(row.content),
      createdAt: Number(row.created_at),
      captured: Number(row.captured) === 1,
      userLearningCaptured: Number(row.user_learning_captured) === 1,
      linkedMemoryId: row.linked_memory_id ? String(row.linked_memory_id) : null,
      capture_attempts: Number(row.capture_attempts ?? 0),
      providerId: row.provider_id ? String(row.provider_id) : null,
      modelId: row.model_id ? String(row.model_id) : null,
    };
  }
}

export const userPromptManager = new UserPromptManager();
