import { getDatabase } from "../database/connection";
import { listProjectOverviews } from "../services/project-service";
import { getProjectEvidenceCounts } from "../services/evidence-service";
import { latestScanRun } from "../services/scan-service";
import { getWhisperStatus } from "../media/whisper";
import { listTasks } from "../services/task-service";
import { getEnvironmentCheck } from "../services/environment-check-service";
import type { AgentReadToolName, AgentToolArguments } from "./agent-tools";

/**
 * Agent 只读工具的实现层。
 *
 * 铁律：这里的任何返回值都可能被发送到云端模型，因此
 * - 绝不返回本机绝对路径、素材文件名、缩略图、转写原文或媒体字节；
 * - 只返回计数、状态、时长、置信度等统计字段；
 * - 每个列表都有硬上限，避免把整库记录灌进上下文。
 */

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const MAX_TEXT = 120;

function clampLimit(value: number | undefined): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) return DEFAULT_LIMIT;
  return Math.min(value as number, MAX_LIMIT);
}

function clipText(value: string | null | undefined, max = MAX_TEXT): string {
  if (!value) return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max) + "…" : text;
}

export interface SafeProjectContext {
  rootStatus: string;
  rightsConfirmed: boolean;
  assetCount: number;
  availableAssetCount: number;
  sceneEvidenceCount: number;
  sceneEvidenceAssetCount: number;
  transcriptSegmentCount: number;
  localAsrReady: boolean;
  latestScan: {
    status: string; discovered: number; processed: number; imported: number;
    updated: number; skipped: number; failed: number;
  } | null;
  analyzedAssetCount: number;
  pendingCandidateCount: number;
  approvedCandidateCount: number;
  completedRenderCount: number;
  exportCount: number;
}

export function buildSafeProjectContext(projectId: string): SafeProjectContext {
  const overview = listProjectOverviews().find((row) => row.id === projectId);
  if (!overview) throw new Error("当前项目不存在");
  const evidenceCounts = getProjectEvidenceCounts(projectId);
  const latestScan = latestScanRun(projectId);
  return {
    rootStatus: overview.root_status,
    rightsConfirmed: Boolean(overview.rights_confirmed_at),
    assetCount: overview.asset_count,
    availableAssetCount: overview.assets_ready,
    sceneEvidenceCount: evidenceCounts.sceneCount,
    sceneEvidenceAssetCount: evidenceCounts.sceneAssetCount,
    transcriptSegmentCount: evidenceCounts.transcriptSegmentCount,
    localAsrReady: getWhisperStatus().ready,
    latestScan: latestScan ? {
      status: latestScan.status,
      discovered: latestScan.discovered_count,
      processed: latestScan.processed_count,
      imported: latestScan.imported_count,
      updated: latestScan.updated_count,
      skipped: latestScan.skipped_count,
      failed: latestScan.failed_count,
    } : null,
    analyzedAssetCount: overview.analyzed_count,
    pendingCandidateCount: overview.pending_candidates,
    approvedCandidateCount: overview.approved_candidates,
    completedRenderCount: overview.completed_renders,
    exportCount: overview.export_count,
  };
}

function listPendingCandidates(projectId: string, limit: number) {
  const db = getDatabase();
  const total = db.prepare(
    "SELECT COUNT(*) AS c FROM candidates WHERE project_id = ? AND review_status = 'pending'"
  ).get(projectId) as { c: number };
  const byStatus = db.prepare(
    "SELECT review_status, COUNT(*) AS c FROM candidates WHERE project_id = ? GROUP BY review_status"
  ).all(projectId) as Array<{ review_status: string; c: number }>;
  const rows = db.prepare(`
    SELECT id, start_ms, end_ms, reason, confidence, source, evidence_status, created_at
    FROM candidates WHERE project_id = ? AND review_status = 'pending'
    ORDER BY created_at DESC LIMIT ?
  `).all(projectId, limit) as Array<{
    id: string; start_ms: number; end_ms: number; reason: string; confidence: string;
    source: string; evidence_status: string; created_at: string;
  }>;
  return {
    pendingTotal: total.c,
    byReviewStatus: Object.fromEntries(byStatus.map((row) => [row.review_status, row.c])),
    returned: rows.length,
    items: rows.map((row) => ({
      candidateId: row.id,
      startSec: Math.round(row.start_ms / 1000),
      endSec: Math.round(row.end_ms / 1000),
      durationSec: Math.round((row.end_ms - row.start_ms) / 1000),
      reason: clipText(row.reason),
      confidence: row.confidence,
      source: row.source,
      evidenceStatus: row.evidence_status,
      createdAt: row.created_at,
    })),
  };
}

