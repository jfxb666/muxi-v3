import type { ChatMessage } from "./provider-adapter";

/**
 * The renderer keeps the just-sent message in its optimistic history, while every
 * chat path appends the current message on the main-process side. A trailing copy
 * from the renderer would therefore reach the model twice.
 */
export function dropTrailingDuplicate(history: ChatMessage[], message: string): ChatMessage[] {
  const current = message.trim();
  if (!current) return history;
  const result = [...history];
  while (result.length > 0 && String(result[result.length - 1].content).trim() === current) result.pop();
  return result;
}
