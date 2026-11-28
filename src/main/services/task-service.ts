import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { estimateRenderResources, type RenderResourceEstimate } from "./resource-estimate";
import { getWorkflowLinkForRenderJob, type WorkflowProvenance } from "./workflow-render-link";

export interface TaskEventInput {
  taskId: string;
  eventType: string;
  stage?: string;
  progress?: number;
  message?: string;
  payloadSafe?: Record<string, unknown>;
}

export function appendTaskEvent(input: TaskEventInput): void {
  const db = getDatabase();
  const row = db.prepare("SELECT COALESCE(MAX(sequence), 0) as max_seq FROM task_events WHERE task_id = ?").get(input.taskId) as { max_seq: number };
  db.prepare(
    "INSERT INTO task_events (task_id, sequence, event_type, stage, progress, message, payload_safe) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(
    input.taskId,
    row.max_seq + 1,
    input.eventType,
    input.stage ?? null,
    input.progress ?? null,
    input.message ?? null,
    input.payloadSafe ? JSON.stringify(input.payloadSafe) : null
  );
}

export function getTaskEvents(taskId: string) {
  const db = getDatabase();
  return db
    .prepare("SELECT * FROM task_events WHERE task_id = ? ORDER BY sequence ASC")
    .all(taskId) as Array<{
    id: number;
    task_id: string;
    sequence: number;
    event_type: string;
    stage: string | null;
    progress: number | null;
    message: string | null;
    payload_safe: string | null;
    created_at: string;
  }>;
}

export type TaskFilter = "all" | "active" | "failed" | "done";

export interface TaskListRow {
  id: string;
  project_id: string;
  clip_id: string;
  clip_name: string;
  asset_path: string | null;
  output_path: string;
  preset: string;
  status: string;
  progress_stage: string;
  progress_percent: number;
  error_code: string | null;
  error_message: string | null;
  variant_id: string | null;
  variant_title: string | null;
  batch_id: string | null;
  batch_name: string | null;
  qa_status: string | null;
  approval_decision: string | null;
  event_count: number;
  created_at: string;
  updated_at: string;
}

const ACTIVE_STATUSES = ["queued", "running", "qa_checking", "paused"];
const FAILED_STATUSES = ["failed", "qa_failed", "cancelled"];

export function listTasks(projectId: string, filter: TaskFilter = "all", limit = 100): TaskListRow[] {
  const db = getDatabase();
  const clauses = ["rj.project_id = ?"];
  const params: Array<string | number> = [projectId];
  if (filter === "active") {
    clauses.push(`rj.status IN (${ACTIVE_STATUSES.map(() => "?").join(",")})`);
    params.push(...ACTIVE_STATUSES);
  } else if (filter === "failed") {
    clauses.push(`rj.status IN (${FAILED_STATUSES.map(() => "?").join(",")})`);
    params.push(...FAILED_STATUSES);
  } else if (filter === "done") {
    clauses.push("rj.status = 'completed'");
  }
  params.push(limit);

  return db.prepare(
    `SELECT rj.id, rj.project_id, rj.clip_id, rj.output_path, rj.preset, rj.status,
            rj.progress_stage, rj.progress_percent, rj.error_code, rj.error_message,
            rj.variant_id, rj.batch_id, rj.created_at, rj.updated_at,
            c.name AS clip_name, a.source_path AS asset_path,
            v.title AS variant_title, b.name AS batch_name,
            (SELECT overall_status FROM qa_reports q WHERE q.render_job_id = rj.id ORDER BY q.created_at DESC LIMIT 1) AS qa_status,
            (SELECT ap.decision
               FROM approvals ap
              WHERE ap.render_job_id = rj.id
                AND ap.invalidated_at IS NULL
                AND ap.qa_report_id = (
                  SELECT q.id FROM qa_reports q
                   WHERE q.render_job_id = rj.id
                   ORDER BY q.created_at DESC, q.rowid DESC LIMIT 1
                )
              ORDER BY ap.created_at DESC, ap.rowid DESC LIMIT 1) AS approval_decision,
            (SELECT COUNT(*) FROM task_events te WHERE te.task_id = rj.id) AS event_count
       FROM render_jobs rj
       JOIN clips c ON c.id = rj.clip_id
       LEFT JOIN assets a ON a.id = c.asset_id
       LEFT JOIN variants v ON v.id = rj.variant_id
       LEFT JOIN batches b ON b.id = rj.batch_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY CASE WHEN rj.status IN ('queued','running','qa_checking','paused') THEN 0 ELSE 1 END,
               rj.created_at DESC
      LIMIT ?`
  ).all(...params) as unknown as TaskListRow[];
}

export interface TaskDetail {
  task: TaskListRow;
  qa: {
    id: string;
    overall_status: string;
    checks: unknown[];
    created_at: string;
  } | null;
  resources: RenderResourceEstimate | null;
  approvals: Array<{
    id: string;
    decision: string;
    reason: string | null;
    reviewer_label: string | null;
    qa_report_id: string | null;
    invalidated_at: string | null;
    invalidated_reason: string | null;
    created_at: string;
  }>;
  events: ReturnType<typeof getTaskEvents>;
  /** 来源工作流运行/阶段（无关联的历史任务为 null）。 */
  workflowLink: WorkflowProvenance | null;
}

