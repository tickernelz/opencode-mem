import { CAPTURE_DEFAULTS } from "../../capture/constants.js";
import { join } from "node:path";
import { tursoConnectionManager } from "../../storage/turso/connection-manager.js";
import { CONFIG } from "../../config.js";
import type { TursoDb, TursoTx } from "../../storage/turso/turso-db.js";

import { sanitizeMemoryContent, isFullyPrivate } from "../../memory/privacy.js";
import { truncateToMaxBytes } from "../../shared/utils/context-limit.js";

const CAPTURE_EVIDENCE_TTL = 24 * 60 * 60 * 1000;
const CAPTURE_EVIDENCE_PRUNE_INTERVAL_MS = 30_000;
const USER_PROMPTS_DB_NAME = "user-prompts.db";

export abstract class PromptCaptureStore {
  private db: TursoDb | null = null;
  private dbPath: string;
  private initPromise: Promise<void> | null = null;
  private lastCaptureEvidencePruneAt = 0;

  constructor() {
    this.dbPath = join(CONFIG.storagePath, USER_PROMPTS_DB_NAME);
  }

  reset(): void {
    this.db = null;
    this.initPromise = null;
    this.dbPath = join(CONFIG.storagePath, USER_PROMPTS_DB_NAME);
    this.lastCaptureEvidencePruneAt = 0;
  }

