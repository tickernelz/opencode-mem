/**
 * Structured output via the opencode HTTP server.
 *
 * Replaces the older auth.json/OAuth-juggling flow. Instead of forging
 * requests to provider HTTP endpoints ourselves, we delegate to the
 * running opencode server: it already owns the user's auth (any provider,
 * including github-copilot personal/business), token refresh, and provider
 * routing.
 *
 * Per call we create a transient session, prompt it with a JSON schema,
 * then delete the session so it does not pollute the user's TUI session
 * list.
 *
 * Internal capture sessions are least-privilege (issue #189): ordinary
 * agent tools are denied, only StructuredOutput is allowed, a dedicated
 * agent caps steps, and a hard timeout fails closed.
 *
 * The primary transport is the authenticated v2 SDK client initialized from
 * the plugin host's client configuration. A raw fetch fallback remains for
 * older SDK builds that do not expose the v2 session methods.
 */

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
  type MessageV2WithParts,
  type SdkStructuredOutputArgs,
  shouldUseOpencodeTextJson,
} from "./opencode-structured-session.js";
import type { z } from "zod";
import type { MemOpencodeClient } from "../host/mem-host.js";
import {
  trackInternalCaptureSession,
  untrackInternalCaptureSession,
} from "./internal-capture-sessions.js";
import { createLazyV2Client, type HostTransport } from "./opencode-sdk-client.js";

import { diagnosticUrl, responseStatus } from "./opencode-diagnostics.js";
import { resolveOpencodeModelRef } from "./opencode-model.js";
export * from "./opencode-model.js";
import {
  hostFetch,
  generateJsonSchemaViaFetch,
  generateTextJsonViaFetch,
} from "./opencode-fetch.js";
export { setHostFetch, resetHostFetch } from "./opencode-fetch.js";
export {
  STRUCTURED_OUTPUT_AGENT,
  STRUCTURED_OUTPUT_MAX_STEPS,
  STRUCTURED_OUTPUT_DEFAULT_RETRY_COUNT,
  setStructuredOutputTimeoutMsForTests,
  setStructuredOutputTimeoutConfig,
  STRUCTURED_OUTPUT_PERMISSIONS,
  STRUCTURED_OUTPUT_TOOLS,
  STRUCTURED_OUTPUT_METADATA,
  isInternalStructuredSession,
  resetInternalStructuredSessions,
  noteStructuredOutputStep,
  takeStructuredOutputStepAbortError,
  shouldUseOpencodeTextJson,
} from "./opencode-structured-session.js";
let _connectedProviders: Set<string> = new Set();
let _v2Client: MemOpencodeClient | undefined;
let _v2BaseUrl: string | undefined;
let _useSdkTransport = false;
// Registered by the plugin init so a gate miss can force one provider-directory
// refresh before failing (late host provider registration).
let _connectedProvidersRefresher: (() => Promise<void>) | undefined;

export function setConnectedProviders(providers: string[]): void {
  _connectedProviders = new Set(providers);
}

/** Provider directory snapshot (id, display name, models) for config UIs. */
export type ProviderCatalogEntry = {
  id: string;
  name: string;
  models: Array<{ id: string; name: string }>;
};

let _providerCatalog: ProviderCatalogEntry[] = [];

export function setProviderCatalog(providers: ProviderCatalogEntry[]): void {
  _providerCatalog = providers;
}

export function getProviderCatalog(): ProviderCatalogEntry[] {
  return _providerCatalog;
}

export function isProviderConnected(providerName: string): boolean {
  return _connectedProviders.has(providerName);
}

/** Register (or clear) the refresh callback used by ensureProviderConnected. */
export function setConnectedProvidersRefresher(refresher?: () => Promise<void>): void {
  _connectedProvidersRefresher = refresher;
}

/** Clear the refresh callback only if it is still the one being disposed. */
export function clearConnectedProvidersRefresher(refresher: () => Promise<void>): void {
  if (_connectedProvidersRefresher === refresher) _connectedProvidersRefresher = undefined;
}

