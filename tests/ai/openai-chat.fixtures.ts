import { OpenAIChatCompletionProvider } from "../../src/ai/providers/openai-chat-completion.js";
import type { AIMessage } from "../../src/ai/session/session-types.js";
import type { ChatCompletionTool } from "../../src/ai/tools/tool-schema.js";

export const toolSchema: ChatCompletionTool = {
  type: "function",
  function: {
    name: "save_memories",
    description: "Save memories",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
};

class FakeSessionManager {
  private readonly session = { id: "session-1" };
  private readonly messages: any[] = [];

  getSession(): any {
    return null;
  }

  createSession(): any {
    return this.session;
  }

  getMessages(): any[] {
    return this.messages;
  }

  getLastSequence(): number {
    return this.messages.length - 1;
  }

  addMessage(message: any): void {
    this.messages.push(message);
  }
}

class TestableOpenAIChatCompletionProvider extends OpenAIChatCompletionProvider {
  filterMessages(messages: AIMessage[]): AIMessage[] {
    return this.filterIncompleteToolCallSequences(messages);
  }
}

export function makeProvider(config: Record<string, unknown> = {}) {
  return new OpenAIChatCompletionProvider(
    { model: "gpt-4o-mini", apiUrl: "", apiKey: "test-key", ...config },
    new FakeSessionManager() as any
  );
}

export function makeTestableProvider(config: Record<string, unknown> = {}) {
  return new TestableOpenAIChatCompletionProvider(
    { model: "gpt-4o-mini", apiUrl: "", apiKey: "test-key", ...config },
    new FakeSessionManager() as any
  );
}

export function makeFetch(response: {
  ok?: boolean;
  status?: number;
  statusText?: string;
  body?: unknown;
}) {
  const textBody =
    typeof response.body === "string" ? response.body : JSON.stringify(response.body ?? "error");
  const jsonBody = typeof response.body === "string" ? {} : (response.body ?? {});
  return (async (_input: RequestInfo | URL, _init?: RequestInit) => {
    return {
      ok: response.ok ?? false,
      status: response.status ?? 400,
      statusText: response.statusText ?? "Bad Request",
      text: async () => textBody,
      json: async () => jsonBody,
    } as Response;
  }) as typeof fetch;
}