function estimateTaskResources(task: TaskListRow): RenderResourceEstimate | null {
  const db = getDatabase();
  let durationMs = 0;
  let segmentCount = 1;
  let assetWidth: number | null = null;
  let assetHeight: number | null = null;
  let assetFps: number | null = null;

  if (task.variant_id) {
    const rows = db.prepare(
      `SELECT COALESCE(vs.end_ms, c.end_ms) - COALESCE(vs.start_ms, c.start_ms) AS duration_ms
         FROM variant_segments vs
         LEFT JOIN candidates c ON c.id = vs.candidate_id
        WHERE vs.variant_id = ?`
    ).all(task.variant_id) as Array<{ duration_ms: number }>;
    durationMs = rows.reduce((sum, row) => sum + row.duration_ms, 0);
    segmentCount = Math.max(1, rows.length);
    const first = db.prepare(
      `SELECT a.width, a.height, a.fps
         FROM variant_segments vs
         LEFT JOIN candidates c ON c.id = vs.candidate_id
         JOIN assets a ON a.id = COALESCE(vs.asset_id, c.asset_id)
        WHERE vs.variant_id = ?
        ORDER BY vs.order_index ASC
        LIMIT 1`
    ).get(task.variant_id) as { width: number | null; height: number | null; fps: number | null } | undefined;
    assetWidth = first?.width ?? null;
    assetHeight = first?.height ?? null;
    assetFps = first?.fps ?? null;
  } else {
    const clip = db.prepare(
      `SELECT c.end_ms - c.start_ms AS duration_ms, a.width, a.height, a.fps
         FROM clips c
         LEFT JOIN assets a ON a.id = c.asset_id
        WHERE c.id = ?`
    ).get(task.clip_id) as { duration_ms: number; width: number | null; height: number | null; fps: number | null } | undefined;
    durationMs = clip?.duration_ms ?? 0;
    assetWidth = clip?.width ?? null;
    assetHeight = clip?.height ?? null;
    assetFps = clip?.fps ?? null;
  }

  if (durationMs <= 0) return null;

  let preset: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(task.preset || "{}");
    if (parsed && typeof parsed === "object") preset = parsed as Record<string, unknown>;
  } catch {
    preset = {};
  }

  const width = Number(preset.width ?? assetWidth ?? 1280);
  const height = Number(preset.height ?? assetHeight ?? 720);
  const fps = Number(preset.fps ?? assetFps ?? 30);
  return estimateRenderResources({
    width: Number.isFinite(width) && width > 0 ? width : 1280,
    height: Number.isFinite(height) && height > 0 ? height : 720,
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    durationMs,
    segmentCount,
  });
}

export function getTaskDetail(taskId: string): TaskDetail | null {
  const db = getDatabase();
  const task = db.prepare(
    `SELECT rj.id, rj.project_id, rj.clip_id, rj.output_path, rj.preset, rj.status,
            rj.progress_stage, rj.progress_percent, rj.error_code, rj.error_message,
            rj.variant_id, rj.batch_id, rj.created_at, rj.updated_at,
            c.name AS clip_name, a.source_path AS asset_path,
            v.title AS variant_title, b.name AS batch_name,
            (SELECT overall_status FROM qa_reports q WHERE q.render_job_id = rj.id ORDER BY q.created_at DESC LIMIT 1) AS qa_status,
            (SELECT ap.decision
               FROM approvals ap
              WHERE ap.render_job_id = rj.id
                AND ap.invalidated_at IS NULL
                AND ap.qa_report_id = (
                  SELECT q.id FROM qa_reports q
                   WHERE q.render_job_id = rj.id
                   ORDER BY q.created_at DESC, q.rowid DESC LIMIT 1
                )
              ORDER BY ap.created_at DESC, ap.rowid DESC LIMIT 1) AS approval_decision,
            (SELECT COUNT(*) FROM task_events te WHERE te.task_id = rj.id) AS event_count
       FROM render_jobs rj
       JOIN clips c ON c.id = rj.clip_id
       LEFT JOIN assets a ON a.id = c.asset_id
       LEFT JOIN variants v ON v.id = rj.variant_id
       LEFT JOIN batches b ON b.id = rj.batch_id
      WHERE rj.id = ?`
  ).get(taskId) as TaskListRow | undefined;
  if (!task) return null;

  const qaRow = db.prepare(
    "SELECT id, overall_status, checks, created_at FROM qa_reports WHERE render_job_id = ? ORDER BY created_at DESC LIMIT 1"
  ).get(taskId) as { id: string; overall_status: string; checks: string; created_at: string } | undefined;

  let checks: unknown[] = [];
  if (qaRow) {
    try {
      const parsed = JSON.parse(qaRow.checks);
      checks = Array.isArray(parsed) ? parsed : [];
    } catch {
      checks = [];
    }
  }

  const approvals = db.prepare(
    `SELECT id, decision, reason, reviewer_label, qa_report_id, invalidated_at, invalidated_reason, created_at
       FROM approvals WHERE render_job_id = ? ORDER BY created_at ASC, rowid ASC`
  ).all(taskId) as Array<{
    id: string;
    decision: string;
    reason: string | null;
    reviewer_label: string | null;
    qa_report_id: string | null;
    invalidated_at: string | null;
    invalidated_reason: string | null;
    created_at: string;
  }>;

  return {
    task,
    qa: qaRow ? { id: qaRow.id, overall_status: qaRow.overall_status, checks, created_at: qaRow.created_at } : null,
    resources: estimateTaskResources(task),
    approvals,
    events: getTaskEvents(taskId),
    workflowLink: getWorkflowLinkForRenderJob(task.project_id, taskId),
  };
}

export function newTaskId(): string {
  return randomUUID();
}