/**
 * Refresh-on-miss for the connectivity gate: when a provider id is missing
 * from the snapshot and a refresher is registered, await one refresh and
 * re-check. Returns the re-checked connectivity; never refreshes twice for
 * the same call and never throws (refresh errors are logged by the refresher).
 */
export async function ensureProviderConnected(providerName: string): Promise<boolean> {
  if (_connectedProviders.has(providerName)) return true;
  const refresher = _connectedProvidersRefresher;
  if (!refresher) return false;
  try {
    await refresher();
  } catch {
    // The refresher logs; a failed refresh keeps the previous set.
  }
  return _connectedProviders.has(providerName);
}

export function setV2Client(client: MemOpencodeClient): void {
  _v2Client = client;
  // Native v2 adapters pass a session-capable client without a server URL.
  // Enable the SDK transport path so structured output does not require createV2Client.
  if (hasV2SessionClient(client)) {
    _useSdkTransport = true;
  }
}

export function getV2Client(): MemOpencodeClient | undefined {
  return _v2Client;
}

export function createV2Client(
  serverUrl: URL | string,
  transport?: HostTransport
): MemOpencodeClient {
  const baseUrl = typeof serverUrl === "string" ? serverUrl : serverUrl.toString();
  const activeTransport = transport ?? (hostFetch ? { fetch: hostFetch } : undefined);
  _v2BaseUrl = baseUrl;
  _useSdkTransport = Boolean(activeTransport?.fetch || activeTransport?.headers);
  return createLazyV2Client(baseUrl, activeTransport);
}

export interface StructuredOutputOptions<T> {
  client: MemOpencodeClient;
  providerID: string;
  modelID: string;
  /** Optional reasoning variant forwarded to the session prompt / Generate API. */
  variant?: string;
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  directory?: string;
  retryCount?: number;
}

/**
 * Generate one structured completion via opencode's HTTP API.
 *
 * Prefer `format: json_schema` (forced StructuredOutput). For Anthropic /
 * opencode-claude-auth (`providerID` anthropic), use auth-preserving text JSON
 * instead — forced tools commonly loop until timeout (#278).
 *
 * Throws on: session.create failure, prompt failure, AssistantMessage.error,
 * missing structured/text JSON, timeout, or final Zod validation failure.
 */
export async function generateStructuredOutput<T>(opts: StructuredOutputOptions<T>): Promise<T> {
  const resolved = resolveOpencodeModelRef({
    providerID: opts.providerID,
    modelID: opts.modelID,
  });
  const { client, systemPrompt, userPrompt, schema, directory, retryCount, variant } = opts;
  const { providerID, modelID } = resolved;

  const jsonSchema =
    (
      schema as unknown as {
        toJSONSchema?: () => Record<string, unknown>;
      }
    ).toJSONSchema?.() ?? (await import("zod")).z.toJSONSchema(schema);

  const args: SdkStructuredOutputArgs<T> = {
    providerID,
    modelID,
    variant,
    systemPrompt,
    userPrompt,
    directory,
    retryCount,
    jsonSchema,
    schema,
  };

  const useTextJson = shouldUseOpencodeTextJson(providerID);

  if (_useSdkTransport && hasV2SessionClient(client)) {
    return useTextJson
      ? generateTextJsonViaSdkClient(client, args)
      : generateViaSdkClient(client, args);
  }

  const baseUrl = _v2BaseUrl;
  if (!baseUrl) {
    throw new Error(
      "opencode-mem: v2 server base URL not initialized; call createV2Client(serverUrl) first"
    );
  }
  const base = stripTrailingSlash(baseUrl);
  return useTextJson
    ? generateTextJsonViaFetch(base, args)
    : generateJsonSchemaViaFetch(base, args);
}

type V2SessionClient = {
  session: {
    create(parameters?: Record<string, unknown>): Promise<unknown>;
    prompt(parameters: Record<string, unknown>): Promise<unknown>;
    delete(parameters: Record<string, unknown>): Promise<unknown>;
    abort?(parameters: Record<string, unknown>): Promise<unknown>;
  };
};

