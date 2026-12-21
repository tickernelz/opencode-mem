import type { AIMessage } from "../session/session-types.js";
export function filterIncompleteToolCallSequences(messages: AIMessage[]): AIMessage[] {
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
