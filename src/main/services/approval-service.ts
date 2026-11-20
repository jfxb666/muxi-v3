import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";

export interface QaSummary {
  id: string;
  overall_status: string;
  created_at: string;
}

export interface ApprovalRow {
  id: string;
  render_job_id: string;
  decision: string;
  reason: string | null;
  reviewer_label: string | null;
  qa_report_id: string | null;
  invalidated_at: string | null;
  invalidated_reason: string | null;
  created_at: string;
}

export interface CreateApprovalInput {
  renderJobId: string;
  decision: "approved" | "rejected";
  reason?: string;
  reviewerLabel?: string;
}

export function getLatestQaReport(renderJobId: string): QaSummary | undefined {
  return getDatabase().prepare(
    `SELECT id, overall_status, created_at
       FROM qa_reports
      WHERE render_job_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1`
  ).get(renderJobId) as QaSummary | undefined;
}

export function getLatestValidApproval(renderJobId: string): ApprovalRow | undefined {
  return getDatabase().prepare(
    `SELECT id, render_job_id, decision, reason, reviewer_label, qa_report_id,
            invalidated_at, invalidated_reason, created_at
       FROM approvals
      WHERE render_job_id = ? AND invalidated_at IS NULL
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1`
  ).get(renderJobId) as ApprovalRow | undefined;
}

export function listApprovals(renderJobId: string): ApprovalRow[] {
  return getDatabase().prepare(
    `SELECT id, render_job_id, decision, reason, reviewer_label, qa_report_id,
            invalidated_at, invalidated_reason, created_at
       FROM approvals
      WHERE render_job_id = ?
      ORDER BY created_at ASC, rowid ASC`
  ).all(renderJobId) as unknown as ApprovalRow[];
}

export function createApproval(input: CreateApprovalInput): string {
  const db = getDatabase();
  const job = db.prepare("SELECT status FROM render_jobs WHERE id = ?").get(input.renderJobId) as
    | { status: string }
    | undefined;
  if (!job) throw new Error("渲染任务不存在");
  if (job.status !== "completed") {
    throw new Error(`当前渲染状态为 ${job.status}，只有已完成成片才能人工审批`);
  }

  const qa = getLatestQaReport(input.renderJobId);
  if (!qa) throw new Error("缺少 QA 记录，不能审批");
  if (qa.overall_status === "failed" && input.decision === "approved") {
    throw new Error("QA 存在阻断项，不能批准");
  }
  if (input.decision === "approved" && qa.overall_status === "warning" && !input.reason?.trim()) {
    throw new Error("QA 为警告状态，批准时必须填写人工确认理由");
  }

  const id = randomUUID();
  db.prepare(
    `INSERT INTO approvals
       (id, render_job_id, decision, reason, reviewer_label, qa_report_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.renderJobId,
    input.decision,
    input.reason?.trim() || null,
    input.reviewerLabel?.trim() || null,
    qa.id
  );
  return id;
}

export function invalidateApprovals(renderJobId: string, reason: string): number {
  const result = getDatabase().prepare(
    `UPDATE approvals
        SET invalidated_at = datetime('now'), invalidated_reason = ?
      WHERE render_job_id = ? AND invalidated_at IS NULL`
  ).run(reason.slice(0, 500), renderJobId);
  return Number(result.changes);
}

export function getExportAuthorization(renderJobId: string): { qa: QaSummary; approval: ApprovalRow } {
  const qa = getLatestQaReport(renderJobId);
  if (!qa) throw new Error("缺少 QA 记录，不能导出");
  if (qa.overall_status === "failed") throw new Error("QA 未通过，不能导出");

  const approval = getLatestValidApproval(renderJobId);
  if (!approval) throw new Error("尚未人工批准，不能导出");
  if (approval.decision !== "approved") throw new Error("人工审核未通过（最近一次为驳回），不能导出");
  if (approval.qa_report_id !== qa.id) {
    throw new Error("人工批准未绑定当前 QA 结果，请重新审核后再导出");
  }
  return { qa, approval };
}
