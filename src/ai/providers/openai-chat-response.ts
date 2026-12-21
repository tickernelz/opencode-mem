export interface ToolCallResponse {
  choices: Array<{
    message: {
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: {
          name: string;
          arguments: string;
        };
      }>;
    };
    finish_reason?: string;
  }>;
}

export function isErrorResponseBody(data: unknown): data is { status: string; msg: string } {
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as { status?: unknown }).status === "string" &&
    typeof (data as { msg?: unknown }).msg === "string"
  );
}

export function hasNonEmptyChoices(data: unknown): data is ToolCallResponse {
  if (typeof data !== "object" || data === null) return false;
  const { choices } = data as { choices?: unknown };
  if (!Array.isArray(choices) || choices.length === 0) return false;

  const first = choices[0] as { message?: unknown };
  if (typeof first !== "object" || first === null) return false;
  if (typeof first.message !== "object" || first.message === null) return false;

  const { content, tool_calls } = first.message as { content?: unknown; tool_calls?: unknown };
  if (content !== undefined && content !== null && typeof content !== "string") return false;
  if (tool_calls !== undefined && !Array.isArray(tool_calls)) return false;

  return true;
}

export function extractFirstJSON(raw: string): string | null {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "{" || raw[i] === "[") {
      if (depth === 0) start = i;
      depth++;
    } else if (raw[i] === "}" || raw[i] === "]") {
      depth--;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
}

export function repairInnerQuotes(json: string): string {
  let result = json.replace(
    /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])"([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g,
    '$1\\"$2'
  );
  result = result.replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])"(?=\s*[,}\]])/g, '$1\\"');
  return result;
}

/** Some OpenAI-compatible gateways reject non-streaming chat/completions (e.g. codebuddy). */
export function isStreamRequiredError(status: number, errorText: string): boolean {
  if (status !== 400) return false;
  return /non[- ]?stream/i.test(errorText) || /only\s+supports?\s+stream/i.test(errorText);
}

type AccumulatedToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

/**
 * Collapse an OpenAI chat-completions SSE body into the non-streaming response
 * shape expected by executeToolCall (choices[0].message with merged tool_calls).
 */
export async function parseChatCompletionStream(response: Response): Promise<unknown> {
  const text = await response.text();
  const toolCallsByIndex = new Map<number, AccumulatedToolCall>();
  let content = "";
  let finishReason: string | undefined;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") {
      if (payload === "[DONE]") break;
      continue;
    }

    let chunk: {
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
        message?: {
          content?: string | null;
          tool_calls?: AccumulatedToolCall[];
        };
      }>;
    };
    try {
      chunk = JSON.parse(payload);
    } catch {
      continue;
    }

    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    // Some gateways emit a full message object instead of deltas.
    if (choice.message) {
      if (typeof choice.message.content === "string") {
        content = choice.message.content;
      }
      if (Array.isArray(choice.message.tool_calls)) {
        choice.message.tool_calls.forEach((tc, index) => {
          toolCallsByIndex.set(index, {
            id: tc.id,
            type: "function",
            function: {
              name: tc.function?.name ?? "",
              arguments: tc.function?.arguments ?? "",
            },
          });
        });
      }
      continue;
    }

    const delta = choice.delta;
    if (!delta) continue;
    if (typeof delta.content === "string") content += delta.content;
    if (!Array.isArray(delta.tool_calls)) continue;

    for (const tc of delta.tool_calls) {
      const index = typeof tc.index === "number" ? tc.index : 0;
      let acc = toolCallsByIndex.get(index);
      if (!acc) {
        acc = {
          id: tc.id ?? `call_${index}`,
          type: "function",
          function: { name: "", arguments: "" },
        };
        toolCallsByIndex.set(index, acc);
      }
      if (tc.id) acc.id = tc.id;
      if (tc.function?.name) acc.function.name += tc.function.name;
      if (typeof tc.function?.arguments === "string") {
        acc.function.arguments += tc.function.arguments;
      }
    }
  }

  const tool_calls = [...toolCallsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value);

  return {
    choices: [
      {
        message: {
          content: content || null,
          ...(tool_calls.length > 0 ? { tool_calls } : {}),
        },
        finish_reason: finishReason,
      },
    ],
  };
}