function getStoryThreads(projectId: string, limit: number) {
  const db = getDatabase();
  const counts = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM story_entities WHERE project_id = ?) AS entities,
      (SELECT COUNT(*) FROM story_events WHERE project_id = ?) AS events,
      (SELECT COUNT(*) FROM story_relations WHERE project_id = ?) AS relations,
      (SELECT COUNT(*) FROM story_threads WHERE project_id = ?) AS threads,
      (SELECT COUNT(*) FROM story_threads WHERE project_id = ? AND review_status = 'human_confirmed') AS confirmedThreads
  `).get(projectId, projectId, projectId, projectId, projectId) as {
    entities: number; events: number; relations: number; threads: number; confirmedThreads: number;
  };
  const rows = db.prepare(`
    SELECT t.id, t.thread_type, t.title, t.description, t.confidence, t.review_status,
      (SELECT COUNT(*) FROM story_thread_events te WHERE te.thread_id = t.id) AS event_count,
      (SELECT COUNT(*) FROM candidate_story_links l WHERE l.thread_id = t.id) AS candidate_link_count
    FROM story_threads t WHERE t.project_id = ?
    ORDER BY t.thread_type, t.created_at LIMIT ?
  `).all(projectId, limit) as Array<{
    id: string; thread_type: string; title: string; description: string; confidence: string;
    review_status: string; event_count: number; candidate_link_count: number;
  }>;
  return {
    ...counts,
    returned: rows.length,
    items: rows.map((row) => ({
      threadId: row.id,
      type: row.thread_type,
      title: clipText(row.title, 80),
      summary: clipText(row.description),
      confidence: row.confidence,
      reviewStatus: row.review_status,
      eventCount: row.event_count,
      candidateLinkCount: row.candidate_link_count,
    })),
  };
}

function getBatchPlan(projectId: string, limit: number) {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT id, name, status, target_count, min_count, max_count, duration_min_sec, duration_max_sec,
           strategy, estimated_capacity_min, estimated_capacity_max, api_budget_usd, created_at
    FROM batches WHERE project_id = ? ORDER BY created_at DESC LIMIT ?
  `).all(projectId, limit) as Array<{
    id: string; name: string; status: string; target_count: number; min_count: number; max_count: number;
    duration_min_sec: number; duration_max_sec: number; strategy: string;
    estimated_capacity_min: number | null; estimated_capacity_max: number | null;
    api_budget_usd: number | null; created_at: string;
  }>;
  const variantRows = db.prepare(`
    SELECT b.id AS batch_id, v.status, v.plan_status, COUNT(*) AS c
    FROM batches b JOIN variants v ON v.batch_id = b.id
    WHERE b.project_id = ? GROUP BY b.id, v.status, v.plan_status
  `).all(projectId) as Array<{ batch_id: string; status: string; plan_status: string; c: number }>;
  const totals = new Map<string, { total: number; byStatus: Record<string, number>; byPlanStatus: Record<string, number> }>();
  for (const row of variantRows) {
    const entry = totals.get(row.batch_id) ?? { total: 0, byStatus: {}, byPlanStatus: {} };
    entry.total += row.c;
    entry.byStatus[row.status] = (entry.byStatus[row.status] ?? 0) + row.c;
    entry.byPlanStatus[row.plan_status] = (entry.byPlanStatus[row.plan_status] ?? 0) + row.c;
    totals.set(row.batch_id, entry);
  }
  return {
    returned: rows.length,
    items: rows.map((row) => ({
      batchId: row.id,
      name: clipText(row.name, 60) || "未命名批次",
      status: row.status,
      targetCount: row.target_count,
      countRange: { min: row.min_count, max: row.max_count },
      durationRangeSec: { min: row.duration_min_sec, max: row.duration_max_sec },
      strategy: row.strategy,
      estimatedCapacity: row.estimated_capacity_min === null
        ? null
        : { min: row.estimated_capacity_min, max: row.estimated_capacity_max },
      apiBudgetUsd: row.api_budget_usd,
      variants: totals.get(row.id) ?? { total: 0, byStatus: {}, byPlanStatus: {} },
      createdAt: row.created_at,
    })),
  };
}

