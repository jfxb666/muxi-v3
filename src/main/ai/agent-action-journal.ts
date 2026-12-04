import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";
import { touchProject } from "../services/project-service";

/**
 * Agent 写入台账（P1：写操作可撤销）。
 *
 * 设计约束：
 * - 只有真实写入本机数据的任务才记账（扫描新增素材、场景/转写证据），
 *   没有写入就不产生"可以撤销"的假承诺。
 * - 撤销按"后进先出"执行：只要之后还有新的写入，就先拒绝，避免删掉别人依赖的数据。
 * - 撤销只删除"仍然无人引用"的行；被候选、剧情事件、编排片段引用的一律跳过并如实报告。
 * - 撤销需要显式确认字面量，不能由模型或单次点击隐式触发。
 */

export type AgentActionTool = "scan_project" | "prepare_local_evidence";
export type AgentActionStatus = "applied" | "undone";

export const UNDO_CONFIRMATION_TEXT = "确认撤销本次写入";

export interface AgentActionRecord {
  id: string;
  projectId: string;
  runId: string;
  tool: AgentActionTool;
  status: AgentActionStatus;
  title: string;
  detail: string;
  summary: Record<string, number>;
  createdAt: string;
  undoneAt: string | null;
}

export interface UndoPlan {
  actionId: string;
  undoable: boolean;
  blockers: string[];
  counts: { assets: number; evidence: number };
  skipped: { assets: number; evidence: number };
  note: string;
}

export interface UndoResult {
  actionId: string;
  deletedAssets: number;
  deletedEvidence: number;
  skippedAssets: number;
  skippedEvidence: number;
}

interface JournalRow {
  id: string;
  project_id: string;
  run_id: string;
  tool: AgentActionTool;
  status: AgentActionStatus;
  summary_json: string;
  audit_json: string;
  created_at: string;
  undone_at: string | null;
}

interface ActionAudit {
  scanId?: string | null;
  evidenceWatermark?: number | null;
  startedAt?: string;
}

function toSqliteUtc(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) throw new Error("写入台账时间无效");
  return parsed.toISOString().slice(0, 19).replace("T", " ");
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function describe(row: JournalRow, summary: Record<string, number>): { title: string; detail: string } {
  if (row.tool === "scan_project") {
    const assets = summary.assets ?? 0;
    const updated = summary.updated ?? 0;
    return {
      title: `本机素材扫描 · 新增 ${assets} 个素材`,
      detail: updated > 0 ? `同时刷新了 ${updated} 个已有素材的元数据（撤销不会影响它们）` : "撤销会删除这次新导入的素材记录",
    };
  }
  const evidence = summary.evidence ?? 0;
  return {
    title: `本地证据准备 · 新增 ${evidence} 条场景/转写证据`,
    detail: "撤销会删除这次新生成的证据记录；已被人引用的证据会被跳过",
  };
}

/**
 * 任务结束时记账。调用方在 run 结束后调用；没有真实写入时不写任何台账。
 */
export function recordRunAction(input: {
  projectId: string;
  runId: string;
  tool: AgentActionTool;
  startedAt: string;
  scanId?: string | null;
  evidenceWatermark?: number | null;
  result?: Record<string, number>;
}): void {
  const db = getDatabase();
  const startedAt = toSqliteUtc(input.startedAt);
  const summary: Record<string, number> = {};
  if (input.tool === "scan_project") {
    if (!input.scanId) return;
    const row = db.prepare(
      "SELECT COUNT(*) AS c FROM assets WHERE project_id = ? AND scan_run_id = ? AND created_at >= ?"
    ).get(input.projectId, input.scanId, startedAt) as { c: number };
    if (row.c === 0) return;
    summary.assets = row.c;
    if (input.result?.updated !== undefined) summary.updated = input.result.updated;
    if (input.result?.discovered !== undefined) summary.discovered = input.result.discovered;
  } else {
    if (input.evidenceWatermark === null || input.evidenceWatermark === undefined) return;
    const row = db.prepare(
      "SELECT COUNT(*) AS c FROM evidence WHERE project_id = ? AND rowid > ?"
    ).get(input.projectId, input.evidenceWatermark) as { c: number };
    if (row.c === 0) return;
    summary.evidence = row.c;
  }
  db.prepare(
    "INSERT INTO agent_action_journal (id, project_id, run_id, tool, status, summary_json, audit_json, created_at) VALUES (?, ?, ?, ?, 'applied', ?, ?, ?)"
  ).run(
    randomUUID(), input.projectId, input.runId, input.tool,
    JSON.stringify(summary),
    JSON.stringify({
      scanId: input.scanId ?? null,
      evidenceWatermark: input.evidenceWatermark ?? null,
      startedAt: input.startedAt,
    } satisfies ActionAudit),
    new Date().toISOString(),
  );
}

