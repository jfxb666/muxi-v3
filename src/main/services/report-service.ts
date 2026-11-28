import { getDatabase } from "../database/connection";
import { getBatchById } from "./batch-service";
import { isAutoRenderEligible } from "../ai/evidence-logic";

export interface BatchReport {
  batch: {
    id: string; name: string; status: string; targetCount: number; minCount: number; maxCount: number;
    platform: string; aspectRatio: string; dedupeThreshold: number;
  };
  funnel: {
    target: number;
    approvedCandidates: number;
    evidenceEligible: number;
    inferredCandidates: number;
    variants: number;
    validVariants: number;
    renderJobs: number;
    renderCompleted: number;
    qaPassed: number;
    approved: number;
    failed: number;
  };
  strategyBreakdown: Array<{
    strategy: string;
    variants: number;
    validVariants: number;
    rendered: number;
    approved: number;
    avgDurationSec: number | null;
  }>;
  failures: Array<{ code: string; message: string; count: number }>;
  avgRenderSeconds: number | null;
  analysisRuns: number;
  apiUsage: {
    scope: "project";
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number | null;
    pricedRuns: number;
    note: string;
  };
  note: string;
}

export function getBatchReport(batchId: string): BatchReport {
  const db = getDatabase();
  const batch = getBatchById(batchId);
  if (!batch) throw new Error("批次不存在");

  const approvedCandidates = db.prepare(
    "SELECT evidence_status FROM candidates WHERE project_id = ? AND review_status = 'approved'"
  ).all(batch.project_id) as Array<{ evidence_status: string }>;
  const evidenceEligible = approvedCandidates.filter((row) => isAutoRenderEligible(row.evidence_status)).length;
  const inferredCandidates = approvedCandidates.length - evidenceEligible;

  const variantRows = db.prepare(
    `SELECT v.id, v.strategy_type, v.plan_status,
            (SELECT COALESCE(SUM(COALESCE(vs.end_ms, c.end_ms) - COALESCE(vs.start_ms, c.start_ms)), 0)
               FROM variant_segments vs LEFT JOIN candidates c ON c.id = vs.candidate_id
              WHERE vs.variant_id = v.id) AS total_duration_ms
       FROM variants v WHERE v.batch_id = ?`
  ).all(batchId) as unknown as Array<{
    id: string; strategy_type: string; plan_status: string; total_duration_ms: number;
  }>;

  const jobRows = db.prepare(
    `SELECT id, variant_id, status, error_code, error_message, created_at, updated_at
       FROM render_jobs WHERE batch_id = ?`
  ).all(batchId) as unknown as Array<{
    id: string; variant_id: string | null; status: string;
    error_code: string | null; error_message: string | null;
    created_at: string; updated_at: string;
  }>;

  const qaRows = db.prepare(
    `SELECT q.render_job_id, q.overall_status FROM qa_reports q
       JOIN render_jobs rj ON rj.id = q.render_job_id WHERE rj.batch_id = ?`
  ).all(batchId) as Array<{ render_job_id: string; overall_status: string }>;
  const qaMap = new Map(qaRows.map((row) => [row.render_job_id, row.overall_status]));

  const approvalRows = db.prepare(
    `SELECT a.render_job_id, a.decision FROM approvals a
       JOIN render_jobs rj ON rj.id = a.render_job_id WHERE rj.batch_id = ?`
  ).all(batchId) as Array<{ render_job_id: string; decision: string }>;
  const approvalMap = new Map(approvalRows.map((row) => [row.render_job_id, row.decision]));

  const renderCompleted = jobRows.filter((row) => row.status === "completed" || row.status === "qa_failed").length;
  const qaPassed = jobRows.filter((row) => {
    const status = qaMap.get(row.id);
    return status === "passed" || status === "warning";
  }).length;
  const approved = jobRows.filter((row) => approvalMap.get(row.id) === "approved").length;
  const failed = jobRows.filter((row) => ["failed", "cancelled"].includes(row.status)).length;

  const strategyMap = new Map<string, {
    strategy: string; variants: number; validVariants: number; rendered: number; approved: number;
    durations: number[];
  }>();
  for (const variant of variantRows) {
    const item = strategyMap.get(variant.strategy_type) || {
      strategy: variant.strategy_type, variants: 0, validVariants: 0, rendered: 0, approved: 0, durations: [],
    };
    item.variants++;
    if (variant.plan_status === "valid") item.validVariants++;
    item.durations.push(variant.total_duration_ms);
    strategyMap.set(variant.strategy_type, item);
  }
  for (const job of jobRows) {
    if (!job.variant_id) continue;
    const variant = variantRows.find((row) => row.id === job.variant_id);
    if (!variant) continue;
    const item = strategyMap.get(variant.strategy_type);
    if (!item) continue;
    if (["completed", "qa_failed"].includes(job.status)) item.rendered++;
    if (approvalMap.get(job.id) === "approved") item.approved++;
  }

  const failureGroups = new Map<string, { code: string; message: string; count: number }>();
  for (const job of jobRows) {
    if (!["failed", "cancelled", "qa_failed"].includes(job.status)) continue;
    const code = job.error_code || (job.status === "qa_failed" ? "QA_FAILED" : job.status.toUpperCase());
    const message = (job.error_message || (job.status === "qa_failed" ? "QA 存在阻断项" : "")).slice(0, 120);
    const key = `${code}|${message}`;
    const item = failureGroups.get(key) || { code, message, count: 0 };
    item.count++;
    failureGroups.set(key, item);
  }

  const completedJobs = jobRows.filter((row) => row.status === "completed");
  const durations = completedJobs
    .map((row) => {
      const start = Date.parse(row.created_at.replace(" ", "T") + "Z");
      const end = Date.parse(row.updated_at.replace(" ", "T") + "Z");
      return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, (end - start) / 1000) : null;
    })
    .filter((value): value is number => value !== null);

  const analysisRuns = db.prepare(
    "SELECT count(*) AS c FROM analysis_runs WHERE project_id = ?"
  ).get(batch.project_id) as { c: number };
  const usage = db.prepare(
    `SELECT COUNT(*) AS c,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            SUM(CASE WHEN estimated_cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS priced_runs,
            COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd
       FROM analysis_runs WHERE project_id = ?`
  ).get(batch.project_id) as {
    c: number; input_tokens: number; output_tokens: number; priced_runs: number | null; cost_usd: number;
  };
  const pricedRuns = usage.priced_runs ?? 0;

  return {
    batch: {
      id: batch.id, name: batch.name, status: batch.status,
      targetCount: batch.target_count, minCount: batch.min_count, maxCount: batch.max_count,
      platform: batch.platform, aspectRatio: batch.aspect_ratio, dedupeThreshold: batch.dedupe_threshold,
    },
    funnel: {
      target: batch.target_count,
      approvedCandidates: approvedCandidates.length,
      evidenceEligible,
      inferredCandidates,
      variants: variantRows.length,
      validVariants: variantRows.filter((row) => row.plan_status === "valid").length,
      renderJobs: jobRows.length,
      renderCompleted,
      qaPassed,
      approved,
      failed,
    },
    strategyBreakdown: [...strategyMap.values()].map((item) => ({
      strategy: item.strategy,
      variants: item.variants,
      validVariants: item.validVariants,
      rendered: item.rendered,
      approved: item.approved,
      avgDurationSec: item.durations.length > 0
        ? Math.round((item.durations.reduce((sum, value) => sum + value, 0) / item.durations.length) / 100) / 10
        : null,
    })),
    failures: [...failureGroups.values()].sort((a, b) => b.count - a.count),
    avgRenderSeconds: durations.length > 0
      ? Math.round((durations.reduce((sum, value) => sum + value, 0) / durations.length) * 10) / 10
      : null,
    analysisRuns: analysisRuns.c,
    apiUsage: {
      scope: "project",
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      estimatedCostUsd: pricedRuns > 0 ? Math.round(usage.cost_usd * 10_000) / 10_000 : null,
      pricedRuns,
      note: pricedRuns > 0
        ? "金额按 Provider 已配置单价估算，仅统计成功完成的分析；当前按项目累计，分析记录未绑定批次"
        : "Provider 未设置单价，仅统计 token，不显示金额；当前按项目累计，分析记录未绑定批次",
    },
    note: "所有数字来自本地数据库与任务事件；API 成本按已配置单价估算，不包含失败重试的潜在消耗；同一项目的多个批次会重复展示项目累计成本。",
  };
}

export function listBatchReports(projectId: string): BatchReport[] {
  const db = getDatabase();
  const rows = db.prepare("SELECT id FROM batches WHERE project_id = ? ORDER BY created_at DESC").all(projectId) as Array<{ id: string }>;
  return rows.map((row) => getBatchReport(row.id));
}