function hasV2SessionClient(
  client: MemOpencodeClient
): client is MemOpencodeClient & V2SessionClient {
  const session = (client as unknown as { session?: unknown }).session;
  if (typeof session !== "object" || session === null) return false;
  const candidate = session as Record<string, unknown>;
  return (
    typeof candidate.create === "function" &&
    typeof candidate.prompt === "function" &&
    typeof candidate.delete === "function"
  );
}

async function generateViaSdkClient<T>(
  client: MemOpencodeClient & V2SessionClient,
  args: SdkStructuredOutputArgs<T>
): Promise<T> {
  const createdResponse = await client.session.create({
    ...sessionCreateBody(),
    ...(args.directory ? { directory: args.directory } : {}),
  });
  const created = readSdkData<{ id?: string }>(createdResponse, "POST /session");
  if (!created.id) {
    throw new Error(
      "opencode-mem: session.create returned no session id; cannot generate structured output"
    );
  }

  const sessionID = created.id;
  trackInternalCaptureSession(sessionID);
  markInternalSession(sessionID);
  try {
    const promptResponse = await withStructuredOutputTimeout(
      () =>
        client.session.prompt({
          sessionID,
          ...(args.directory ? { directory: args.directory } : {}),
          ...sessionPromptFields(args),
        }),
      () =>
        client.session.abort?.({
          sessionID,
          ...(args.directory ? { directory: args.directory } : {}),
        })
    );
    const data = readSdkData<MessageV2WithParts>(promptResponse, "POST /session/{id}/message");
    if (!data.info) {
      throw new Error("opencode-mem: prompt response missing `info`");
    }
    if (data.info.error) {
      throw new Error(
        `opencode-mem: opencode reported ${data.info.error.name}: ${formatAssistantError(data.info.error)}`
      );
    }

    const structuredOutput = data.info.structured_output ?? data.info.structured;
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
      await client.session.delete({
        sessionID,
        ...(args.directory ? { directory: args.directory } : {}),
      });
    } catch {
      // Best-effort cleanup for the transient capture session.
    } finally {
      untrackInternalCaptureSession(sessionID);
    }
  }
}

async function generateTextJsonViaSdkClient<T>(
  client: MemOpencodeClient & V2SessionClient,
  args: SdkStructuredOutputArgs<T>
): Promise<T> {
  const createdResponse = await client.session.create({
    ...sessionCreateBody(),
    ...(args.directory ? { directory: args.directory } : {}),
  });
  const created = readSdkData<{ id?: string }>(createdResponse, "POST /session");
  if (!created.id) {
    throw new Error(
      "opencode-mem: session.create returned no session id; cannot generate structured output"
    );
  }

  const sessionID = created.id;
  trackInternalCaptureSession(sessionID);
  markInternalSession(sessionID);
  try {
    const promptResponse = await withStructuredOutputTimeout(
      () =>
        client.session.prompt({
          sessionID,
          ...(args.directory ? { directory: args.directory } : {}),
          ...sessionTextJsonPromptFields(args),
        }),
      () =>
        client.session.abort?.({
          sessionID,
          ...(args.directory ? { directory: args.directory } : {}),
        })
    );
    const data = readSdkData<MessageV2WithParts>(promptResponse, "POST /session/{id}/message");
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
      await client.session.delete({
        sessionID,
        ...(args.directory ? { directory: args.directory } : {}),
      });
    } catch {
      // Best-effort cleanup for the transient capture session.
    } finally {
      untrackInternalCaptureSession(sessionID);
    }
  }
}

function readSdkData<T>(response: unknown, label: string): T {
  const result = response as
    { data?: T; error?: unknown; request?: Request; response?: Response } | undefined;
  if (result?.error !== undefined) {
    const status = result.response ? ` (${responseStatus(result.response)})` : "";
    const responseUrl = result.response?.url || result.request?.url;
    const url = responseUrl ? diagnosticUrl(responseUrl) : "the authenticated client";
    throw new Error(
      `opencode-mem: opencode ${label} failed at ${url}${status}: <redacted response body>`
    );
  }
  if (result?.data === undefined) {
    throw new Error(`opencode-mem: opencode ${label} returned no response data`);
  }
  return result.data;
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}
