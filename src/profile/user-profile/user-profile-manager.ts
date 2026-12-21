import { join } from "node:path";
import { tursoConnectionManager } from "../../storage/turso/connection-manager.js";
import type { TursoDb } from "../../storage/turso/turso-db.js";
import { CONFIG } from "../../config.js";
import type { UserProfile, UserProfileChangelog, UserProfileData } from "./types.js";
import { safeArray } from "./profile-utils.js";
import type { EmbeddingService } from "../../embedding/embedding.js";
import { log } from "../../shared/logger.js";
import { ColdBufferStore } from "./cold-buffer-store.js";
import { ProfileReconciler } from "./profile-reconciliation.js";
import { decayInMemory, ensureArray, syncConfidence } from "./profile-items.js";
import { evolveAndUpdate } from "./profile-evolution.js";
import { mergeItems } from "./merge-profile-items.js";

const USER_PROFILES_DB_NAME = "user-profiles.db";

export class UserProfileManager {
  private db: TursoDb | null = null;
  private dbPath: string;
  private initPromise: Promise<void> | null = null;
  private readonly buffers = new ColdBufferStore();
  private readonly reconciler = new ProfileReconciler();

  constructor() {
    this.dbPath = join(CONFIG.storagePath || "", USER_PROFILES_DB_NAME);
  }

  reset(): void {
    this.db = null;
    this.initPromise = null;
    this.dbPath = join(CONFIG.storagePath || "", USER_PROFILES_DB_NAME);
    this.buffers.reset();
  }