export function getEvidenceWatermark(projectId: string): number {
  const row = getDatabase().prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS m FROM evidence WHERE project_id = ?"
  ).get(projectId) as { m: number };
  return row.m;
}

export function listAgentActions(projectId: string, limit = 10): AgentActionRecord[] {
  const rows = getDatabase().prepare(
    "SELECT * FROM agent_action_journal WHERE project_id = ? ORDER BY created_at DESC LIMIT ?"
  ).all(projectId, Math.max(1, Math.min(limit, 50))) as unknown as JournalRow[];
  return rows.map((row) => {
    const summary = parseJson<Record<string, number>>(row.summary_json, {});
    const { title, detail } = describe(row, summary);
    return {
      id: row.id,
      projectId: row.project_id,
      runId: row.run_id,
      tool: row.tool,
      status: row.status,
      title,
      detail,
      summary,
      createdAt: row.created_at,
      undoneAt: row.undone_at,
    };
  });
}

function loadRow(actionId: string): JournalRow {
  const row = getDatabase().prepare("SELECT * FROM agent_action_journal WHERE id = ?").get(actionId) as JournalRow | undefined;
  if (!row) throw new Error("写入记录不存在或已被清理");
  return row;
}

function countScanTargets(projectId: string, audit: ActionAudit) {
  if (!audit.scanId || !audit.startedAt) return { total: 0, blocked: 0 };
  return getDatabase().prepare(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN
        EXISTS (SELECT 1 FROM clips c WHERE c.asset_id = assets.id)
        OR EXISTS (SELECT 1 FROM candidates cd WHERE cd.asset_id = assets.id)
        OR EXISTS (SELECT 1 FROM story_events se WHERE se.source_asset_id = assets.id)
        OR EXISTS (SELECT 1 FROM variant_segments vs WHERE vs.asset_id = assets.id)
        OR EXISTS (SELECT 1 FROM evidence ev WHERE ev.asset_id = assets.id)
      THEN 1 ELSE 0 END), 0) AS blocked
    FROM assets
    WHERE project_id = ? AND scan_run_id = ? AND created_at >= ?
  `).get(projectId, audit.scanId, toSqliteUtc(audit.startedAt)) as { total: number; blocked: number };
}

function countEvidenceTargets(projectId: string, audit: ActionAudit) {
  if (audit.evidenceWatermark === null || audit.evidenceWatermark === undefined) return { total: 0, blocked: 0 };
  return getDatabase().prepare(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN
        EXISTS (SELECT 1 FROM story_evidence_links l WHERE l.evidence_id = evidence.id)
        OR EXISTS (SELECT 1 FROM candidates c
                   WHERE c.project_id = evidence.project_id AND c.evidence_ids LIKE '%"' || evidence.id || '"%')
      THEN 1 ELSE 0 END), 0) AS blocked
    FROM evidence
    WHERE project_id = ? AND rowid > ?
  `).get(projectId, audit.evidenceWatermark) as { total: number; blocked: number };
}

