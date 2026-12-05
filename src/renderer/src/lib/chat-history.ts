import { CHAT_HISTORY_CONTENT_MAX, CHAT_HISTORY_LIMIT } from "../../../shared/chat-limits";

export type ChatHistoryLine = { role: "user" | "assistant"; content: string };

/**
 * 把界面上的聊天记录裁成「可以直接交给 IPC」的历史（§25.165）。
 *
 * 服务端对历史条数与单条长度都有上限，界面此前只做 `slice(-8)`，单条长度交给运气：
 * 模型回一段 1300 字，下一次提问就会因一条历史超限而整次失败，用户看到「参数错误」。
 *
 * 裁尾部、末尾加「…」标出被截断；`role` 与顺序都不动——只做长度与条数两件事。
 */
export function trimChatHistory(
  lines: ChatHistoryLine[],
  options: { limit?: number; maxContent?: number } = {},
): ChatHistoryLine[] {
  const limit = options.limit ?? CHAT_HISTORY_LIMIT;
  const maxContent = options.maxContent ?? CHAT_HISTORY_CONTENT_MAX;

  return lines.slice(-limit).map((line) => ({
    role: line.role,
    content:
      line.content.length <= maxContent
        ? line.content
        : line.content.slice(0, Math.max(0, maxContent - 1)) + "…",
  }));
}
