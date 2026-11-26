import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db }));

import { runMigrations } from "../src/main/database/migrations";
import { appendAgentConversationTurn, clearAgentConversation, getAgentConversation } from "../src/main/ai/agent-conversation-store";

describe("Agent conversation persistence", () => {
  beforeEach(() => {
    const db = new DatabaseSync(":memory:");
    state.db = db;
    runMigrations(db);
  });

  it("persists and restores bounded user/assistant turns by role and context", () => {
    appendAgentConversationTurn("production_project", "project-a", "检查素材状态", "项目有 12 个素材。");
    appendAgentConversationTurn("production_project", "project-a", "下一步呢？", "先完成本地证据准备。");
    appendAgentConversationTurn("production_project", "project-b", "项目 B 状态", "项目 B 暂无素材。");
    appendAgentConversationTurn("developer", "C:/repo", "解释架构", "先从入口模块开始。");

    expect(getAgentConversation("production_project", "project-a").map(({ role, content }) => [role, content])).toEqual([
      ["user", "检查素材状态"],
      ["assistant", "项目有 12 个素材。"],
      ["user", "下一步呢？"],
      ["assistant", "先完成本地证据准备。"],
    ]);
    expect(getAgentConversation("production_project", "project-b")).toHaveLength(2);
    expect(getAgentConversation("developer", "C:/repo")).toHaveLength(2);
    expect(getAgentConversation("production_portfolio", "portfolio")).toEqual([]);
  });

  it("keeps only the newest 200 messages and truncates oversized content", () => {
    for (let index = 0; index < 105; index += 1) {
      appendAgentConversationTurn("production_portfolio", "portfolio", `user-${index}`, `assistant-${index}`);
    }
    const messages = getAgentConversation("production_portfolio", "portfolio");
    expect(messages).toHaveLength(200);
    expect(messages[0].content).toBe("user-5");
    expect(messages.at(-1)?.content).toBe("assistant-104");
    appendAgentConversationTurn("production_portfolio", "portfolio", "x".repeat(20_000), "ok");
    expect(getAgentConversation("production_portfolio", "portfolio").at(-2)?.content).toHaveLength(12_000);
  });

  it("clears only the requested role and context", () => {
    appendAgentConversationTurn("production_project", "project-a", "hello", "world");
    appendAgentConversationTurn("production_project", "project-b", "hello", "world");
    expect(clearAgentConversation("production_project", "project-a")).toBe(true);
    expect(clearAgentConversation("production_project", "project-a")).toBe(false);
    expect(getAgentConversation("production_project", "project-a")).toEqual([]);
    expect(getAgentConversation("production_project", "project-b")).toHaveLength(2);
  });
});