export function planAgentUndo(actionId: string): UndoPlan {
  const row = loadRow(actionId);
  const db = getDatabase();
  const audit = parseJson<ActionAudit>(row.audit_json, {});
  const blockers: string[] = [];

  if (row.status === "undone") blockers.push("这次写入已经撤销过了");
  const newer = db.prepare(
    "SELECT COUNT(*) AS c FROM agent_action_journal WHERE project_id = ? AND status = 'applied' AND created_at > ?"
  ).get(row.project_id, row.created_at) as { c: number };
  if (newer.c > 0) blockers.push("这次写入之后还有新的写入；请先撤销更新的那次，避免删掉后续步骤依赖的数据");

  const scanCounts = row.tool === "scan_project" ? countScanTargets(row.project_id, audit) : { total: 0, blocked: 0 };
  const evidenceCounts = row.tool === "prepare_local_evidence" ? countEvidenceTargets(row.project_id, audit) : { total: 0, blocked: 0 };
  const deletableAssets = row.tool === "scan_project" ? scanCounts.total - scanCounts.blocked : 0;
  const deletableEvidence = row.tool === "prepare_local_evidence" ? evidenceCounts.total - evidenceCounts.blocked : 0;

  if (blockers.length === 0 && deletableAssets + deletableEvidence === 0) {
    blockers.push("这些数据已经被后续步骤引用（候选/剧情/编排），撤销会破坏审核链路，因此不再自动删除");
  }

  return {
    actionId,
    undoable: blockers.length === 0,
    blockers,
    counts: { assets: deletableAssets, evidence: deletableEvidence },
    skipped: {
      assets: row.tool === "scan_project" ? scanCounts.blocked : 0,
      evidence: row.tool === "prepare_local_evidence" ? evidenceCounts.blocked : 0,
    },
    note: row.tool === "scan_project"
      ? "撤销只删除本次扫描新增且仍无人引用的素材记录；磁盘上的原视频文件不会被动。缩略图缓存可能残留。"
      : "撤销只删除本次准备产生的场景/转写证据记录；原视频与已有候选不会被动。",
  };
}

export function applyAgentUndo(actionId: string, confirmation: string): UndoResult {
  if (confirmation !== UNDO_CONFIRMATION_TEXT) {
    throw new Error(`撤销需要显式确认：${UNDO_CONFIRMATION_TEXT}`);
  }
  const db = getDatabase();
  return inImmediateTransaction(db, () => {
    const plan = planAgentUndo(actionId);
    if (!plan.undoable) throw new Error(plan.blockers.join("；"));
    const row = loadRow(actionId);
    const audit = parseJson<ActionAudit>(row.audit_json, {});

    let deletedAssets = 0;
    let deletedEvidence = 0;
    if (row.tool === "scan_project" && audit.scanId && audit.startedAt) {
      const result = db.prepare(`
        DELETE FROM assets
        WHERE project_id = ? AND scan_run_id = ? AND created_at >= ?
          AND NOT EXISTS (SELECT 1 FROM clips c WHERE c.asset_id = assets.id)
          AND NOT EXISTS (SELECT 1 FROM candidates cd WHERE cd.asset_id = assets.id)
          AND NOT EXISTS (SELECT 1 FROM story_events se WHERE se.source_asset_id = assets.id)
          AND NOT EXISTS (SELECT 1 FROM variant_segments vs WHERE vs.asset_id = assets.id)
          AND NOT EXISTS (SELECT 1 FROM evidence ev WHERE ev.asset_id = assets.id)
      `).run(row.project_id, audit.scanId, toSqliteUtc(audit.startedAt));
      deletedAssets = Number(result.changes);
    }
    if (row.tool === "prepare_local_evidence" && audit.evidenceWatermark !== null && audit.evidenceWatermark !== undefined) {
      const result = db.prepare(`
        DELETE FROM evidence
        WHERE project_id = ? AND rowid > ?
          AND NOT EXISTS (SELECT 1 FROM story_evidence_links l WHERE l.evidence_id = evidence.id)
          AND NOT EXISTS (SELECT 1 FROM candidates c
                          WHERE c.project_id = evidence.project_id AND c.evidence_ids LIKE '%"' || evidence.id || '"%')
      `).run(row.project_id, audit.evidenceWatermark);
      deletedEvidence = Number(result.changes);
    }
    if (deletedAssets + deletedEvidence === 0) throw new Error("撤销时没有可安全删除的数据；没有改动任何记录");

    db.prepare("UPDATE agent_action_journal SET status = 'undone', undone_at = ? WHERE id = ? AND status = 'applied'")
      .run(new Date().toISOString(), actionId);
    touchProject(row.project_id);
    return {
      actionId,
      deletedAssets,
      deletedEvidence,
      skippedAssets: plan.skipped.assets,
      skippedEvidence: plan.skipped.evidence,
    };
  });
}
