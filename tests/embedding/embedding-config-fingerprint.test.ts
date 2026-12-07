import { describe, expect, it } from "bun:test";
import {
  computeEmbeddingConfigFingerprint,
  embeddingFingerprintsMatch,
  embeddingModelIdsCompatible,
  legacyEmbeddingConfigFingerprint,
  resolveStoredEmbeddingFingerprint,
} from "../../src/embedding/embedding-config-fingerprint.js";

describe("computeEmbeddingConfigFingerprint", () => {
  const base = {
    model: "nomic-ai/nomic-embed-text-v1.5",
    pooling: "mean",
    queryPrefix: "",
    documentPrefix: "",
    useTaskPrefixes: false,
    dtype: "",
    dimensions: 768,
  };

  it("changes when useTaskPrefixes flips at the same dimensions", () => {
    const off = computeEmbeddingConfigFingerprint(base);
    const on = computeEmbeddingConfigFingerprint({ ...base, useTaskPrefixes: true });
    expect(off).not.toBe(on);
  });

  it("changes when custom prefixes change at the same dimensions", () => {
    const plain = computeEmbeddingConfigFingerprint(base);
    const custom = computeEmbeddingConfigFingerprint({
      ...base,
      queryPrefix: "query: ",
      documentPrefix: "passage: ",
    });
    expect(plain).not.toBe(custom);
  });

  it("changes when pooling changes at the same dimensions", () => {
    const mean = computeEmbeddingConfigFingerprint(base);
    const cls = computeEmbeddingConfigFingerprint({ ...base, pooling: "cls" });
    expect(mean).not.toBe(cls);
  });

  it("changes when dimensions change", () => {
    const d768 = computeEmbeddingConfigFingerprint(base);
    const d384 = computeEmbeddingConfigFingerprint({ ...base, dimensions: 384 });
    expect(d768).not.toBe(d384);
  });
});

describe("legacyEmbeddingConfigFingerprint", () => {
  it("matches current fingerprint when prefixes stay off", async () => {
    const { CONFIG } = await import("../../src/config.js");
    const prev = CONFIG.embeddingUseTaskPrefixes;
    CONFIG.embeddingUseTaskPrefixes = false;
    try {
      const legacy = legacyEmbeddingConfigFingerprint(
        CONFIG.embeddingModel,
        CONFIG.embeddingDimensions
      );
      expect(legacy).toBe(computeEmbeddingConfigFingerprint());
    } finally {
      CONFIG.embeddingUseTaskPrefixes = prev;
    }
  });

  it("differs from current fingerprint when prefixes are on", async () => {
    const { CONFIG } = await import("../../src/config.js");
    const prev = CONFIG.embeddingUseTaskPrefixes;
    CONFIG.embeddingUseTaskPrefixes = true;
    try {
      const legacy = legacyEmbeddingConfigFingerprint(
        CONFIG.embeddingModel,
        CONFIG.embeddingDimensions
      );
      expect(legacy).not.toBe(computeEmbeddingConfigFingerprint());
    } finally {
      CONFIG.embeddingUseTaskPrefixes = prev;
    }
  });
});

describe("resolveStoredEmbeddingFingerprint", () => {
  it("returns the stored value when present", () => {
    expect(resolveStoredEmbeddingFingerprint("stored-fp", "model", 768)).toBe("stored-fp");
  });

  it("falls back to legacy when missing", () => {
    expect(resolveStoredEmbeddingFingerprint(undefined, "model-x", 384)).toBe(
      legacyEmbeddingConfigFingerprint("model-x", 384)
    );
  });
});

describe("embeddingModelIdsCompatible", () => {
  it("matches known mirror orgs with the same basename", () => {
    expect(embeddingModelIdsCompatible("baai/bge-m3", "Xenova/bge-m3")).toBe(true);
    expect(embeddingModelIdsCompatible("BAAI/bge-m3", "xenova/bge-m3")).toBe(true);
  });

  it("rejects unknown orgs and bare API names that share a basename", () => {
    expect(embeddingModelIdsCompatible("my-org/bge-m3", "Xenova/bge-m3")).toBe(false);
    expect(
      embeddingModelIdsCompatible("Xenova/text-embedding-ada-002", "text-embedding-ada-002")
    ).toBe(false);
  });
});

describe("embeddingFingerprintsMatch", () => {
  const base = {
    pooling: "cls",
    queryPrefix: "",
    documentPrefix: "",
    useTaskPrefixes: false,
    dtype: "q8",
    dimensions: 1024,
  };

  it("treats baai/bge-m3 and Xenova/bge-m3 as the same vector space", () => {
    const legacy = computeEmbeddingConfigFingerprint({ ...base, model: "baai/bge-m3" });
    const current = computeEmbeddingConfigFingerprint({ ...base, model: "Xenova/bge-m3" });
    expect(legacy).not.toBe(current);
    expect(embeddingFingerprintsMatch(legacy, current)).toBe(true);
  });

  it("rejects a custom org with the same basename", () => {
    const stock = computeEmbeddingConfigFingerprint({ ...base, model: "Xenova/bge-m3" });
    const custom = computeEmbeddingConfigFingerprint({ ...base, model: "my-org/bge-m3" });
    expect(embeddingFingerprintsMatch(stock, custom)).toBe(false);
  });

  it("rejects local Xenova vs bare API model that share a basename", () => {
    const local = computeEmbeddingConfigFingerprint({
      ...base,
      model: "Xenova/text-embedding-ada-002",
      dimensions: 1536,
      pooling: "mean",
      dtype: "",
    });
    const api = computeEmbeddingConfigFingerprint({
      ...base,
      model: "text-embedding-ada-002",
      dimensions: 1536,
      pooling: "mean",
      dtype: "",
    });
    expect(embeddingFingerprintsMatch(local, api)).toBe(false);
  });

  it("rejects prefix or dimension changes even when models alias", () => {
    const baai = computeEmbeddingConfigFingerprint({ ...base, model: "baai/bge-m3" });
    const xenovaPrefixed = computeEmbeddingConfigFingerprint({
      ...base,
      model: "Xenova/bge-m3",
      useTaskPrefixes: true,
    });
    const xenovaDims = computeEmbeddingConfigFingerprint({
      ...base,
      model: "Xenova/bge-m3",
      dimensions: 768,
    });
    expect(embeddingFingerprintsMatch(baai, xenovaPrefixed)).toBe(false);
    expect(embeddingFingerprintsMatch(baai, xenovaDims)).toBe(false);
  });

  it("returns true for identical raw fingerprints without parsing", () => {
    const fp = computeEmbeddingConfigFingerprint({ ...base, model: "Xenova/bge-m3" });
    expect(embeddingFingerprintsMatch(fp, fp)).toBe(true);
  });
});
