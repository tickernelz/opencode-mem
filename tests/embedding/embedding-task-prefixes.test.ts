import { afterEach, beforeEach, describe, it, expect } from "bun:test";
import { CONFIG } from "../../src/config.js";
import {
  applyEmbeddingTaskPrefix,
  resolveEmbeddingTaskPrefix,
} from "../../src/embedding/embedding.js";

describe("resolveEmbeddingTaskPrefix", () => {
  it("returns empty when prefixes are disabled and no custom prefix is set", () => {
    expect(resolveEmbeddingTaskPrefix("document", { useTaskPrefixes: false })).toBe("");
    expect(resolveEmbeddingTaskPrefix("query", { useTaskPrefixes: false })).toBe("");
  });

  it("returns Nomic prefixes when useTaskPrefixes is true", () => {
    expect(resolveEmbeddingTaskPrefix("document", { useTaskPrefixes: true })).toBe(
      "search_document: "
    );
    expect(resolveEmbeddingTaskPrefix("query", { useTaskPrefixes: true })).toBe("search_query: ");
  });

  it("prefers custom prefixes over Nomic", () => {
    expect(
      resolveEmbeddingTaskPrefix("query", {
        useTaskPrefixes: true,
        queryPrefix: "query: ",
      })
    ).toBe("query: ");
    expect(
      resolveEmbeddingTaskPrefix("document", {
        useTaskPrefixes: true,
        documentPrefix: "passage: ",
      })
    ).toBe("passage: ");
  });

  it("treats an explicit empty custom prefix as no prefix", () => {
    expect(
      resolveEmbeddingTaskPrefix("query", {
        useTaskPrefixes: true,
        queryPrefix: "",
      })
    ).toBe("");
  });
});

describe("applyEmbeddingTaskPrefix", () => {
  let restorePrefixes: () => void;
  afterEach(() => restorePrefixes());
  beforeEach(() => {
    // Omitted options inherit global presets; even an empty prefix overrides Nomic.
    const config = CONFIG;
    const { embeddingQueryPrefix, embeddingDocumentPrefix } = config;
    config.embeddingQueryPrefix = undefined;
    config.embeddingDocumentPrefix = undefined;
    restorePrefixes = () => {
      config.embeddingQueryPrefix = embeddingQueryPrefix;
      config.embeddingDocumentPrefix = embeddingDocumentPrefix;
    };
  });
  it("returns text unchanged when prefixes are disabled", () => {
    expect(
      applyEmbeddingTaskPrefix("hello", { task: "document" }, { useTaskPrefixes: false })
    ).toBe("hello");
    expect(applyEmbeddingTaskPrefix("hello", { task: "query" }, { useTaskPrefixes: false })).toBe(
      "hello"
    );
  });

  it("returns text unchanged when no task is provided", () => {
    expect(applyEmbeddingTaskPrefix("hello", undefined, { useTaskPrefixes: true })).toBe("hello");
    expect(applyEmbeddingTaskPrefix("hello", {}, { useTaskPrefixes: true })).toBe("hello");
  });

  it("applies search_document prefix for document task", () => {
    expect(applyEmbeddingTaskPrefix("hello", { task: "document" }, { useTaskPrefixes: true })).toBe(
      "search_document: hello"
    );
  });

  it("applies search_query prefix for query task", () => {
    expect(applyEmbeddingTaskPrefix("hello", { task: "query" }, { useTaskPrefixes: true })).toBe(
      "search_query: hello"
    );
  });

  it("keeps document and query cache keys distinct for the same text", () => {
    const opts = { useTaskPrefixes: true };
    const documentKey = applyEmbeddingTaskPrefix("same", { task: "document" }, opts);
    const queryKey = applyEmbeddingTaskPrefix("same", { task: "query" }, opts);
    expect(documentKey).not.toBe(queryKey);
    expect(documentKey).toBe("search_document: same");
    expect(queryKey).toBe("search_query: same");
  });

  it("does not double-prefix an already prefixed string", () => {
    expect(
      applyEmbeddingTaskPrefix(
        "search_document: hello",
        { task: "document" },
        { useTaskPrefixes: true }
      )
    ).toBe("search_document: hello");
    expect(
      applyEmbeddingTaskPrefix("search_query: hello", { task: "query" }, { useTaskPrefixes: true })
    ).toBe("search_query: hello");
  });

  it("applies custom prefixes from options object", () => {
    expect(
      applyEmbeddingTaskPrefix(
        "hello",
        { task: "query" },
        {
          useTaskPrefixes: false,
          queryPrefix: "query: ",
          documentPrefix: "passage: ",
        }
      )
    ).toBe("query: hello");
    expect(
      applyEmbeddingTaskPrefix(
        "hello",
        { task: "document" },
        {
          useTaskPrefixes: false,
          queryPrefix: "query: ",
          documentPrefix: "passage: ",
        }
      )
    ).toBe("passage: hello");
  });

  it("skips prefixing when custom prefix is empty even if Nomic is enabled", () => {
    expect(
      applyEmbeddingTaskPrefix(
        "hello",
        { task: "query" },
        {
          useTaskPrefixes: true,
          queryPrefix: "",
        }
      )
    ).toBe("hello");
  });
});
