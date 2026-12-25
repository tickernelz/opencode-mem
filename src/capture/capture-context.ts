import { sanitizeMemoryContent, sanitizeMemoryField } from "../memory/privacy.js";
import { CONFIG } from "../config.js";
import { truncateToMaxBytes, utf8ByteLength } from "../shared/utils/context-limit.js";
import {
  buildToolEvidenceBlock,
  extractToolOutcome,
  MAX_CAPTURE_TOOL_CALLS,
  type ToolCallInfo,
} from "./capture-tool-evidence.js";
import { filterInjectedParts } from "./injected-prompt-filter.js";

const MAX_TOOL_INPUT_LENGTH = 100;
const DEFAULT_AUTO_CAPTURE_MAX_CONTEXT_BYTES = 131072;
const CONTEXT_TRUNCATION_MARKER = "\n[... truncated to autoCaptureMaxContextBytes ...]\n";
const SUMMARY_REQUEST_OVERHEAD_BYTES = 1024;
const SUMMARY_OUTPUT_RESERVE_BYTES = 16384;
const SUMMARY_ANALYSIS_SUFFIX = `Analyze this conversation. If it contains technical work (code, bugs, features, decisions), create a concise summary and relevant tags. If it's non-technical (greetings, casual chat, incomplete requests), return type="skip" with empty summary.`;

/**
 * Background results, restarts and changed skills reach the transcript as user messages too, and
 * the assistant goes on with the same request after them. Only a message that the prompt hook
 * records as a prompt of its own ends the answer to the previous one.
 */
function isAuthoredPrompt(message: any): boolean {
  if (message.info?.role !== "user") return false;
  const parts = message.parts ?? [];
  const { filterInjectedPrompts, injectionMarkers } = CONFIG.chatMessage ?? {};
  const markers = filterInjectedPrompts === false ? [] : injectionMarkers;
  return parts.length === 0 || filterInjectedParts(parts, markers).length > 0;
}

function getAIResponseMessages(messages: any[], promptMessageId: string): any[] | null {
  const promptIndex = messages.findIndex((m: any) => m.info?.id === promptMessageId);
  if (promptIndex === -1) return null;

  const responseMessages: any[] = [];
  for (const message of messages.slice(promptIndex + 1)) {
    if (isAuthoredPrompt(message)) break;
    responseMessages.push(message);
  }
  return responseMessages;
}

/** How much the assistant wrote and called. Tool output that the host clears later does not count. */
function getAnswerSize(window: any[]): number {
  let size = 0;
  for (const { info, parts } of window) {
    if (info?.role !== "assistant" || info.summary || !Array.isArray(parts)) continue;
    for (const part of parts) {
      if (part.type === "tool") size += 1;
      else if (part.type === "text") size += part.text?.length ?? 0;
    }
  }
  return size;
}

/** A background command or agent reports its result in a notice: evidence like any tool outcome. */
function asToolResult(message: any): any {
  const text = message.parts?.[0]?.text;
  if (message.info?.role !== "user" || !text?.startsWith("<background-result")) return message;
  const state = { status: "completed", output: text };
  return {
    info: { ...message.info, role: "assistant" },
    parts: [{ type: "tool", id: message.info.id, name: "background result", state }],
  };
}

export function getPromptResponse(messages: any[], messageId: string) {
  const window = getAIResponseMessages(messages, messageId) ?? [];
  const size = getAnswerSize(window);
  if (size === 0) return;
  const content = extractAIContent(window.map(asToolResult));
  if (content.textResponses.length || content.toolCalls.length) return { ...content, size };
}

