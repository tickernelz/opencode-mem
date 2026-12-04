import { describe, expect, it } from "bun:test";
import {
  dedupeProviderModelsById,
  normalizeProviderDirectory,
} from "../../src/server/api-handlers.js";

describe("model provider catalog dedupe", () => {
  it("keeps the first model entry per id", () => {
    const models = dedupeProviderModelsById([
      { id: "openai/gpt-5", name: "GPT-5" },
      { id: "openai/gpt-5", name: "GPT-5 Flex" },
      { id: "openai/gpt-5-mini", name: "GPT-5 Mini Fast" },
      { id: "openai/gpt-5-mini", name: "GPT-5 Mini" },
      { id: "openai/gpt-5-mini", name: "GPT-5 Mini Flex" },
      { id: "  ", name: "blank" },
    ]);

    expect(models).toEqual([
      { id: "openai/gpt-5", name: "GPT-5" },
      { id: "openai/gpt-5-mini", name: "GPT-5 Mini Fast" },
    ]);
  });

  it("normalizes every provider in the directory", () => {
    const providers = normalizeProviderDirectory([
      {
        id: "vercel",
        name: "Vercel",
        connected: true,
        models: [
          { id: "openai/gpt-5", name: "GPT-5" },
          { id: "openai/gpt-5", name: "GPT-5 Flex" },
        ],
      },
    ]);

    expect(providers[0]?.models).toEqual([{ id: "openai/gpt-5", name: "GPT-5" }]);
  });
});