function getRecentTasks(projectId: string, limit: number, filter: "all" | "active" | "failed" | "done") {
  const rows = listTasks(projectId, filter, limit);
  const counts = getDatabase().prepare(
    "SELECT status, COUNT(*) AS c FROM render_jobs WHERE project_id = ? GROUP BY status"
  ).all(projectId) as Array<{ status: string; c: number }>;
  return {
    byStatus: Object.fromEntries(counts.map((row) => [row.status, row.c])),
    returned: rows.length,
    items: rows.map((row) => ({
      taskId: row.id,
      status: row.status,
      stage: row.progress_stage,
      progressPercent: Math.round(row.progress_percent),
      qaStatus: row.qa_status,
      approvalDecision: row.approval_decision,
      variantTitle: clipText(row.variant_title, 60) || null,
      batchName: clipText(row.batch_name, 60) || null,
      errorCode: row.error_code,
      errorMessage: clipText(row.error_message, 200) || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  };
}

async function getEnvHealth() {
  const report = await getEnvironmentCheck();
  return {
    platform: report.platform,
    requiredReady: report.requiredReady,
    generatedAt: report.generatedAt,
    items: report.items.map((item) => ({
      id: item.id,
      label: item.label,
      level: item.level,
      available: item.available,
      // detail 只包含版本号或目录名，不含绝对路径。
      detail: clipText(item.detail, 80) || null,
      guidance: clipText(item.guidance, 200) || null,
    })),
  };
}

export type AgentToolExecution =
  | { ok: true; data: unknown }
  | { ok: false; error: string; errorCode: string };

export async function executeAgentReadTool(
  name: AgentReadToolName,
  args: AgentToolArguments,
  projectId: string,
): Promise<AgentToolExecution> {
  try {
    switch (name) {
      case "get_project_status":
        return { ok: true, data: buildSafeProjectContext(projectId) };
      case "list_pending_candidates":
        return { ok: true, data: listPendingCandidates(projectId, clampLimit(args.limit)) };
      case "get_story_threads":
        return { ok: true, data: getStoryThreads(projectId, clampLimit(args.limit)) };
      case "get_batch_plan":
        return { ok: true, data: getBatchPlan(projectId, clampLimit(args.limit)) };
      case "get_recent_tasks":
        return {
          ok: true,
          data: getRecentTasks(projectId, clampLimit(args.limit), args.filter ?? "all"),
        };
      case "get_env_health":
        return { ok: true, data: await getEnvHealth() };
      default:
        return { ok: false, error: "TOOL_NOT_ALLOWED：该工具不在当前会话的只读白名单中", errorCode: "TOOL_NOT_ALLOWED" };
    }
  } catch {
    return {
      ok: false,
      error: "TOOL_UNAVAILABLE：该工具的数据暂时不可用，请如实说明并让用户到对应页面查看",
      errorCode: "TOOL_UNAVAILABLE",
    };
  }
}