export function extractAIContent(messages: any[]): {
  textResponses: string[];
  toolCalls: ToolCallInfo[];
} {
  const textResponses: string[] = [];
  const toolCalls: ToolCallInfo[] = [];
  const latest = new Map<string, any>();
  const keyFor = (msg: any, tool: any) => {
    const id = tool.id ?? tool.callID;
    return typeof msg.info?.id === "string" && typeof id === "string"
      ? `${msg.info.id}:${id}`
      : null;
  };
  for (const msg of messages) {
    if (msg.info?.role !== "assistant" || msg.info?.summary || !Array.isArray(msg.parts)) continue;
    for (const part of msg.parts) {
      const key = keyFor(msg, part);
      if (part.type === "tool" && !part.synthetic && !part.ignored && key) latest.set(key, part);
    }
  }
  const seen = new Set<string>();
  const selected: any[] = [];
  let omitted = 0;

  for (const msg of messages) {
    if (msg.info?.role !== "assistant" || msg.info?.summary) continue;

    if (!msg.parts || !Array.isArray(msg.parts)) continue;

    const textParts = msg.parts.filter(
      (p: any) => p.type === "text" && p.text && !p.synthetic && !p.ignored
    );
    if (textParts.length > 0) {
      const text = textParts.map((p: any) => p.text).join("\n");
      if (text.trim()) {
        textResponses.push(text.trim());
      }
    }

    const toolParts = msg.parts.filter((p: any) => p.type === "tool" && !p.synthetic && !p.ignored);
    for (const tool of toolParts) {
      // Host snapshots can repeat a part; only deduplicate a concrete identity,
      // never identical output from distinct attempts (failure then recovery).
      const key = keyFor(msg, tool);
      if (key && (latest.get(key) !== tool || seen.has(key))) continue;
      if (key) seen.add(key);
      selected.push(tool);
      if (selected.length > MAX_CAPTURE_TOOL_CALLS) {
        selected.splice(MAX_CAPTURE_TOOL_CALLS / 2, 1);
        omitted++;
      }
    }
  }

  // Select references before reading/sanitizing multi-megabyte results.
  for (const tool of selected) {
    const name = tool.name || tool.tool || "unknown";
    let input = "";

    if (tool.state?.input) {
      const inputObj = tool.state.input;
      if (typeof inputObj === "string") {
        input = inputObj;
      } else if (typeof inputObj === "object") {
        const params = [];
        for (const [key, value] of Object.entries(inputObj)) {
          params.push(
            `${key}: ${JSON.stringify(sanitizeMemoryField(key, value), sanitizeMemoryField)}`
          );
        }
        input = params.join(", ");
      }
    }

    input = sanitizeMemoryContent(input);
    if (input.length > MAX_TOOL_INPUT_LENGTH) {
      input = input.substring(0, MAX_TOOL_INPUT_LENGTH) + "...";
    }

    toolCalls.push({
      name: truncateToMaxBytes(sanitizeMemoryContent(name), 128),
      input,
      ...extractToolOutcome(tool.state),
    });
  }

  if (omitted)
    toolCalls.splice(MAX_CAPTURE_TOOL_CALLS / 2, 0, {
      name: `[${omitted} tool calls omitted; their outcomes are unknown]`,
      input: "",
      status: "unknown",
    });
  return { textResponses, toolCalls };
}

function fitTextResponses(textResponses: string[], maxBytes: number): string {
  if (textResponses.length === 0 || maxBytes <= 0) return "";

  const separator = "\n\n";
  const separatorBytes = utf8ByteLength(separator);
  const joined = textResponses.join(separator);
  if (utf8ByteLength(joined) <= maxBytes) return joined;

  // Prefer newest assistant turns; truncate older content first.
  const kept: string[] = [];
  let usedBytes = 0;

  for (let i = textResponses.length - 1; i >= 0; i--) {
    const response = textResponses[i] ?? "";
    const responseBytes = utf8ByteLength(response);
    const extraSeparator = kept.length > 0 ? separatorBytes : 0;
    const needed = responseBytes + extraSeparator;

    if (usedBytes + needed <= maxBytes) {
      kept.unshift(response);
      usedBytes += needed;
      continue;
    }

    const remaining = maxBytes - usedBytes - extraSeparator;
    if (remaining > utf8ByteLength(CONTEXT_TRUNCATION_MARKER)) {
      kept.unshift(truncateToMaxBytes(response, remaining, CONTEXT_TRUNCATION_MARKER));
    }
    break;
  }

  return kept.join(separator);
}

function joinSections(sections: string[]): string {
  return sections.join("\n");
}

export function getAutoCaptureMarkdownBudget(
  totalRequestBytes: number = CONFIG.autoCaptureMaxContextBytes ??
    DEFAULT_AUTO_CAPTURE_MAX_CONTEXT_BYTES
): number {
  const requestReserve = Math.min(24576, Math.floor(totalRequestBytes * 0.25));
  return Math.max(4096, totalRequestBytes - requestReserve);
}

