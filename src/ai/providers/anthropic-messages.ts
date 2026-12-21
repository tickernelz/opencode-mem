import { CAPTURE_DEFAULTS } from "../../capture/constants.js";
import { applySafeExtraParams, BaseAIProvider, type ToolCallResult } from "./base-provider.js";
import { AISessionManager } from "../session/ai-session-manager.js";
import { ToolSchemaConverter, type ChatCompletionTool } from "../tools/tool-schema.js";
import type { AIProviderType } from "../session/session-types.js";
import { log } from "../../shared/logger.js";
import { UserProfileValidator } from "../validators/user-profile-validator.js";

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | Array<{ type: string; text?: string; [key: string]: any }>;
}

interface AnthropicResponse {
  id: string;
  type: string;
  role: string;
  content: Array<{
    type: string;
    text?: string;
    id?: string;
    name?: string;
    input?: any;
  }>;
  model: string;
  stop_reason: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
  };
}

/**
 * Base implementation for providers that speak the Anthropic Messages API
 * (Anthropic itself plus Anthropic-compatible gateways such as MiniMax).
 *
 * Subclasses override the session provider tag and the resolved endpoint URL so
 * the session store and request routing reflect the upstream provider while the
 * message/tool-call handling stays shared.
 */
export class AnthropicMessagesProvider extends BaseAIProvider {
  private aiSessionManager: AISessionManager;

  constructor(config: any, aiSessionManager: AISessionManager) {
    super(config);
    this.aiSessionManager = aiSessionManager;
  }

  getProviderName(): string {
    return "anthropic";
  }

  supportsSession(): boolean {
    return true;
  }

  /**
   * Provider tag stored on AI sessions so a subclass (e.g. MiniMax) records its
   * own tag instead of the literal "anthropic" value.
   */
  protected sessionProviderTag(): AIProviderType {
    return "anthropic";
  }

  /**
   * Resolve the Messages endpoint URL. The default appends `/messages` to the
   * configured base URL, matching Anthropic's `https://api.anthropic.com/v1`
   * base. Subclasses with a different path layout override this.
   */
  protected resolveEndpoint(): string {
    return `${this.config.apiUrl}/messages`;
  }

  protected apiErrorLogLabel(): string {
    return "Anthropic Messages API error";
  }

  protected toolValidationErrorLogLabel(): string {
    return "Anthropic tool response validation failed";
  }

  protected timeoutLabel(): string {
    return "Anthropic API request timeout";
  }

  async executeToolCall(
    systemPrompt: string,
    userPrompt: string,
    toolSchema: ChatCompletionTool,
    sessionId: string
  ): Promise<ToolCallResult> {
    const providerTag = this.sessionProviderTag();
    let session = await this.aiSessionManager.getSession(sessionId, providerTag);

    if (!session) {
      session = await this.aiSessionManager.createSession({
        provider: providerTag,
        sessionId,
        metadata: { systemPrompt },
      });
    }

    const storedMessages = await this.aiSessionManager.getMessages(session.id);
    const messages: AnthropicMessage[] = [];

    for (const msg of storedMessages) {
      if (msg.role === "system") continue;

      const anthropicMsg: AnthropicMessage = {
        role: msg.role as "user" | "assistant",
        content: msg.contentBlocks || msg.content,
      };

      messages.push(anthropicMsg);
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

    while (iterations < maxIterations) {
      iterations++;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), iterationTimeout);

      try {
        const tool = ToolSchemaConverter.toAnthropic(toolSchema);

        const requestBody: Record<string, unknown> = {
          model: this.config.model,
          max_tokens: this.config.maxTokens ?? 4096,
          system: systemPrompt,
          messages,
          tools: [tool],
        };

        if (this.config.extraParams) {
          applySafeExtraParams(requestBody, this.config.extraParams);
        }

        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "anthropic-version": "2023-06-01",
        };

        if (this.config.apiKey) {
          headers["x-api-key"] = this.config.apiKey;
        }

        const response = await fetch(this.resolveEndpoint(), {
          method: "POST",
          headers,
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });

        clearTimeout(timeout);

        if (!response.ok) {
          const errorText = await response.text().catch(() => response.statusText);
          log(this.apiErrorLogLabel(), {
            provider: this.getProviderName(),
            model: this.config.model,
            status: response.status,
            error: errorText,
            iteration: iterations,
          });
          return {
            success: false,
            error: `API error: ${response.status} - ${errorText}`,
            iterations,
          };
        }

        const data = (await response.json()) as AnthropicResponse;

        const assistantSequence = (await this.aiSessionManager.getLastSequence(session.id)) + 1;
        await this.aiSessionManager.addMessage({
          aiSessionId: session.id,
          sequence: assistantSequence,
          role: "assistant",
          content: JSON.stringify(data.content),
          contentBlocks: data.content,
        });

        messages.push({
          role: "assistant",
          content: data.content,
        });

        const toolUse = this.extractToolUse(data, toolSchema.function.name);

        if (toolUse) {
          try {
            const result = UserProfileValidator.validate(toolUse);
            if (!result.valid) {
              throw new Error(result.errors.join(", "));
            }
            return {
              success: true,
              data: result.data,
              iterations,
            };
          } catch (validationError) {
            const errorStack = validationError instanceof Error ? validationError.stack : undefined;
            log(this.toolValidationErrorLogLabel(), {
              error: String(validationError),
              stack: errorStack,
              errorType:
                validationError instanceof Error
                  ? validationError.constructor.name
                  : typeof validationError,
              toolName: toolSchema.function.name,
              iteration: iterations,
              rawData: JSON.stringify(toolUse).slice(0, 500),
            });
            return {
              success: false,
              error: `Validation failed: ${String(validationError)}`,
              iterations,
            };
          }
        }

        if (data.stop_reason === "end_turn") {
          const retrySequence = (await this.aiSessionManager.getLastSequence(session.id)) + 1;
          const retryPrompt =
            "Please use the save_memories tool to extract and save the memories from the conversation as instructed.";

          await this.aiSessionManager.addMessage({
            aiSessionId: session.id,
            sequence: retrySequence,
            role: "user",
            content: retryPrompt,
          });

          messages.push({ role: "user", content: retryPrompt });
        } else {
          break;
        }
      } catch (error) {
        clearTimeout(timeout);
        if (error instanceof Error && error.name === "AbortError") {
          return {
            success: false,
            error: `${this.timeoutLabel()} (${this.config.iterationTimeout}ms)`,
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
      error: `Max iterations (${maxIterations}) reached without tool use`,
      iterations,
    };
  }

  private extractToolUse(data: AnthropicResponse, expectedToolName: string): any | null {
    if (!data.content || !Array.isArray(data.content)) {
      return null;
    }

    for (const block of data.content) {
      if (block.type === "tool_use" && block.name === expectedToolName && block.input) {
        return block.input;
      }
    }

    return null;
  }
}
