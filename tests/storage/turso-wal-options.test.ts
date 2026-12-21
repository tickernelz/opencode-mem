import { describe, expect, it } from "bun:test";

describe("turso WAL options", () => {
  it("drops multiprocess_wal when tursoMultiprocessWal is false", async () => {
    const { CONFIG } = await import("../../src/config.js");
    const { buildConnectOptions, tursoExperimentalFeatures } =
      await import("../../src/storage/turso/connection-manager.js");
    try {
      CONFIG.tursoMultiprocessWal = false;
      expect(tursoExperimentalFeatures("linux")).toEqual(["encryption", "vacuum"]);
      expect(buildConnectOptions()).toEqual({ experimental: ["encryption", "vacuum"] });
    } finally {
      CONFIG.tursoMultiprocessWal = true;
    }

    expect(tursoExperimentalFeatures("linux")).toEqual([
      "encryption",
      "vacuum",
      "multiprocess_wal",
    ]);
    expect(tursoExperimentalFeatures("linux", false)).toEqual(["encryption", "vacuum"]);
    expect(tursoExperimentalFeatures("linux", true)).toEqual([
      "encryption",
      "vacuum",
      "multiprocess_wal",
    ]);
  });
});
