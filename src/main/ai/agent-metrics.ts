import { createHash, randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import type { AgentConversationScope } from "./agent-conversation-store";

export type AgentToolOutcome = "ok" | "rejected" | "error";

export interface AgentToolMetricInput {
  scope: AgentConversationScope;
  contextId: string;
  tool: string;
  outcome: AgentToolOutcome;
  errorCode?: string | null;
  durationMs: number;
  round?: number;
}

export interface AgentToolMetricSummary {
  days: number;
  calls: number;
  okCalls: number;
  rejectedCalls: number;
  errorCalls: number;
  avgDurationMs: number;
  byTool: Array<{
    tool: string;
    calls: number;
    okCalls: number;
    rejectedCalls: number;
    errorCalls: number;
    avgDurationMs: number;
    lastUsedAt: string;
  }>;
}

function hashContext(contextId: string): string {
  if (!contextId.trim() || contextId.length > 4096) throw new Error("Agent 指标上下文无效");
  return createHash("sha256").update(contextId).digest("hex");
}

/**
 * 记录一次工具调用。埋点失败不能影响对话本身，调用方负责 try/catch；
 * 这里只做输入合法性收敛，避免把异常值写进统计口径。
 */
export function recordAgentToolCall(input: AgentToolMetricInput): void {
  const durationMs = Number.isFinite(input.durationMs) && input.durationMs >= 0
    ? Math.min(Math.round(input.durationMs), 600_000)
    : 0;
  const round = Number.isSafeInteger(input.round) && (input.round ?? 0) >= 0 ? (input.round as number) : 0;
  const tool = input.tool.trim().slice(0, 64);
  if (!tool) throw new Error("Agent 工具名无效");
  const errorCode = input.errorCode ? input.errorCode.trim().slice(0, 64) : null;
  getDatabase().prepare(
    "INSERT INTO agent_tool_metrics (id, scope, context_hash, tool, outcome, error_code, duration_ms, round, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    randomUUID(), input.scope, hashContext(input.contextId), tool, input.outcome,
    errorCode, durationMs, round, new Date().toISOString(),
  );
}

export function getAgentToolMetrics(days = 30): AgentToolMetricSummary {
  const boundedDays = Math.max(1, Math.min(365, Math.floor(days)));
  const since = new Date(Date.now() - boundedDays * 24 * 60 * 60 * 1000).toISOString();
  const db = getDatabase();
  const total = db.prepare(`
    SELECT COUNT(*) AS calls,
      SUM(CASE WHEN outcome = 'ok' THEN 1 ELSE 0 END) AS okCalls,
      SUM(CASE WHEN outcome = 'rejected' THEN 1 ELSE 0 END) AS rejectedCalls,
      SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END) AS errorCalls,
      COALESCE(ROUND(AVG(duration_ms)), 0) AS avgDurationMs
    FROM agent_tool_metrics WHERE created_at >= ?
  `).get(since) as {
    calls: number; okCalls: number | null; rejectedCalls: number | null;
    errorCalls: number | null; avgDurationMs: number | null;
  };
  const byTool = db.prepare(`
    SELECT tool,
      COUNT(*) AS calls,
      SUM(CASE WHEN outcome = 'ok' THEN 1 ELSE 0 END) AS okCalls,
      SUM(CASE WHEN outcome = 'rejected' THEN 1 ELSE 0 END) AS rejectedCalls,
      SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END) AS errorCalls,
      COALESCE(ROUND(AVG(duration_ms)), 0) AS avgDurationMs,
      MAX(created_at) AS lastUsedAt
    FROM agent_tool_metrics WHERE created_at >= ?
    GROUP BY tool
    ORDER BY calls DESC, tool ASC
  `).all(since) as AgentToolMetricSummary["byTool"];
  return {
    days: boundedDays,
    calls: total.calls,
    okCalls: total.okCalls ?? 0,
    rejectedCalls: total.rejectedCalls ?? 0,
    errorCalls: total.errorCalls ?? 0,
    avgDurationMs: total.avgDurationMs ?? 0,
    byTool,
  };
}

/** 与用量明细一样保留 90 天；埋点是诊断数据，不是长期业务数据。 */
export function pruneAgentToolMetrics(days = 90, now = new Date()): { deleted: number } {
  if (!Number.isSafeInteger(days) || days <= 0) throw new Error("Agent 指标保留天数无效");
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  const result = getDatabase().prepare("DELETE FROM agent_tool_metrics WHERE created_at < ?").run(cutoff);
  return { deleted: Number(result.changes) };
}
