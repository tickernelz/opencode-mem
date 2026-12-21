import { CAPTURE_DEFAULTS } from "../../capture/constants.js";
import {
  BaseAIProvider,
  type ProviderConfig,
  type ToolCallResult,
  applySafeExtraParams,
} from "./base-provider.js";
import type { AISessionManager } from "../session/ai-session-manager.js";
import type { AIMessage, AIProviderType } from "../session/session-types.js";
import type { ChatCompletionTool } from "../tools/tool-schema.js";
import { log } from "../../shared/logger.js";
import { UserProfileValidator } from "../validators/user-profile-validator.js";

interface ToolCallResponse {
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

type APIMessage = {
  role: AIMessage["role"];
  content: string | null;
  tool_calls?: ToolCallResponse["choices"][number]["message"]["tool_calls"];
  tool_call_id?: string;
};

type RequestBody = {
  model: string;
  messages: APIMessage[];
  tools: ChatCompletionTool[];
  tool_choice: "auto" | "required";
  temperature?: number;
  [key: string]: unknown;
};

type AssistantSessionMessage = Omit<AIMessage, "id" | "createdAt">;

function isErrorResponseBody(data: unknown): data is { status: string; msg: string } {
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as { status?: unknown }).status === "string" &&
    typeof (data as { msg?: unknown }).msg === "string"
  );
}

