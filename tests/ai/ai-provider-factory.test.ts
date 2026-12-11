import { expect, it } from "bun:test";
import { AIProviderFactory } from "../../src/ai/ai-provider-factory.js";

type RuntimeProviderId = Parameters<typeof AIProviderFactory.createProvider>[0];

it("lists only the four built-in protocol providers", () => {
  expect([...AIProviderFactory.getSupportedProviders()].sort()).toEqual([
    "anthropic",
    "minimax",
    "openai-chat",
    "openai-responses",
  ]);
});

it("rejects a legacy provider ID passed directly at runtime", () => {
  const legacyId = "atlas-cloud" as RuntimeProviderId;
  expect(() =>
    AIProviderFactory.createProvider(legacyId, {
      model: "custom-model",
      apiUrl: "https://proxy.example.com/v1",
      apiKey: "sk-test",
    })
  ).toThrow(/atlas-cloud/);
});
