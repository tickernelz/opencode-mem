import { join } from "node:path";
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { CONFIG } from "../../config.js";
import { log } from "../../shared/logger.js";

export const COLD_BUFFER_DEFAULT_KEY = "__unattributed__";

export class ColdBufferStore {
  // Cold-start buffers are keyed by profileId so items observed for one user never
  // drain into another user's merge (cross-user contamination). The unattributed bucket
  // (COLD_BUFFER_DEFAULT_KEY) only holds items from merges that ran without a profileId.
  private coldBuffers: Map<string, { preferences: any[]; patterns: any[]; workflows: any[] }>;
  private coldBufferPath: string;
  /**
   * Set when the last disk read of cold-buffer.json failed in a way that means
   * "unknown on-disk state" (permission error, unparseable JSON, bad schema).
   * A merge round must then fail closed instead of treating the data as empty
   * and overwriting it. The constructor stays fail-safe: a non-critical cache
   * read error must never crash the plugin import path, so it is only recorded.
   */
  private coldBufferLoadError: Error | null = null;

  constructor() {
    this.coldBufferPath = join(CONFIG.storagePath || "", "cold-buffer.json");
    this.coldBuffers = this.loadColdBuffersFailSafe();
  }

  reset(): void {
    this.coldBufferPath = join(CONFIG.storagePath || "", "cold-buffer.json");
    // The new storage starts from its own on-disk snapshot. Keeping the old
    // map would resurrect the previous storage's buckets on the next save.
    this.coldBuffers = this.loadColdBuffersFailSafe();
    this.coldBufferLoadError = null;
  }

  refreshStoragePath(): void {
    const newColdBufferPath = join(CONFIG.storagePath || "", "cold-buffer.json");
    if (newColdBufferPath !== this.coldBufferPath) {
      // storagePath changed since construction — do not keep draining or
      // saving the previous storage's buckets.
      this.coldBufferPath = newColdBufferPath;
      this.coldBuffers = this.loadColdBuffersFailSafe();
    }
  }

  deleteProfile(profileId: string): void {
    // Re-read the current on-disk snapshot before deleting the bucket: a
    // stale in-memory map (peer wrote meanwhile) would resurrect the deleted
    // profile's bucket in the very save that is supposed to remove it.
    this.beginColdBufferRound();
    if (this.coldBuffers.delete(profileId)) {
      this.saveColdBuffers();
    }
  }

  private emptyColdBuffer(): { preferences: any[]; patterns: any[]; workflows: any[] } {
    return { preferences: [], patterns: [], workflows: [] };
  }

  /**
   * Fail-safe wrapper for the constructor / reset() path. A non-critical cache
   * read error must not crash plugin import, so the error is recorded and an
   * empty map is returned; the next merge round then fails closed.
   */
  private loadColdBuffersFailSafe(): Map<
    string,
    { preferences: any[]; patterns: any[]; workflows: any[] }
  > {
    try {
      return this.loadColdBuffers();
    } catch (e) {
      this.coldBufferLoadError = e instanceof Error ? e : new Error(String(e));
      return new Map();
    }
  }

