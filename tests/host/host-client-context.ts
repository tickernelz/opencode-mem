export function createContext(overrides: Record<string, unknown> = {}) {
  return {
    location: {
      directory: "/workspace/project",
      project: { id: "project", directory: "/workspace/project", canonical: "project" },
    },
    // Native v2 context contract: ctx.provider.list() -> { location, data }
    // with ProviderInfo rows (id + activation). The host client derives
    // connectivity from this directory, not from model.list.
    provider: {
      list: async () => ({
        location: { directory: "/workspace/project" },
        data: [
          { id: "anthropic", name: "Anthropic", activation: "enabled", package: "anthropic" },
          { id: "openai", name: "OpenAI", activation: "enabled", package: "openai" },
        ],
      }),
    },
    model: {
      list: async () => ({
        data: [
          { providerID: "anthropic", id: "claude" },
          { providerID: "anthropic", id: "claude-fast" },
          { providerID: "openai", id: "gpt" },
        ],
      }),
    },
    generate: {
      text: async () => ({ text: '{"summary":"done","tags":["v2"]}' }),
    },
    session: {
      get: async () => ({ id: "ses", location: { directory: "/workspace/project" } }),
      context: async () => [],
      synthetic: async (input: unknown) => input,
      prompt: async (input: unknown) => input,
      interrupt: async () => ({ interrupted: true }),
    },
    ...overrides,
  } as any;
}
