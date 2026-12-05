import { describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  agentChatSchema,
  agentRunIdSchema,
  agentRunListSchema,
  agentRunStartSchema,
  aiAnalyzeSchema,
  aiRequestPreviewSchema,
  portfolioChatSchema,
  portfolioKnowledgeSearchSchema,
} from "../src/shared/schemas/ipc";
import { CHAT_HISTORY_CONTENT_MAX } from "../src/shared/chat-limits";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ASSET = "22222222-2222-4222-8222-222222222222";

type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/** 八个 AI 入参的键集合与默认值（§25.165）。 */
const _analyze: Equal<z.output<typeof aiAnalyzeSchema>, {
  projectId: string;
  assetId: string;
  userHint?: string;
  targetCount: number;
  includeVisualEvidence: boolean;
}> = true;
const _preview: Equal<z.output<typeof aiRequestPreviewSchema>, {
  userHint?: string;
  assetId?: string;
  targetCount?: number;
  includeVisualEvidence: boolean;
}> = true;
const _search: Equal<z.output<typeof portfolioKnowledgeSearchSchema>, { query: string; limit?: number }> = true;
const _runId: Equal<z.output<typeof agentRunIdSchema>, { runId: string }> = true;
const _runList: Equal<z.output<typeof agentRunListSchema>, { projectId: string }> = true;

void [_analyze, _preview, _search, _runId, _runList];

describe("AI 入参：两个聊天入口共用同一套历史上限", () => {
  it("agentChat 与 portfolioChat 接受同样的历史长度", () => {
    // 旧实现的裂口：agentChat 单条历史上限 1200，portfolioChat 1600。界面只有一种拼装方式，
    // 于是同一段 1300 字的历史，在一个入口能用、在另一个入口整次失败。
    const history = [{ role: "assistant" as const, content: "x".repeat(1300) }];

    expect(agentChatSchema.safeParse({ projectId: PROJECT, message: "继续", history }).success).toBe(true);
    expect(portfolioChatSchema.safeParse({ message: "继续", history }).success).toBe(true);
  });

  it("超过共享上限时两边一起拒", () => {
    const tooLong = [{ role: "user" as const, content: "x".repeat(CHAT_HISTORY_CONTENT_MAX + 1) }];

    expect(agentChatSchema.safeParse({ projectId: PROJECT, message: "继续", history: tooLong }).success).toBe(false);
    expect(portfolioChatSchema.safeParse({ message: "继续", history: tooLong }).success).toBe(false);
  });

  it("历史条数上限是 8，第 9 条被拒", () => {
    const nine = Array.from({ length: 9 }, () => ({ role: "user" as const, content: "hi" }));
    expect(agentChatSchema.safeParse({ projectId: PROJECT, message: "hi", history: nine }).success).toBe(false);
  });

  it("分析请求的默认值：目标数 5、不带视觉证据", () => {
    const parsed = aiAnalyzeSchema.parse({ projectId: PROJECT, assetId: ASSET });
    expect(parsed.targetCount).toBe(5);
    expect(parsed.includeVisualEvidence).toBe(false);
  });

  it("预览请求默认不带视觉证据，但目标数保持可选", () => {
    const parsed = aiRequestPreviewSchema.parse({});
    expect(parsed.includeVisualEvidence).toBe(false);
    expect(parsed.targetCount).toBeUndefined();
  });

  it("启动 Agent 任务必须显式确认（approved 只能是 true）", () => {
    expect(agentRunStartSchema.safeParse({ projectId: PROJECT, tool: "scan_project", approved: true }).success).toBe(true);
    expect(agentRunStartSchema.safeParse({ projectId: PROJECT, tool: "scan_project", approved: false }).success).toBe(false);
    expect(agentRunStartSchema.safeParse({ projectId: PROJECT, tool: "scan_project" }).success).toBe(false);
  });

  it("知识检索的查询会去掉首尾空白，空串被拒", () => {
    expect(portfolioKnowledgeSearchSchema.parse({ query: "  钩子  " }).query).toBe("钩子");
    expect(portfolioKnowledgeSearchSchema.safeParse({ query: "   " }).success).toBe(false);
  });
});
