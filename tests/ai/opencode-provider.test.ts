import { afterEach, describe, expect, it } from "bun:test";
import {
  clearConnectedProvidersRefresher,
  createV2Client,
  ensureProviderConnected,
  getV2Client,
  isProviderConnected,
  setConnectedProviders,
  setConnectedProvidersRefresher,
  setV2Client,
} from "../../src/ai/opencode-provider.js";
import { schema } from "./opencode-provider.fixtures.js";

describe("connected providers state", () => {
  afterEach(() => {
    setConnectedProviders([]);
    setConnectedProvidersRefresher(undefined);
  });

  it("setConnectedProviders + isProviderConnected reflect known providers", () => {
    setConnectedProviders(["anthropic", "github-copilot"]);
    expect(isProviderConnected("anthropic")).toBe(true);
    expect(isProviderConnected("github-copilot")).toBe(true);
    expect(isProviderConnected("openai")).toBe(false);
  });

  it("setConnectedProviders replaces previous state on each call", () => {
    setConnectedProviders(["anthropic"]);
    setConnectedProviders(["openai"]);
    expect(isProviderConnected("anthropic")).toBe(false);
    expect(isProviderConnected("openai")).toBe(true);
  });

  it("ensureProviderConnected refreshes once on miss and skips on hit", async () => {
    let refreshCalls = 0;
    setConnectedProviders(["opencode"]);
    setConnectedProvidersRefresher(async () => {
      refreshCalls += 1;
      setConnectedProviders(["opencode", "newapi"]);
    });

    expect(await ensureProviderConnected("opencode")).toBe(true);
    expect(refreshCalls).toBe(0);

    expect(await ensureProviderConnected("newapi")).toBe(true);
    expect(refreshCalls).toBe(1);
    expect(await ensureProviderConnected("ghost")).toBe(false);
    expect(refreshCalls).toBe(2);
  });

  it("clearConnectedProvidersRefresher only clears matching identity", async () => {
    let calls = 0;
    const refresher = async () => {
      calls += 1;
      setConnectedProviders(["opencode", "newapi"]);
    };
    const other = async () => {
      calls += 10;
    };
    setConnectedProviders(["opencode"]);
    setConnectedProvidersRefresher(refresher);

    clearConnectedProvidersRefresher(other);
    expect(await ensureProviderConnected("newapi")).toBe(true);
    expect(calls).toBe(1);

    clearConnectedProvidersRefresher(refresher);
    setConnectedProviders(["opencode"]);
    expect(await ensureProviderConnected("newapi")).toBe(false);
    expect(calls).toBe(1);
  });
});

describe("v2 client cache", () => {
  it("setV2Client + getV2Client roundtrip", () => {
    const client = createV2Client("http://127.0.0.1:9999");
    setV2Client(client);
    expect(getV2Client()).toBe(client);
  });

  it("createV2Client accepts URL objects", () => {
    const client = createV2Client(new URL("http://127.0.0.1:9999"));
    expect(client).toBeDefined();
    expect(typeof client.session.create).toBe("function");
    expect(typeof client.session.prompt).toBe("function");
    expect(typeof client.session.delete).toBe("function");
  });

  it("setV2Client enables SDK structured output without createV2Client", async () => {
    const mod = await import(`../../src/ai/opencode-provider.js?cachebust=${Math.random()}`);
    const calls: string[] = [];
    const client = {
      session: {
        create: async () => {
          calls.push("create");
          return { data: { id: "ses_sdk_native" } };
        },
        prompt: async () => {
          calls.push("prompt");
          return {
            data: {
              info: { structured_output: { topic: "native-v2", count: 1 } },
              parts: [],
            },
          };
        },
        delete: async () => {
          calls.push("delete");
        },
      },
    };

    mod.setV2Client(client);
    const result = await mod.generateStructuredOutput({
      client,
      providerID: "github-copilot",
      modelID: "gpt-4o-mini",
      systemPrompt: "s",
      userPrompt: "u",
      schema,
    });

    expect(result).toEqual({ topic: "native-v2", count: 1 });
    expect(calls).toEqual(["create", "prompt", "delete"]);
  });
});