  private async initialize(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      try {
        this.dbPath = join(CONFIG.storagePath, USER_PROMPTS_DB_NAME);
        this.db = await tursoConnectionManager.getConnection(this.dbPath);
        await this.initDatabase();
      } catch (error) {
        this.initPromise = null;
        this.db = null;
        throw error;
      }
    })();

    return this.initPromise;
  }

  protected async ready(): Promise<TursoDb> {
    await this.initialize();
    // Connection manager is authoritative: another plugin instance's dispose
    // may close/replace the pooled handle underneath a cached TursoDb (#443).
    if (this.db) {
      const current = await tursoConnectionManager.getConnection(this.dbPath);
      if (current === this.db) {
        return this.db;
      }
      this.reset();
      await this.initialize();
    }

    if (!this.db) {
      throw new Error("UserPromptManager: database not initialized");
    }

    return this.db;
  }

  private async initDatabase(): Promise<void> {
    const db = this.db!;
    const { applySchemaMigrations, USER_PROMPTS_MIGRATIONS } =
      await import("../../storage/turso/schema-migrations.js");
    await applySchemaMigrations(db, USER_PROMPTS_MIGRATIONS, {
      dbPath: this.dbPath,
      label: "user-prompts.db",
    });
    await this.pruneCaptureEvidence(db, true);
  }

  private async pruneCaptureEvidence(db: TursoDb | TursoTx, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastCaptureEvidencePruneAt < CAPTURE_EVIDENCE_PRUNE_INTERVAL_MS) {
      return;
    }
    this.lastCaptureEvidencePruneAt = now;
    await db.run(
      `DELETE FROM pending_capture_evidence WHERE updated_at <= ?
      OR NOT EXISTS (SELECT 1 FROM user_prompts p
        WHERE p.id = pending_capture_evidence.prompt_id AND p.captured IN (0, 2))`,
      [Date.now() - CAPTURE_EVIDENCE_TTL]
    );
  }

  /** Store only completed text/tool evidence, never raw event payloads. */
  async saveCaptureEvidence(
    promptId: string,
    projectPath: string,
    partKey: string,
    content: string
  ): Promise<boolean> {
    if (!partKey || partKey.length > 256 || !projectPath) return false;
    const sanitized = sanitizeMemoryContent(content);
    const bounded = truncateToMaxBytes(sanitized, 16 * 1024);
    const db = await this.ready();
    return db.transaction("write", async (tx) => {
      await this.pruneCaptureEvidence(tx);
      if (isFullyPrivate(sanitized)) {
        // A redacted replacement must not leave the previous version replayable.
        await tx.run(
          `DELETE FROM pending_capture_evidence WHERE prompt_id = ? AND part_key = ?
          AND EXISTS (SELECT 1 FROM user_prompts WHERE id = ? AND captured IN (0, 2)
            AND REPLACE(project_path, '\\', '/') = ?)`,
          [promptId, partKey, promptId, projectPath.replace(/\\/g, "/")]
        );
        return false;
      }
      const changed = await tx.run(
        `INSERT INTO pending_capture_evidence
        (prompt_id, part_key, content, updated_at, ready)
        SELECT id, ?, ?, ?, 0 FROM user_prompts
        WHERE id = ? AND captured IN (0, 2) AND REPLACE(project_path, '\\', '/') = ?
        ON CONFLICT (prompt_id, part_key) DO UPDATE SET
          ready = CASE WHEN pending_capture_evidence.content = excluded.content THEN pending_capture_evidence.ready ELSE 0 END,
          content = excluded.content, updated_at = excluded.updated_at`,
        [partKey, bounded, Date.now(), promptId, projectPath.replace(/\\/g, "/")]
      );
      if (!changed) return false;
      // Retain the most recently updated parts. Ties are deterministic across restarts.
      await tx.run(
        `DELETE FROM pending_capture_evidence WHERE prompt_id = ? AND part_key IN (
        SELECT part_key FROM pending_capture_evidence WHERE prompt_id = ?
        ORDER BY updated_at DESC, part_key DESC LIMIT -1 OFFSET 16)`,
        [promptId, promptId]
      );
      await tx.run(`DELETE FROM pending_capture_evidence WHERE rowid IN (
        SELECT rowid FROM pending_capture_evidence
        ORDER BY updated_at DESC, prompt_id DESC, part_key DESC LIMIT -1 OFFSET 256)`);
      return !!(await tx.get(
        `SELECT 1 FROM pending_capture_evidence WHERE prompt_id = ? AND part_key = ?`,
        [promptId, partKey]
      ));
    });
  }

  async markCaptureEvidenceReady(sessionId: string, projectPath: string): Promise<void> {
    const db = await this.ready();
    await this.pruneCaptureEvidence(db, true);
    await db.run(
      `UPDATE pending_capture_evidence SET ready = 1 WHERE prompt_id IN (
      SELECT id FROM user_prompts WHERE session_id = ? AND captured IN (0, 2)
      AND REPLACE(project_path, '\\', '/') = ?)`,
      [sessionId, projectPath.replace(/\\/g, "/")]
    );
  }

  async getCaptureEvidence(promptId: string, projectPath: string): Promise<string | null> {
    const db = await this.ready();
    await this.pruneCaptureEvidence(db, true);
    const rows = await db.all(
      `SELECT e.content FROM pending_capture_evidence e
      JOIN user_prompts p ON p.id = e.prompt_id
      WHERE p.id = ? AND p.captured IN (0, 2) AND REPLACE(p.project_path, '\\', '/') = ?
        AND e.ready = 1 AND e.updated_at > ?
      ORDER BY e.updated_at ASC, e.part_key ASC`,
      [promptId, projectPath.replace(/\\/g, "/"), Date.now() - CAPTURE_EVIDENCE_TTL]
    );
    return rows.length
      ? truncateToMaxBytes(rows.map((r) => String(r.content)).join("\n\n"), 64 * 1024)
      : null;
  }

  async getPendingCaptureSessions(projectPath: string): Promise<string[]> {
    const db = await this.ready();
    await this.pruneCaptureEvidence(db, true);
    const rows = await db.all(
      `SELECT DISTINCT p.session_id FROM user_prompts p
      JOIN pending_capture_evidence e ON e.prompt_id = p.id
      WHERE p.captured = 0 AND p.capture_attempts < ? AND REPLACE(p.project_path, '\\', '/') = ?
        AND e.ready = 1 AND e.updated_at > ? ORDER BY p.session_id`,
      [
        CONFIG.autoCaptureMaxRetries ?? CAPTURE_DEFAULTS.autoCaptureMaxRetries,
        projectPath.replace(/\\/g, "/"),
        Date.now() - CAPTURE_EVIDENCE_TTL,
      ]
    );
    return rows.map((r) => String(r.session_id));
  }
}