  private async initialize(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      try {
        this.dbPath = join(CONFIG.storagePath || "", USER_PROFILES_DB_NAME);
        this.buffers.refreshStoragePath();
        this.db = await tursoConnectionManager.getConnection(this.dbPath);
        await this.initDatabase();
      } catch (error) {
        this.initPromise = null;
        this.db = null;
        log("user-profile-manager: db init failed", { error: String(error) });
        throw error;
      }
    })();

    return this.initPromise;
  }

  private async ready(): Promise<TursoDb> {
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
      throw new Error("UserProfileManager: database not initialized");
    }

    return this.db;
  }

  private async initDatabase(): Promise<void> {
    const db = this.db!;
    const { applySchemaMigrations, USER_PROFILES_MIGRATIONS } =
      await import("../../storage/turso/schema-migrations.js");
    await applySchemaMigrations(db, USER_PROFILES_MIGRATIONS, {
      dbPath: this.dbPath,
      label: "user-profiles.db",
    });
  }

  async getActiveProfile(userId: string): Promise<UserProfile | null> {
    const db = await this.ready();
    const row = await db.get(
      `
      SELECT * FROM user_profiles
      WHERE user_id = ? AND is_active = 1
      LIMIT 1
    `,
      [userId]
    );
    if (!row) return null;
    return this.rowToProfile(row);
  }

  async createProfile(
    userId: string,
    displayName: string,
    userName: string,
    userEmail: string,
    profileData: UserProfileData,
    promptsAnalyzed: number
  ): Promise<string> {
    const db = await this.ready();
    const id = `profile_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const now = Date.now();

    const cleanedData: UserProfileData = {
      preferences: safeArray(profileData.preferences),
      patterns: safeArray(profileData.patterns),
      workflows: safeArray(profileData.workflows),
      ...(profileData.learning_paths ? { learning_paths: profileData.learning_paths } : {}),
    };

    await db.run(
      `
      INSERT INTO user_profiles (
        id, user_id, display_name, user_name, user_email,
        profile_data, version, created_at, last_analyzed_at,
        total_prompts_analyzed, is_active
      )
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1)
    `,
      [
        id,
        userId,
        displayName,
        userName,
        userEmail,
        JSON.stringify(cleanedData),
        now,
        now,
        promptsAnalyzed,
      ]
    );

    await this.addChangelog(id, 1, "create", "Initial profile creation", cleanedData);

    return id;
  }

  async updateProfile(
    profileId: string,
    profileData: UserProfileData,
    additionalPromptsAnalyzed: number,
    changeSummary: string
  ): Promise<boolean> {
    const db = await this.ready();
    const now = Date.now();

    const cleanedData: UserProfileData = {
      preferences: safeArray(profileData.preferences),
      patterns: safeArray(profileData.patterns),
      workflows: safeArray(profileData.workflows),
      ...(profileData.learning_paths ? { learning_paths: profileData.learning_paths } : {}),
    };

    const versionRow = await db.get(`SELECT version FROM user_profiles WHERE id = ?`, [profileId]);
    const currentVersion = Number(versionRow?.version ?? 0);
    const newVersion = currentVersion + 1;

    const changes = await db.run(
      `
      UPDATE user_profiles
      SET profile_data = ?,
          version = ?,
          last_analyzed_at = ?,
          total_prompts_analyzed = total_prompts_analyzed + ?
      WHERE id = ? AND version = ?
    `,
      [
        JSON.stringify(cleanedData),
        newVersion,
        now,
        additionalPromptsAnalyzed,
        profileId,
        currentVersion,
      ]
    );

    if (changes === 0) {
      return false;
    }

    await this.addChangelog(profileId, newVersion, "update", changeSummary, cleanedData);
    await this.cleanupOldChangelogs(profileId);

    return true;
  }

  private async addChangelog(
    profileId: string,
    version: number,
    changeType: string,
    changeSummary: string,
    profileData: UserProfileData
  ): Promise<void> {
    const db = await this.ready();
    const id = `changelog_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const now = Date.now();

    await db.run(
      `
      INSERT INTO user_profile_changelogs (
        id, profile_id, version, change_type, change_summary,
        profile_data_snapshot, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
      [id, profileId, version, changeType, changeSummary, JSON.stringify(profileData), now]
    );
  }

  private async cleanupOldChangelogs(profileId: string): Promise<void> {
    const db = await this.ready();
    const retentionCount = CONFIG.userProfileChangelogRetentionCount;

    await db.run(
      `
      DELETE FROM user_profile_changelogs
      WHERE profile_id = ?
      AND id NOT IN (
        SELECT id FROM user_profile_changelogs
        WHERE profile_id = ?
        ORDER BY version DESC
        LIMIT ?
      )
    `,
      [profileId, profileId, retentionCount]
    );
  }

  async getProfileChangelogs(
    profileId: string,
    limit: number = 10
  ): Promise<UserProfileChangelog[]> {
    const db = await this.ready();
    const rows = await db.all(
      `
      SELECT * FROM user_profile_changelogs
      WHERE profile_id = ?
      ORDER BY version DESC
      LIMIT ?
    `,
      [profileId, limit]
    );
    return rows.map((row) => this.rowToChangelog(row));
  }

  async getChangelogById(id: string): Promise<UserProfileChangelog | undefined> {
    const db = await this.ready();
    const row = await db.get(`SELECT * FROM user_profile_changelogs WHERE id = ?`, [id]);
    if (!row) return undefined;
    return this.rowToChangelog(row);
  }

  decayInMemory(data: UserProfileData): { data: UserProfileData; hasChanges: boolean } {
    return decayInMemory(data);
  }
  async deleteProfile(profileId: string): Promise<void> {
    const db = await this.ready();
    await db.run(`DELETE FROM user_profiles WHERE id = ?`, [profileId]);
    this.buffers.deleteProfile(profileId);
  }

  async getProfileById(profileId: string): Promise<UserProfile | null> {
    const db = await this.ready();
    const row = await db.get(`SELECT * FROM user_profiles WHERE id = ?`, [profileId]);
    if (!row) return null;
    return this.rowToProfile(row);
  }

  async getAllActiveProfiles(): Promise<UserProfile[]> {
    const db = await this.ready();
    const rows = await db.all(`SELECT * FROM user_profiles WHERE is_active = 1`);
    return rows.map((row) => this.rowToProfile(row));
  }

  private rowToProfile(row: any): UserProfile {
    return {
      id: row.id,
      userId: row.user_id,
      displayName: row.display_name,
      userName: row.user_name,
      userEmail: row.user_email,
      profileData: row.profile_data,
      version: row.version,
      createdAt: row.created_at,
      lastAnalyzedAt: row.last_analyzed_at,
      totalPromptsAnalyzed: row.total_prompts_analyzed,
      isActive: row.is_active === 1,
    };
  }

  private rowToChangelog(row: any): UserProfileChangelog {
    return {
      id: row.id,
      profileId: row.profile_id,
      version: row.version,
      changeType: row.change_type,
      changeSummary: row.change_summary,
      profileDataSnapshot: row.profile_data_snapshot,
      createdAt: row.created_at,
    };
  }

  async mergeProfileData(
    existing: UserProfileData,
    updates: Partial<UserProfileData>,
    embedService?: EmbeddingService,
    profileId?: string,
    directory?: string
  ): Promise<UserProfileData> {
    // Cross-process safety: cooperative learners hold the learning lock and
    // start every round from the freshest complete on-disk snapshot. Fails
    // closed when the on-disk state is unknown (see beginColdBufferRound).
    // The snapshot is fixed for the whole round — getColdBuffer/saveColdBuffers
    // never swap the map mid-round, so pending unsaved increments survive.
    this.buffers.beginColdBufferRound();

    const merged: UserProfileData = {
      ...(existing?.learning_paths ? { learning_paths: existing.learning_paths } : {}),
      preferences: ensureArray(existing?.preferences),
      patterns: ensureArray(existing?.patterns),
      workflows: ensureArray(existing?.workflows),
    };

    if (updates.preferences) {
      merged.preferences = await mergeItems(
        this.buffers,
        this.evolveAndUpdate.bind(this),
        merged.preferences,
        ensureArray(updates.preferences),
        "preference",
        embedService,
        profileId,
        directory
      );
    }

    if (updates.patterns) {
      merged.patterns = await mergeItems(
        this.buffers,
        this.evolveAndUpdate.bind(this),
        merged.patterns,
        ensureArray(updates.patterns),
        "pattern",
        embedService,
        profileId,
        directory
      );
    }

    if (updates.workflows) {
      merged.workflows = await mergeItems(
        this.buffers,
        this.evolveAndUpdate.bind(this),
        merged.workflows,
        ensureArray(updates.workflows),
        "workflow",
        embedService,
        profileId,
        directory
      );
    }

    if (profileId) {
      if (merged.preferences.length >= 2) {
        await this.reconciler.detectConflicts(
          merged.preferences,
          "preference",
          profileId,
          directory
        );
        await this.reconciler.deduplicateItems(
          merged.preferences,
          "preference",
          profileId,
          directory
        );
      }
      if (merged.patterns.length >= 2) {
        await this.reconciler.detectConflicts(merged.patterns, "pattern", profileId, directory);
        await this.reconciler.deduplicateItems(merged.patterns, "pattern", profileId, directory);
      }
      if (merged.workflows.length >= 2) {
        await this.reconciler.detectConflicts(merged.workflows, "workflow", profileId, directory);
        await this.reconciler.deduplicateItems(merged.workflows, "workflow", profileId, directory);
      }
    }

    return merged;
  }

  syncConfidence(item: any): void {
    syncConfidence(item);
  }

  async evolveAndUpdate(
    item: any,
    itemType: string,
    profileId?: string,
    directory?: string
  ): Promise<void> {
    return evolveAndUpdate(item, itemType, profileId, directory);
  }
}

export const userProfileManager = new UserProfileManager();
