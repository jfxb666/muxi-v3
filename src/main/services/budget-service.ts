import { getDatabase } from "../database/connection";

export type BudgetSeverity = "unset" | "ok" | "at_limit" | "over" | "unknown";

export interface ProjectAiSpend {
  completedRuns: number;
  pricedRuns: number;
  unpricedRuns: number;
  knownCostUsd: number;
}

export interface BudgetStatus {
  scope: "project_ai_spend";
  batchId: string;
  budgetUsd: number | null;
  spentUsd: number | null;
  spentIsLowerBound: boolean;
  remainingUsd: number | null;
  pricedRuns: number;
  unpricedRuns: number;
  completedRuns: number;
  allowed: boolean;
  verified: boolean;
  severity: BudgetSeverity;
  reason: string;
  note: string;
}

const COST_NOTE =
  "已用金额按项目累计 AI 分析成本统计；analysis_runs 未绑定批次，同一项目多个批次会看到相同累计值。失败请求未计入。";

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function normalizeApiBudget(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("API 预算必须是数字");
  }
  if (value < 0 || value > 10_000) {
    throw new Error("API 预算必须在 $0–$10000 之间");
  }
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    throw new Error("API 预算最多保留两位小数");
  }
  return Math.round(value * 100) / 100;
}

export function getProjectAiSpend(projectId: string): ProjectAiSpend {
  const db = getDatabase();
  const row = db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_runs,
       COALESCE(SUM(CASE WHEN status = 'completed' AND estimated_cost_usd IS NOT NULL THEN 1 ELSE 0 END), 0) AS priced_runs,
       COALESCE(SUM(CASE WHEN status = 'completed' AND estimated_cost_usd IS NULL THEN 1 ELSE 0 END), 0) AS unpriced_runs,
       COALESCE(SUM(CASE WHEN status = 'completed' AND estimated_cost_usd IS NOT NULL THEN estimated_cost_usd ELSE 0 END), 0) AS known_cost_usd
     FROM analysis_runs WHERE project_id = ?`
  ).get(projectId) as {
    completed_runs: number;
    priced_runs: number;
    unpriced_runs: number;
    known_cost_usd: number;
  };
  return {
    completedRuns: row.completed_runs,
    pricedRuns: row.priced_runs,
    unpricedRuns: row.unpriced_runs,
    knownCostUsd: round4(row.known_cost_usd),
  };
}

export function evaluateBudget(batchId: string, budgetUsd: number | null, spend: ProjectAiSpend): BudgetStatus {
  const spentUsd = spend.pricedRuns > 0
    ? spend.knownCostUsd
    : spend.completedRuns === 0
      ? 0
      : null;
  const spentIsLowerBound = spend.unpricedRuns > 0;
  const remainingUsd = budgetUsd === null || spentUsd === null
    ? null
    : round4(budgetUsd - spentUsd);
  const base = {
    scope: "project_ai_spend" as const,
    batchId,
    budgetUsd,
    spentUsd,
    spentIsLowerBound,
    remainingUsd,
    pricedRuns: spend.pricedRuns,
    unpricedRuns: spend.unpricedRuns,
    completedRuns: spend.completedRuns,
    note: COST_NOTE,
  };

  if (budgetUsd === null) {
    return {
      ...base,
      allowed: true,
      verified: false,
      severity: "unset",
      reason: "未设置 API 预算上限，本次不进行预算阻断。",
    };
  }

  if (spentUsd !== null && spentUsd >= budgetUsd) {
    const over = spentUsd > budgetUsd;
    return {
      ...base,
      allowed: false,
      verified: spend.unpricedRuns === 0,
      severity: over ? "over" : "at_limit",
      reason:
        `本批次 API 预算 $${budgetUsd.toFixed(2)} ${over ? "已超出" : "已达到"}：` +
        `项目累计 AI 成本 $${spentUsd.toFixed(4)}${spentIsLowerBound ? "（下限，部分分析未记录金额）" : ""}。` +
        "已阻止启动渲染；请调高预算或移除此上限后重试。",
    };
  }

  if (spentUsd === null || spentIsLowerBound) {
    return {
      ...base,
      allowed: true,
      verified: false,
      severity: "unknown",
      reason: spentUsd === null
        ? `无法核对预算：${spend.completedRuns} 条已完成分析均未记录金额（Provider 未设置单价或模型未返回 usage）。本次不阻断，但不能视为预算通过。`
        : `预算核对不完整：${spend.unpricedRuns} 条已完成分析未记录金额，已记录下限 $${spentUsd.toFixed(4)}。本次不阻断，但不能视为预算通过。`,
    };
  }

  return {
    ...base,
    allowed: true,
    verified: true,
    severity: "ok",
    reason: `预算内：项目累计 AI 成本 $${spentUsd.toFixed(4)}，剩余额度 $${remainingUsd!.toFixed(4)}。`,
  };
}

export function getBatchBudgetStatus(batchId: string): BudgetStatus {
  const db = getDatabase();
  const batch = db.prepare("SELECT id, project_id, api_budget_usd FROM batches WHERE id = ?").get(batchId) as
    | { id: string; project_id: string; api_budget_usd: number | null }
    | undefined;
  if (!batch) throw new Error("批次不存在");
  return evaluateBudget(batch.id, batch.api_budget_usd, getProjectAiSpend(batch.project_id));
}

export function assertBatchBudgetAllowsStart(batchId: string): BudgetStatus {
  const status = getBatchBudgetStatus(batchId);
  if (!status.allowed) throw new Error(status.reason);
  return status;
}
