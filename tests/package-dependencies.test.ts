import { describe, expect, it } from "bun:test";
import pkg from "../package.json";

describe("published dependency constraints", () => {
  it("uses @tursodatabase/database for local persistence (libsql kept for DiskANN migration)", () => {
    expect(pkg.dependencies["@tursodatabase/database"]).toBeTruthy();
    expect(pkg.dependencies["@libsql/client"]).toBeTruthy();
    // Profile learning lock uses @tursodatabase/database; @libsql/client remains
    // only for legacy DiskANN engine migration.
    expect(pkg.dependencies).not.toHaveProperty("usearch");
  });

  it("keeps the local embedding stack optional so remote-only installs can omit it (#525)", () => {
    const optional = (pkg as { optionalDependencies?: Record<string, string> })
      .optionalDependencies;
    expect(optional?.["@huggingface/transformers"]).toMatch(/^\^?4\./);
    expect(optional?.["onnxruntime-node"]).toBe("1.31.1");
    expect(pkg.dependencies).not.toHaveProperty("@huggingface/transformers");
    expect(pkg.dependencies).not.toHaveProperty("onnxruntime-node");
    expect(pkg.dependencies).not.toHaveProperty("@xenova/transformers");
  });

  it("pins onnxruntime-node@1.31.1 via optionalDependency + override (nested install + Ort::Env fix)", () => {
    // Nested package.json overrides are ignored by npm/Arborist (#184). A direct
    // optionalDependency pin is required so default OpenCode nested installs keep
    // a shipping binding while remote-only Docker can prune HF/ORT after install (#525).
    // 1.31.1 includes the Ort::Env teardown fix from 1.24.1 (#225). Intel Mac
    // (darwin/x64) is unsupported — @tursodatabase/database and fixed onnxruntime
    // releases ship no x64 binding (#27961).
    const optional = (pkg as { optionalDependencies?: Record<string, string> })
      .optionalDependencies;
    expect(optional?.["onnxruntime-node"]).toBe("1.31.1");
    expect((pkg as { overrides?: Record<string, string> }).overrides?.["onnxruntime-node"]).toBe(
      "1.31.1"
    );
  });
});
