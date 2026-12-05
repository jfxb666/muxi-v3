import { describe, expect, it } from "vitest";

import { trimChatHistory } from "../src/renderer/src/lib/chat-history";
import { CHAT_HISTORY_CONTENT_MAX, CHAT_HISTORY_LIMIT } from "../src/shared/chat-limits";

const line = (role: "user" | "assistant", content: string) => ({ role, content });

describe("聊天历史裁剪", () => {
  it("超过条数上限时只保留最近几条，顺序不变", () => {
    const lines = Array.from({ length: 12 }, (_, i) => line("user", "第" + i + "条"));

    const trimmed = trimChatHistory(lines);

    expect(trimmed).toHaveLength(CHAT_HISTORY_LIMIT);
    expect(trimmed[0].content).toBe("第4条");
    expect(trimmed[trimmed.length - 1].content).toBe("第11条");
  });

  it("单条超长时截到上限并留省略号", () => {
    const long = "x".repeat(CHAT_HISTORY_CONTENT_MAX + 50);

    const [only] = trimChatHistory([line("assistant", long)]);

    expect(only.content).toHaveLength(CHAT_HISTORY_CONTENT_MAX);
    expect(only.content.endsWith("…")).toBe(true);
  });

  it("没有超限就原样返回，不加省略号", () => {
    const [only] = trimChatHistory([line("user", "短消息")]);
    expect(only.content).toBe("短消息");
  });

  it("角色不被改动（assistant 的长回复仍是 assistant）", () => {
    const [only] = trimChatHistory([line("assistant", "y".repeat(CHAT_HISTORY_CONTENT_MAX + 1))]);
    expect(only.role).toBe("assistant");
  });

  it("不修改入参数组", () => {
    const lines = [line("user", "z".repeat(CHAT_HISTORY_CONTENT_MAX + 10))];
    trimChatHistory(lines);
    expect(lines[0].content).toHaveLength(CHAT_HISTORY_CONTENT_MAX + 10);
  });

  it("上限可注入，便于按入口调整", () => {
    const [only] = trimChatHistory([line("user", "0123456789")], { maxContent: 5 });
    expect(only.content).toBe("0123…");
  });
});
