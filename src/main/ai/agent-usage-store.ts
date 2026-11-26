import { createHash, randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import type { AgentConversationScope } from "./agent-conversation-store";

export interface AgentUsageInput {
  scope: AgentConversationScope;
  contextId: string;
  role: string;
  providerId: string;
  model: string;
  promptTokens?: number;
  completionTokens?: number;
  inputPricePerMillion?: number | null;
  outputPricePerMillion?: number | null;
}

export interface AgentUsageSummary {
  days: number;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number | null;
  unpricedCalls: number;
  byRole: Array<{
    scope: AgentConversationScope;
    role: string;
    providerId: string;
    model: string;
    calls: number;
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number | null;
    unpricedCalls: number;
  }>;
}

function hashContext(contextId: string): string {
  if (!contextId.trim() || contextId.length > 4096) throw new Error("Agent 用量上下文无效");
  return createHash("sha256").update(contextId).digest("hex");
}

function validTokens(value: number | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function recordAgentUsage(input: AgentUsageInput): void {
  const promptTokens = validTokens(input.promptTokens) ? input.promptTokens : null;
  const completionTokens = validTokens(input.completionTokens) ? input.completionTokens : null;
  if (promptTokens === null && completionTokens === null) return;
  const inputPrice = typeof input.inputPricePerMillion === "number" && Number.isFinite(input.inputPricePerMillion) && input.inputPricePerMillion >= 0
    ? input.inputPricePerMillion : null;
  const outputPrice = typeof input.outputPricePerMillion === "number" && Number.isFinite(input.outputPricePerMillion) && input.outputPricePerMillion >= 0
    ? input.outputPricePerMillion : null;
  const estimatedCost = promptTokens !== null && completionTokens !== null && inputPrice !== null && outputPrice !== null
    ? (promptTokens * inputPrice + completionTokens * outputPrice) / 1_000_000
    : null;
  getDatabase().prepare(
    "INSERT INTO agent_usage_events (id, scope, context_hash, role, provider_id, model, prompt_tokens, completion_tokens, input_price_per_million, output_price_per_million, estimated_cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    randomUUID(), input.scope, hashContext(input.contextId), input.role, input.providerId, input.model,
    promptTokens, completionTokens, inputPrice, outputPrice, estimatedCost, new Date().toISOString(),
  );
}

export function getAgentUsageSummary(days = 30): AgentUsageSummary {
  const boundedDays = Math.max(1, Math.min(365, Math.floor(days)));
  const since = new Date(Date.now() - boundedDays * 24 * 60 * 60 * 1000).toISOString();
  const db = getDatabase();
  const total = db.prepare(`
    SELECT COUNT(*) AS calls,
      COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
      COALESCE(SUM(completion_tokens), 0) AS completionTokens,
      SUM(estimated_cost_usd) AS estimatedCostUsd,
      SUM(CASE WHEN estimated_cost_usd IS NULL THEN 1 ELSE 0 END) AS unpricedCalls
    FROM agent_usage_events WHERE created_at >= ?
  `).get(since) as Omit<AgentUsageSummary, "days" | "byRole">;
  const byRole = db.prepare(`
    SELECT scope, role, provider_id AS providerId, model,
      COUNT(*) AS calls,
      COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
      COALESCE(SUM(completion_tokens), 0) AS completionTokens,
      SUM(estimated_cost_usd) AS estimatedCostUsd,
      SUM(CASE WHEN estimated_cost_usd IS NULL THEN 1 ELSE 0 END) AS unpricedCalls
    FROM agent_usage_events WHERE created_at >= ?
    GROUP BY scope, role, provider_id, model
    ORDER BY calls DESC, role ASC
  `).all(since) as AgentUsageSummary["byRole"];
  return {
    days: boundedDays,
    calls: total.calls,
    promptTokens: total.promptTokens,
    completionTokens: total.completionTokens,
    estimatedCostUsd: total.estimatedCostUsd,
    unpricedCalls: total.unpricedCalls,
    byRole,
  };
}