function hasNonEmptyChoices(data: unknown): data is ToolCallResponse {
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

function extractFirstJSON(raw: string): string | null {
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

function repairInnerQuotes(json: string): string {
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

export class OpenAIChatCompletionProvider extends BaseAIProvider {
  private readonly aiSessionManager: AISessionManager;

  constructor(config: ProviderConfig, aiSessionManager: AISessionManager) {
    super(config);
    this.aiSessionManager = aiSessionManager;
  }

  getProviderName(): string {
    return this.sessionProviderTag();
  }

  supportsSession(): boolean {
    return true;
  }

  /** Provider tag used for AI session storage and diagnostics. */
  protected sessionProviderTag(): AIProviderType {
    return "openai-chat";
  }

  /**
   * Resolve the OpenAI-compatible API base URL.
   * Trailing slashes are stripped so `${base}/chat/completions` is well-formed.
   */
  protected resolveEndpoint(): string {
    return (this.config.apiUrl || "").trim().replace(/\/+$/, "");
  }

  /** Resolve the model ID sent in the request body. */
  protected resolveModel(): string {
    return this.config.model;
  }

  private async addToolResponse(
    sessionId: string,
    messages: APIMessage[],
    toolCallId: string,
    content: string
  ): Promise<void> {
    const sequence = (await this.aiSessionManager.getLastSequence(sessionId)) + 1;
    await this.aiSessionManager.addMessage({
      aiSessionId: sessionId,
      sequence,
      role: "tool",
      content,
      toolCallId,
    });
    messages.push({
      role: "tool",
      tool_call_id: toolCallId,
      content,
    });
  }

  protected filterIncompleteToolCallSequences(messages: AIMessage[]): AIMessage[] {
    const result: AIMessage[] = [];
    let i = 0;

    while (i < messages.length) {
      const msg = messages[i];
      if (!msg) {
        break;
      }

      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        const toolCallIds = new Set(msg.toolCalls.map((tc) => tc.id));
        const toolResponses: AIMessage[] = [];
        let j = i + 1;

        while (j < messages.length && messages[j]?.role === "tool") {
          const toolMessage = messages[j];
          if (toolMessage?.toolCallId && toolCallIds.has(toolMessage.toolCallId)) {
            toolResponses.push(toolMessage);
            toolCallIds.delete(toolMessage.toolCallId);
          }
          j++;
        }

        if (toolCallIds.size === 0) {
          result.push(msg);
          toolResponses.forEach((tr) => result.push(tr));
          i = j;
        } else {
          break;
        }
      } else {
        result.push(msg);
        i++;
      }
    }

    return result;
  }

  async executeToolCall(
    systemPrompt: string,
    userPrompt: string,
    toolSchema: ChatCompletionTool,
    sessionId: string
  ): Promise<ToolCallResult> {
    let session = await this.aiSessionManager.getSession(sessionId, this.sessionProviderTag());

    if (!session) {
      session = await this.aiSessionManager.createSession({
        provider: this.sessionProviderTag(),
        sessionId,
      });
    }

    const existingMessages = await this.aiSessionManager.getMessages(session.id);
    const messages: APIMessage[] = [];

    const validatedMessages = this.filterIncompleteToolCallSequences(existingMessages);

    for (const msg of validatedMessages) {
      const apiMsg: APIMessage = {
        role: msg.role,
        content: msg.content,
      };

      if (msg.toolCalls) {
        apiMsg.tool_calls = msg.toolCalls;
      }

      if (msg.toolCallId) {
        apiMsg.tool_call_id = msg.toolCallId;
      }

      messages.push(apiMsg);
    }

    if (messages.length === 0) {
      const sequence = (await this.aiSessionManager.getLastSequence(session.id)) + 1;
      await this.aiSessionManager.addMessage({
        aiSessionId: session.id,
        sequence,
        role: "system",
        content: systemPrompt,
      });

      messages.push({ role: "system", content: systemPrompt });
    }

    const userSequence = (await this.aiSessionManager.getLastSequence(session.id)) + 1;
    await this.aiSessionManager.addMessage({
      aiSessionId: session.id,
      sequence: userSequence,
      role: "user",
      content: userPrompt,
    });

    messages.push({ role: "user", content: userPrompt });

    let iterations = 0;
    const maxIterations = this.config.maxIterations ?? CAPTURE_DEFAULTS.autoCaptureMaxIterations;
    const iterationTimeout =
      this.config.iterationTimeout ?? CAPTURE_DEFAULTS.autoCaptureIterationTimeout;
    let lastErrorMessage = "";

    while (iterations < maxIterations) {
      iterations++;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), iterationTimeout);

      try {
        const buildRequestBody = (stream: boolean): RequestBody => {
          const requestBody: RequestBody = {
            model: this.resolveModel(),
            messages,
            tools: [toolSchema],
            tool_choice: this.config.forceToolChoice === false ? "auto" : "required",
          };

          if (this.config.memoryTemperature !== false) {
            requestBody.temperature = this.config.memoryTemperature ?? 0.3;
          }

          if (this.config.extraParams) {
            applySafeExtraParams(requestBody, this.config.extraParams);
          }

          if (stream) {
            requestBody.stream = true;
          }

          return requestBody;
        };

        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };

        if (this.config.apiKey) {
          headers.Authorization = `Bearer ${this.config.apiKey}`;
        }

        const postCompletion = async (stream: boolean) => {
          const response = await fetch(`${this.resolveEndpoint()}/chat/completions`, {
            method: "POST",
            headers,
            body: JSON.stringify(buildRequestBody(stream)),
            signal: controller.signal,
          });
          return response;
        };

        let usedStream = false;
        let response = await postCompletion(false);

        if (!response.ok) {
          const errorText = await response.text().catch(() => response.statusText);
          if (isStreamRequiredError(response.status, errorText)) {
            log("OpenAI Chat Completion API requires streaming; retrying with stream:true", {
              provider: this.getProviderName(),
              model: this.config.model,
              status: response.status,
              error: errorText,
              iteration: iterations,
            });
            usedStream = true;
            response = await postCompletion(true);
          } else {
            clearTimeout(timeout);
            log("OpenAI Chat Completion API error", {
              provider: this.getProviderName(),
              model: this.config.model,
              status: response.status,
              error: errorText,
              iteration: iterations,
            });

            let errorMessage = `API error: ${response.status} - ${errorText}`;

            if (
              response.status === 400 &&
              errorText.includes("unsupported_value") &&
              errorText.includes("temperature")
            ) {
              errorMessage =
                'Your model does not support the temperature parameter. Add "memoryTemperature": false to your config file to disable it.';
            } else if (
              response.status === 400 &&
              /tool_choice/i.test(errorText) &&
              (/Thinking mode does not support/i.test(errorText) ||
                /unsupported/i.test(errorText) ||
                /not support/i.test(errorText))
            ) {
              errorMessage =
                'Your model does not support tool_choice "required". Add "forceToolChoice": false to your config file to fall back to "auto".';
            }

            return {
              success: false,
              error: errorMessage,
              iterations,
            };
          }
        }

        clearTimeout(timeout);

        if (!response.ok) {
          const errorText = await response.text().catch(() => response.statusText);
          log("OpenAI Chat Completion API error", {
            provider: this.getProviderName(),
            model: this.config.model,
            status: response.status,
            error: errorText,
            iteration: iterations,
            streamed: usedStream,
          });
          return {
            success: false,
            error: `API error: ${response.status} - ${errorText}`,
            iterations,
          };
        }

        const data: unknown = usedStream
          ? await parseChatCompletionStream(response)
          : await response.json();

        if (isErrorResponseBody(data)) {
          log("API returned error in response body", {
            provider: this.getProviderName(),
            model: this.config.model,
            status: data.status,
            msg: data.msg,
          });
          return {
            success: false,
            error: `API error: ${data.status} - ${data.msg}`,
            iterations,
          };
        }

        if (!hasNonEmptyChoices(data)) {
          const choices =
            typeof data === "object" && data !== null
              ? (data as { choices?: unknown }).choices
              : undefined;

          log("Invalid API response format", {
            provider: this.getProviderName(),
            model: this.config.model,
            response: JSON.stringify(data).slice(0, 1000),
            hasChoices: Array.isArray(choices),
            choicesLength: Array.isArray(choices) ? choices.length : undefined,
          });
          return {
            success: false,
            error: "Invalid API response format",
            iterations,
          };
        }

        const choice = data.choices[0];
        if (!choice) {
          return {
            success: false,
            error: "Invalid API response format",
            iterations,
          };
        }

        const assistantSequence = (await this.aiSessionManager.getLastSequence(session.id)) + 1;
        const assistantMsg: AssistantSessionMessage = {
          aiSessionId: session.id,
          sequence: assistantSequence,
          role: "assistant",
          content: choice.message.content ?? "",
        };

        if (choice.message.tool_calls) {
          assistantMsg.toolCalls = choice.message.tool_calls;
        }

        await this.aiSessionManager.addMessage(assistantMsg);
        messages.push({
          role: "assistant",
          content: choice.message.content ?? null,
          tool_calls: choice.message.tool_calls,
        });

        if (choice.message.tool_calls && choice.message.tool_calls.length > 0) {
          for (const toolCall of choice.message.tool_calls) {
            const toolCallId = toolCall.id;

            if (toolCall.function.name === toolSchema.function.name) {
              try {
                const parsed = (() => {
                  const raw = toolCall.function.arguments;
                  if (typeof raw !== "string") {
                    return JSON.parse(JSON.stringify(raw));
                  }
                  try {
                    return JSON.parse(raw);
                  } catch (e1) {
                    const fixed = extractFirstJSON(raw);
                    if (fixed) {
                      try {
                        return JSON.parse(fixed);
                      } catch {
                        const repaired = repairInnerQuotes(fixed);
                        if (repaired !== fixed) {
                          try {
                            return JSON.parse(repaired);
                          } catch {
                            // ignore and fall through to the original parse error
                          }
                        }
                      }
                    }
                    throw e1;
                  }
                })();
                const result = UserProfileValidator.validate(parsed);
                if (!result.valid) {
                  throw new Error(result.errors.join(", "));
                }

                await this.addToolResponse(
                  session.id,
                  messages,
                  toolCallId,
                  JSON.stringify({ success: true })
                );

                return {
                  success: true,
                  data: result.data,
                  iterations,
                };
              } catch (validationError) {
                const errorStack =
                  validationError instanceof Error ? validationError.stack : undefined;
                log("OpenAI tool response validation failed", {
                  error: String(validationError),
                  stack: errorStack,
                  errorType:
                    validationError instanceof Error
                      ? validationError.constructor.name
                      : typeof validationError,
                  toolName: toolSchema.function.name,
                  iteration: iterations,
                  rawArguments: toolCall.function.arguments.slice(0, 500),
                });

                const errorMessage = `Validation failed: ${String(validationError)}`;
                lastErrorMessage = errorMessage;
                await this.addToolResponse(
                  session.id,
                  messages,
                  toolCallId,
                  JSON.stringify({ success: false, error: errorMessage })
                );

                break;
              }
            }

            const wrongToolMessage = `Wrong tool called. Please use ${toolSchema.function.name} instead.`;
            await this.addToolResponse(
              session.id,
              messages,
              toolCallId,
              JSON.stringify({ success: false, error: wrongToolMessage })
            );

            break;
          }
        }

        const retrySequence = (await this.aiSessionManager.getLastSequence(session.id)) + 1;
        const retryPrompt = lastErrorMessage
          ? `Your previous attempt failed. Error: ${lastErrorMessage}. Please fix the JSON in your tool call arguments and try again. Output ONLY valid JSON, no extra text outside the JSON structure.`
          : "Please use the tool to extract and save the data as instructed.";

        await this.aiSessionManager.addMessage({
          aiSessionId: session.id,
          sequence: retrySequence,
          role: "user",
          content: retryPrompt,
        });

        messages.push({ role: "user", content: retryPrompt });
      } catch (error) {
        clearTimeout(timeout);
        if (error instanceof Error && error.name === "AbortError") {
          return {
            success: false,
            error: `API request timeout (${iterationTimeout}ms)`,
            iterations,
          };
        }
        return {
          success: false,
          error: String(error),
          iterations,
        };
      }
    }

    return {
      success: false,
      error: `Max iterations (${maxIterations}) reached without tool call`,
      iterations,
    };
  }
}
