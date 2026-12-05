import { describe, expect, it } from "vitest";

import { developerChatSchema, developerCheckSchema, developerPatchIdSchema } from "../src/shared/schemas/ipc";
import { CHAT_HISTORY_CONTENT_MAX, CHAT_HISTORY_LIMIT } from "../src/shared/chat-limits";

const PATCH = "33333333-3333-4333-8333-333333333333";

describe("开发者 Agent 入参", () => {
  it("历史与其它聊天入口共用同一条上限（旧的 2000 已并入 1600）", () => {
    // 旧实现是 z.string().max(2000)——第三个不同的历史上限。界面只按一种方式拼装，
    // 任何「按入口定上限」的做法都会在另一个入口打脸。
    const atLimit = [{ role: "assistant" as const, content: "x".repeat(CHAT_HISTORY_CONTENT_MAX) }];
    const overLimit = [{ role: "assistant" as const, content: "x".repeat(CHAT_HISTORY_CONTENT_MAX + 1) }];

    expect(developerChatSchema.safeParse({ message: "继续", history: atLimit }).success).toBe(true);
    expect(developerChatSchema.safeParse({ message: "继续", history: overLimit }).success).toBe(false);
  });

  it("历史条数用共享上限", () => {
    const many = Array.from({ length: CHAT_HISTORY_LIMIT + 1 }, () => ({ role: "user" as const, content: "hi" }));
    expect(developerChatSchema.safeParse({ message: "hi", history: many }).success).toBe(false);
  });

  it("开发者消息本身允许更长（4000），但空消息被拒", () => {
    expect(developerChatSchema.safeParse({ message: "x".repeat(4000) }).success).toBe(true);
    expect(developerChatSchema.safeParse({ message: "x".repeat(4001) }).success).toBe(false);
    expect(developerChatSchema.safeParse({ message: "   " }).success).toBe(false);
  });

  it("补丁 id 必须是 uuid", () => {
    expect(developerPatchIdSchema.safeParse({ patchId: PATCH }).success).toBe(true);
    expect(developerPatchIdSchema.safeParse({ patchId: "p1" }).success).toBe(false);
  });

  it("验证命令只有三种，其它一律拒绝", () => {
    for (const command of ["typecheck", "test", "build"]) {
      expect(developerCheckSchema.safeParse({ command }).success).toBe(true);
    }
    expect(developerCheckSchema.safeParse({ command: "lint" }).success).toBe(false);
    expect(developerCheckSchema.safeParse({ command: "npm test" }).success).toBe(false);
  });
});
