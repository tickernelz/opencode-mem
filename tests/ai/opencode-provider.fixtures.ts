import {
  resetHostFetch,
  resetInternalStructuredSessions,
  setStructuredOutputTimeoutConfig,
  setStructuredOutputTimeoutMsForTests,
} from "../../src/ai/opencode-provider.js";
import { z } from "zod";
export const schema = z.object({
  topic: z.string(),
  count: z.number(),
});

export interface FetchCall {
  url: string;
  method: string;
  body: unknown;
}

export function installFetchMock(
  responder: (call: FetchCall) => { status?: number; body: unknown }
): {
  calls: FetchCall[];
  restore: () => void;
} {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req =
      input instanceof Request
        ? input
        : new Request(typeof input === "string" ? input : input.toString(), init);
    const url = req.url;
    const method = req.method.toUpperCase();
    let body: unknown = undefined;
    if (method !== "GET" && method !== "HEAD") {
      try {
        const text = await req.text();
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = undefined;
      }
    }
    const call: FetchCall = { url, method, body };
    calls.push(call);
    const { status = 200, body: respBody } = responder(call);
    return new Response(JSON.stringify(respBody), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

export function resetStructuredOutputState() {
  resetHostFetch();
  resetInternalStructuredSessions();
  setStructuredOutputTimeoutConfig(90_000);
  setStructuredOutputTimeoutMsForTests(undefined);
}