  /**
   * Reads the complete cold-buffer snapshot from disk, strictly.
   *
   * A missing file (ENOENT) legitimately means "empty snapshot". Any other
   * failure (permissions, unparseable JSON, malformed schema) means the
   * on-disk state is unknown and MUST be thrown to the caller — treating it
   * as empty would persist an empty snapshot over data we never read.
   */
  private loadColdBuffers(): Map<
    string,
    { preferences: any[]; patterns: any[]; workflows: any[] }
  > {
    const map = new Map<string, { preferences: any[]; patterns: any[]; workflows: any[] }>();
    let raw: string;
    try {
      raw = readFileSync(this.coldBufferPath, "utf-8");
    } catch (e: any) {
      if (e?.code === "ENOENT") return map;
      throw new Error(`profile cold buffer: unreadable (${this.coldBufferPath}): ${String(e)}`, {
        cause: e,
      });
    }
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      throw new Error(
        `profile cold buffer: corrupt JSON, refusing to overwrite (${this.coldBufferPath}): ${String(e)}`,
        { cause: e }
      );
    }

    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      throw new Error(
        `profile cold buffer: unexpected schema, refusing to overwrite (${this.coldBufferPath})`
      );
    }

    if ("preferences" in data || "patterns" in data || "workflows" in data) {
      throw new Error(
        `profile cold buffer: flat legacy schema no longer supported (${this.coldBufferPath})`
      );
    }

    // Per-profile buckets: every key must be a bucket whose category arrays
    // hold real items. An invalid entry means the on-disk state is unknown —
    // coercing it to [] would persist "known empty" over data we never read.
    let loaded = 0;
    for (const [pid, v] of Object.entries<any>(data)) {
      if (v === null || typeof v !== "object" || Array.isArray(v)) {
        throw new Error(
          `profile cold buffer: bucket "${pid}" is not an object, refusing to overwrite (${this.coldBufferPath})`
        );
      }
      const bucket: { preferences: any[]; patterns: any[]; workflows: any[] } = {
        preferences: [],
        patterns: [],
        workflows: [],
      };
      for (const category of ["preferences", "patterns", "workflows"] as const) {
        const items = v[category];
        if (items === undefined) continue;
        if (!Array.isArray(items)) {
          throw new Error(
            `profile cold buffer: bucket "${pid}.${category}" is not an array, refusing to overwrite (${this.coldBufferPath})`
          );
        }
        for (const item of items) {
          if (item === null || typeof item !== "object" || Array.isArray(item)) {
            throw new Error(
              `profile cold buffer: bucket "${pid}.${category}" holds a non-object item, refusing to overwrite (${this.coldBufferPath})`
            );
          }
          if (typeof item.description !== "string") {
            throw new Error(
              `profile cold buffer: bucket "${pid}.${category}" holds an item without a string description, refusing to overwrite (${this.coldBufferPath})`
            );
          }
        }
        bucket[category] = items;
      }
      map.set(pid, bucket);
      loaded++;
    }
    if (loaded > 0) {
      log("profile cold buffer: loaded from disk", { profiles: loaded });
    }
    return map;
  }

  /**
   * Starts a merge round from the freshest complete on-disk snapshot.
   *
   * Cooperative learners take the learning lock, then re-read the snapshot at
   * the start of every merge round, so a peer's persisted buckets are never
   * clobbered by a stale in-memory map (mtime comparison cannot be trusted:
   * same-mtime writes and clock rollback both hide peer updates). The loaded
   * map is fixed for the whole round: every buffer mutation and save in this
   * round goes through the same reference, so pending unsaved increments are
   * never dropped by a mid-round reference swap.
   */
  beginColdBufferRound(): void {
    try {
      this.coldBuffers = this.loadColdBuffers();
      this.coldBufferLoadError = null;
    } catch (e) {
      // Fail closed: the on-disk state is unknown, so no mutation may proceed.
      this.coldBufferLoadError = e instanceof Error ? e : new Error(String(e));
      throw this.coldBufferLoadError;
    }
  }

  getColdBuffer(profileId?: string): {
    preferences: any[];
    patterns: any[];
    workflows: any[];
  } {
    const key = profileId || COLD_BUFFER_DEFAULT_KEY;
    let buf = this.coldBuffers.get(key);
    if (!buf) {
      buf = this.emptyColdBuffer();
      this.coldBuffers.set(key, buf);
    }
    return buf;
  }

  /**
   * Persists the current snapshot atomically: write a unique tmp file with
   * O_EXCL (wx) and mode 0600, then rename over the target. Failures are
   * thrown to the caller — swallowing them would let a round that never
   * reached disk be reported as a successful learning merge.
   */
  saveColdBuffers(): void {
    const obj: Record<string, { preferences: any[]; patterns: any[]; workflows: any[] }> = {};
    for (const [pid, v] of this.coldBuffers.entries()) {
      if (v.preferences.length || v.patterns.length || v.workflows.length) {
        obj[pid] = v;
      }
    }
    const tmpPath = `${this.coldBufferPath}.${randomUUID()}.tmp`;
    let fd: number | undefined;
    try {
      fd = openSync(tmpPath, "wx", 0o600);
      // Byte-accurate payload: the string overload's third arg is a file
      // position, not a string offset, and payload.length counts UTF-16
      // units — both would corrupt multi-byte content on short writes.
      const payload = Buffer.from(JSON.stringify(obj), "utf8");
      let written = 0;
      while (written < payload.length) {
        // Buffer overload: (fd, buffer, offset, length) — append at the
        // current position; n <= 0 means no forward progress is possible.
        const n = writeSync(fd!, payload, written, payload.length - written);
        if (!(n > 0)) {
          throw new Error(`profile cold buffer: write stalled after ${written} bytes`);
        }
        written += n;
      }
      closeSync(fd);
      fd = undefined;
      renameSync(tmpPath, this.coldBufferPath);
    } catch (e) {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // best effort — the rename below is the cleanup that matters
        }
      }
      try {
        unlinkSync(tmpPath);
      } catch {
        // tmp file may never have been created
      }
      throw new Error(`profile cold buffer: save failed (${this.coldBufferPath}): ${String(e)}`, {
        cause: e,
      });
    }
  }
}
