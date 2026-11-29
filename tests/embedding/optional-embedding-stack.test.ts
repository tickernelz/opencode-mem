import { describe, expect, it } from "bun:test";
import {
  OPTIONAL_EMBEDDING_PACKAGES,
  PRUNEABLE_LOCAL_EMBEDDING_PATHS,
  formatMissingOptionalEmbeddingStackError,
  formatMissingOptionalEmbeddingStackHint,
  isMissingOptionalEmbeddingPackageError,
} from "../../src/embedding/optional-embedding-stack.js";

describe("optional embedding stack messaging (#525)", () => {
  it("lists the optional local embedding packages", () => {
    expect(OPTIONAL_EMBEDDING_PACKAGES).toEqual(["@huggingface/transformers", "onnxruntime-node"]);
  });

  it("builds prune paths without hardcoding a single literal import path", () => {
    expect(PRUNEABLE_LOCAL_EMBEDDING_PATHS).toEqual([
      "node_modules/@huggingface/transformers",
      "node_modules/onnxruntime-node",
      "node_modules/onnxruntime-web",
    ]);
  });

  it("mentions prune paths, Turso caution, and remote embedding config in the hint", () => {
    const hint = formatMissingOptionalEmbeddingStackHint();
    expect(hint).toContain("--omit=optional");
    expect(hint).toContain("Turso");
    expect(hint).toContain("embeddingApiUrl");
    expect(hint).toContain("embeddingApiKey");
    expect(hint).toContain("@huggingface/transformers");
    expect(hint).toContain("onnxruntime-node");
    expect(hint).toContain("onnxruntime-web");
    expect(hint).toContain("node_modules/@huggingface/transformers");
  });

  it("formats a missing-package error with the shared hint", () => {
    const message = formatMissingOptionalEmbeddingStackError(
      "onnxruntime-node",
      "Cannot find module 'onnxruntime-node'"
    );
    expect(message).toContain('Cannot load optional local embedding package "onnxruntime-node"');
    expect(message).toContain("Cannot find module 'onnxruntime-node'");
    expect(message).toContain("Turso");
  });

  it("detects missing-module style errors", () => {
    expect(
      isMissingOptionalEmbeddingPackageError(new Error("Cannot find module 'onnxruntime-node'"))
    ).toBe(true);
    expect(isMissingOptionalEmbeddingPackageError(new Error("ENOENT: no such file"))).toBe(false);
  });
});
