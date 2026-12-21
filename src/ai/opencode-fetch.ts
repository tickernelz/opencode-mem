import {
  markInternalSession,
  unmarkInternalSession,
  preferStepAbortError,
  sessionCreateBody,
  sessionPromptFields,
  sessionTextJsonPromptFields,
  extractAssistantText,
  parseJsonFromAssistantText,
  withStructuredOutputTimeout,
  formatAssistantError,
  type AssistantInfo,
  type MessageV2WithParts,
  type SdkStructuredOutputArgs,
} from "./opencode-structured-session.js";
import {
  diagnosticUrl,
  readJson,
  responseStatus,
  type FetchEndpoint,
} from "./opencode-diagnostics.js";
import {
  trackInternalCaptureSession,
  untrackInternalCaptureSession,
} from "./internal-capture-sessions.js";
export let hostFetch: typeof fetch | undefined;
export function setHostFetch(customFetch: typeof fetch): void {
  hostFetch = customFetch;
}

export function resetHostFetch(): void {
  hostFetch = undefined;
}

export async function generateJsonSchemaViaFetch<T>(
  base: string,
  args: SdkStructuredOutputArgs<T>
): Promise<T> {
  const sessionID = await createSession(base, args.directory);
  markInternalSession(sessionID);
  try {
    const info = await withStructuredOutputTimeout(
      () =>
        promptSession(base, {
          sessionID,
          directory: args.directory,
          providerID: args.providerID,
          modelID: args.modelID,
          variant: args.variant,
          systemPrompt: args.systemPrompt,
          userPrompt: args.userPrompt,
          jsonSchema: args.jsonSchema,
          retryCount: args.retryCount,
        }),
      () => abortSession(base, sessionID, args.directory)
    );

    if (info.error) {
      throw new Error(
        `opencode-mem: opencode reported ${info.error.name}: ${formatAssistantError(info.error)}`
      );
    }

    const structuredOutput = info.structured_output ?? info.structured;
    if (structuredOutput === undefined || structuredOutput === null) {
      throw new Error(
        "opencode-mem: opencode returned no structured output (info.structured_output/info.structured were empty)"
      );
    }

    return args.schema.parse(structuredOutput);
  } catch (error) {
    preferStepAbortError(sessionID, error);
    throw error;
  } finally {
    unmarkInternalSession(sessionID);
    try {
      await deleteSession(base, sessionID, args.directory);
    } catch {
      // intentionally swallowed
    } finally {
      untrackInternalCaptureSession(sessionID);
    }
  }
}

export async function generateTextJsonViaFetch<T>(
  base: string,
  args: SdkStructuredOutputArgs<T>
): Promise<T> {
  const sessionID = await createSession(base, args.directory);
  markInternalSession(sessionID);
  try {
    const data = await withStructuredOutputTimeout(
      () =>
        promptSessionRaw(base, {
          sessionID,
          directory: args.directory,
          body: sessionTextJsonPromptFields(args),
        }),
      () => abortSession(base, sessionID, args.directory)
    );

    if (!data.info) {
      throw new Error("opencode-mem: prompt response missing `info`");
    }
    if (data.info.error) {
      throw new Error(
        `opencode-mem: opencode reported ${data.info.error.name}: ${formatAssistantError(data.info.error)}`
      );
    }

    const rawText = extractAssistantText(Array.isArray(data.parts) ? data.parts : []);
    return args.schema.parse(parseJsonFromAssistantText(rawText));
  } catch (error) {
    preferStepAbortError(sessionID, error);
    throw error;
  } finally {
    unmarkInternalSession(sessionID);
    try {
      await deleteSession(base, sessionID, args.directory);
    } catch {
      // intentionally swallowed
    } finally {
      untrackInternalCaptureSession(sessionID);
    }
  }
}

function buildQuery(directory?: string): string {
  if (!directory) return "";
  return `?directory=${encodeURIComponent(directory)}`;
}

async function fetchJson<T>(endpoint: FetchEndpoint, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await activeFetch()(new Request(endpoint.url, init));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `opencode-mem: failed to fetch ${endpoint.label} at ${diagnosticUrl(endpoint.url)}: ${message}`,
      { cause: error }
    );
  }

  return readJson<T>(res, endpoint);
}

async function createSession(base: string, directory?: string): Promise<string> {
  const url = `${base}/session${buildQuery(directory)}`;
  const body = await fetchJson<{ id?: string }>(
    { label: "POST /session", url },
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sessionCreateBody()),
    }
  );
  if (!body.id) {
    throw new Error(
      "opencode-mem: session.create returned no session id; cannot generate structured output"
    );
  }
  trackInternalCaptureSession(body.id);
  return body.id;
}

interface PromptSessionArgs {
  sessionID: string;
  directory?: string;
  providerID: string;
  modelID: string;
  variant?: string;
  systemPrompt: string;
  userPrompt: string;
  jsonSchema: Record<string, unknown>;
  retryCount?: number;
}

async function promptSession(base: string, args: PromptSessionArgs): Promise<AssistantInfo> {
  const data = await promptSessionRaw(base, {
    sessionID: args.sessionID,
    directory: args.directory,
    body: sessionPromptFields(args),
  });
  if (!data.info) {
    throw new Error("opencode-mem: prompt response missing `info`");
  }
  return data.info;
}

async function promptSessionRaw(
  base: string,
  args: { sessionID: string; directory?: string; body: Record<string, unknown> }
): Promise<MessageV2WithParts> {
  const url = `${base}/session/${encodeURIComponent(args.sessionID)}/message${buildQuery(args.directory)}`;
  return fetchJson<MessageV2WithParts>(
    { label: "POST /session/{id}/message", url },
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args.body),
    }
  );
}

async function abortSession(base: string, sessionID: string, directory?: string): Promise<void> {
  const url = `${base}/session/${encodeURIComponent(sessionID)}/abort${buildQuery(directory)}`;
  try {
    await activeFetch()(new Request(url, { method: "POST" }));
  } catch {
    // best-effort
  }
}

async function deleteSession(base: string, sessionID: string, directory?: string): Promise<void> {
  const url = `${base}/session/${encodeURIComponent(sessionID)}${buildQuery(directory)}`;
  let res: Response;
  try {
    res = await activeFetch()(new Request(url, { method: "DELETE" }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `opencode-mem: failed to fetch DELETE /session/{id} at ${diagnosticUrl(url)}: ${message}`,
      { cause: error }
    );
  }
  // DELETE /session/:id returns boolean. We only care that it ran; failures
  // are swallowed at the call site.
  if (!res.ok) {
    throw new Error(
      `opencode-mem: opencode DELETE /session/{id} failed at ${diagnosticUrl(url)} (${responseStatus(res)})`
    );
  }
}

function activeFetch(): typeof fetch {
  return hostFetch ?? globalThis.fetch;
}