export function buildBoundedSummaryPrompt(
  context: string,
  systemPrompt: string,
  schema: unknown,
  totalRequestBytes: number = CONFIG.autoCaptureMaxContextBytes ??
    DEFAULT_AUTO_CAPTURE_MAX_CONTEXT_BYTES
): string {
  const schemaBytes = utf8ByteLength(JSON.stringify(schema));
  const outputReserve = Math.min(
    SUMMARY_OUTPUT_RESERVE_BYTES,
    Math.floor(totalRequestBytes * 0.125)
  );
  const userBudget = Math.max(
    0,
    totalRequestBytes -
      utf8ByteLength(systemPrompt) -
      schemaBytes -
      outputReserve -
      SUMMARY_REQUEST_OVERHEAD_BYTES
  );
  return truncateToMaxBytes(
    `${context}\n\n${SUMMARY_ANALYSIS_SUFFIX}`,
    userBudget,
    CONTEXT_TRUNCATION_MARKER
  );
}

/** Build auto-capture markdown context, capped to autoCaptureMaxContextBytes (UTF-8). */
export function buildMarkdownContext(
  userPrompt: string,
  textResponses: string[],
  toolCalls: ToolCallInfo[],
  latestMemory: string | null,
  maxContextBytes: number = CONFIG.autoCaptureMaxContextBytes ??
    DEFAULT_AUTO_CAPTURE_MAX_CONTEXT_BYTES
): string {
  // Redact complete available text before any length budget can cut a credential
  // (or its private-tag/PEM opener) away from the rest of its value.
  userPrompt = sanitizeMemoryContent(userPrompt);
  textResponses = textResponses.map(sanitizeMemoryContent);
  toolCalls = toolCalls.map((tool) => ({
    ...tool,
    name: sanitizeMemoryContent(tool.name),
    input: sanitizeMemoryContent(tool.input),
  }));
  latestMemory = latestMemory === null ? null : sanitizeMemoryContent(latestMemory);
  const memorySections: string[] = [];
  if (latestMemory) {
    memorySections.push(`## Previous Memory Context`);
    memorySections.push(`---`);
    memorySections.push(latestMemory);
    memorySections.push(`---\n`);
  }

  const toolBlock = buildToolEvidenceBlock(toolCalls, Math.floor(maxContextBytes / 4));
  const toolsSections = toolBlock ? [toolBlock, ""] : [];

  const userWrapper = ["## User Request", "---", "", "---\n"];
  const aiWrapper =
    textResponses.length > 0 ? ["## AI Response", "---", "", "---\n"] : ([] as string[]);

  const skeletonWithoutBodies = joinSections([
    ...memorySections,
    ...userWrapper,
    ...aiWrapper,
    ...toolsSections,
  ]);
  const skeletonBytes = utf8ByteLength(skeletonWithoutBodies);

  let userBudget = Math.max(0, maxContextBytes - skeletonBytes);
  if (textResponses.length > 0 && userBudget > 1024) {
    const preferredAiFloor = Math.min(4096, Math.floor(maxContextBytes * 0.25));
    userBudget = Math.max(256, userBudget - preferredAiFloor);
  }

  const boundedUser =
    utf8ByteLength(userPrompt) <= userBudget
      ? userPrompt
      : truncateToMaxBytes(userPrompt, userBudget, CONTEXT_TRUNCATION_MARKER);

  const prefix = joinSections([
    ...memorySections,
    "## User Request",
    "---",
    boundedUser,
    "---\n",
    ...toolsSections,
  ]);

  if (textResponses.length === 0) {
    if (utf8ByteLength(prefix) <= maxContextBytes) return prefix;
    return truncateToMaxBytes(prefix, maxContextBytes, CONTEXT_TRUNCATION_MARKER);
  }

  // Insert AI section before tools to preserve the historical section order.
  const prefixWithoutTools = joinSections([
    ...memorySections,
    "## User Request",
    "---",
    boundedUser,
    "---\n",
  ]);
  const toolsBlock = toolsSections.length > 0 ? "\n" + joinSections(toolsSections) : "";
  const aiWrapperBytes = utf8ByteLength(joinSections(["## AI Response", "---", "", "---\n"]));
  const aiBudget = Math.max(
    0,
    maxContextBytes -
      utf8ByteLength(prefixWithoutTools) -
      utf8ByteLength(toolsBlock) -
      aiWrapperBytes
  );
  const boundedAi = fitTextResponses(textResponses, aiBudget);

  const result = joinSections([
    ...memorySections,
    "## User Request",
    "---",
    boundedUser,
    "---\n",
    "## AI Response",
    "---",
    boundedAi,
    "---\n",
    ...toolsSections,
  ]);

  if (utf8ByteLength(result) <= maxContextBytes) return result;
  return truncateToMaxBytes(result, maxContextBytes, CONTEXT_TRUNCATION_MARKER);
}
