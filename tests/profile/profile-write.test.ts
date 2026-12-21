/**
 * Tests for explicit user preference writes via UserProfileManager.
 * Exercises the write path added to src/index.ts `profile` mode
 * by testing the underlying manager directly (no live plugin context needed).
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { ok } from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tursoConnectionManager } from "../../src/storage/turso/connection-manager.js";

// We patch CONFIG.storagePath before importing the manager so the DB lands in tmp.
let tmpDir: string;

async function makeManager() {
  // Dynamic import after setting storagePath so the constructor picks up the temp dir.
  const { CONFIG } = await import("../../src/config.js");
  CONFIG.storagePath = tmpDir;
  // Bun may cache the imported module, so this helper does not try to reload it.
  // Instead, each test creates a new UserProfileManager instance after updating CONFIG.storagePath.
  const { UserProfileManager } =
    await import("../../src/profile/user-profile/user-profile-manager.js");
  return new UserProfileManager();
}

describe("UserProfileManager – explicit preference writes", () => {
  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "opencode-mem-test-"));
  });

  afterEach(async () => {
    await tursoConnectionManager.closeAll();
    await new Promise((r) => setTimeout(r, 100));
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore leftover test files
    }
  });

  it("creates a profile with an explicit preference when none exists", async () => {
    const mgr = await makeManager();
    const userId = "test@example.com";

    await mgr.createProfile(
      userId,
      "Test User",
      "testuser",
      userId,
      {
        preferences: [
          {
            category: "explicit",
            description: "Prefer concise answers",
            confidence: 1.0,
            frequency: 1,
            evidence: ["manual-write"],
            lastSeen: Date.now(),
          },
        ],
        patterns: [],
        workflows: [],
      },
      0
    );

    const profile = await mgr.getActiveProfile(userId);
    expect(profile).not.toBeNull();
    const data = JSON.parse(profile!.profileData);
    expect(data.preferences).toHaveLength(1);
    expect(data.preferences[0].description).toBe("Prefer concise answers");
    expect(data.preferences[0].confidence).toBe(1.0);
    expect(data.preferences[0].evidence).toContain("manual-write");
  });

  it("merges a new explicit preference into an existing profile without clobbering other prefs", async () => {
    const mgr = await makeManager();
    const userId = "test@example.com";

    // Seed with one AI-learned preference
    await mgr.createProfile(
      userId,
      "Test User",
      "testuser",
      userId,
      {
        preferences: [
          {
            category: "style",
            description: "Uses TypeScript",
            confidence: 0.8,
            frequency: 1,
            evidence: ["observed"],
            lastSeen: Date.now(),
          },
        ],
        patterns: [],
        workflows: [],
      },
      3
    );

    const existingProfile = await mgr.getActiveProfile(userId);
    ok(existingProfile);
    const existingData = JSON.parse(existingProfile.profileData);

    const newPref = {
      category: "explicit",
      description: "Always use numbered lists",
      confidence: 1.0,
      frequency: 1,
      evidence: ["manual-write"],
      lastSeen: Date.now(),
    };

    const merged = await mgr.mergeProfileData(existingData, { preferences: [newPref] });
    await mgr.updateProfile(
      existingProfile.id,
      merged,
      0,
      "Explicit preference added: Always use numbered lists"
    );

    const updated = await mgr.getActiveProfile(userId);
    ok(updated);
    const updatedData = JSON.parse(updated.profileData);

    expect(updatedData.preferences).toHaveLength(2);
    const descriptions = updatedData.preferences.map((p: any) => p.description);
    expect(descriptions).toContain("Uses TypeScript");
    expect(descriptions).toContain("Always use numbered lists");
    expect(updated.version).toBe(2);
  });

  it("deduplicates when the same explicit preference is written twice, boosting confidence", async () => {
    const mgr = await makeManager();
    const userId = "test@example.com";
    const description = "Prefer short answers";

    const pref = {
      category: "explicit",
      description,
      confidence: 1.0,
      frequency: 1,
      evidence: ["manual-write"],
      lastSeen: Date.now(),
    };

    await mgr.createProfile(
      userId,
      "Test User",
      "testuser",
      userId,
      {
        preferences: [pref],
        patterns: [],
        workflows: [],
      },
      0
    );

    // Write the same preference again (simulates calling profile+content twice)
    const p1 = await mgr.getActiveProfile(userId);
    ok(p1);
    const d1 = JSON.parse(p1.profileData);
    const merged = await mgr.mergeProfileData(d1, {
      preferences: [{ ...pref, lastSeen: Date.now() }],
    });
    await mgr.updateProfile(p1.id, merged, 0, "Explicit preference added: Prefer short answers");

    const p2 = await mgr.getActiveProfile(userId);
    ok(p2);
    const d2 = JSON.parse(p2.profileData);
    // Still only one entry (deduplicated by category+description)
    expect(d2.preferences.filter((p: any) => p.description === description)).toHaveLength(1);
    // Confidence capped at 1.0 (bumped by 0.1 but clamped)
    const conf = d2.preferences.find((p: any) => p.description === description)!.confidence;
    expect(conf).toBeLessThanOrEqual(1.0);
    expect(conf).toBeGreaterThan(0.6);
  });

  it("returns null profile for unknown user (no auto-create on read)", async () => {
    const mgr = await makeManager();
    const profile = await mgr.getActiveProfile("nobody@example.com");
    expect(profile).toBeNull();
  });

  it("changelog entry is recorded on explicit preference write", async () => {
    const mgr = await makeManager();
    const userId = "test@example.com";
    const summary = "Explicit preference added: Use snake_case";

    await mgr.createProfile(
      userId,
      "Test User",
      "testuser",
      userId,
      {
        preferences: [],
        patterns: [],
        workflows: [],
      },
      0
    );

    const p = await mgr.getActiveProfile(userId);
    ok(p);
    const d = JSON.parse(p.profileData);
    const merged = await mgr.mergeProfileData(d, {
      preferences: [
        {
          category: "explicit",
          description: "Use snake_case",
          confidence: 1.0,
          frequency: 1,
          evidence: ["manual-write"],
          lastSeen: Date.now(),
        },
      ],
    });
    await mgr.updateProfile(p.id, merged, 0, summary);

    const changelogs = await mgr.getProfileChangelogs(p.id);
    const last = changelogs[0];
    ok(last);
    expect(last.changeSummary).toBe(summary);
    expect(last.changeType).toBe("update");
  });
});
