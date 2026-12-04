import { getDatabase } from "../database/connection";

/**
 * 交付数据的自洽审计。
 *
 * 前面的守卫都在防「写入出错」，这里检查的是**已经落库的数据彼此是否说得通**：
 *
 * - 已取消的任务却挂着产物行：`settle()` 在取消时整段跳过，如果回填没带状态谓词就会这样，
 *   聚合视图会同时显示「已取消」与「有成片」；
 * - 已完成的任务两个子行都为空：用户看到「已完成」却点不到任何东西；
 * - 子行 id 指向不存在的记录：删库/手工改动之后留下的悬空引用。
 *
 * 只读、不修改数据。发现不一致时如实报出来，由上层决定要不要修——审计工具自己动手
 * 修补数据，是另一种谎言。
 */

export type DeliveryInconsistencyKind =
  | "cancelled_with_artifact"
  | "succeeded_without_artifact"
  | "dangling_reference";

export interface DeliveryInconsistency {
  kind: DeliveryInconsistencyKind;
  jobId: string;
  editPlanId: string;
  target: string;
  detail: string;
}

export interface DeliveryAuditResult {
  checked: number;
  issues: DeliveryInconsistency[];
}

interface JobRow {
  id: string;
  edit_plan_id: string;
  target: string;
  status: string;
  render_job_id: string | null;
  draft_export_id: string | null;
}

export function auditDeliveryJobs(input: { projectId?: string } = {}): DeliveryAuditResult {
  const db = getDatabase();
  const rows = (
    input.projectId
      ? db.prepare("SELECT id, edit_plan_id, target, status, render_job_id, draft_export_id FROM delivery_jobs WHERE project_id = ?").all(input.projectId)
      : db.prepare("SELECT id, edit_plan_id, target, status, render_job_id, draft_export_id FROM delivery_jobs").all()
  ) as unknown as JobRow[];

  const issues: DeliveryInconsistency[] = [];
  const push = (row: JobRow, kind: DeliveryInconsistencyKind, detail: string) =>
    issues.push({ kind, jobId: row.id, editPlanId: row.edit_plan_id, target: row.target, detail });

  for (const row of rows) {
    const hasArtifact = Boolean(row.render_job_id || row.draft_export_id);

    if (row.status === "cancelled" && hasArtifact) {
      push(row, "cancelled_with_artifact", `已取消却挂着产物：render_job_id=${row.render_job_id ?? "null"} / draft_export_id=${row.draft_export_id ?? "null"}`);
    }
    if (row.status === "succeeded" && !hasArtifact) {
      push(row, "succeeded_without_artifact", "已完成但没有任何产物行，用户点不到成片或草稿");
    }
    if (row.render_job_id) {
      const exists = db.prepare("SELECT 1 AS ok FROM render_jobs WHERE id = ?").get(row.render_job_id);
      if (!exists) push(row, "dangling_reference", `render_job_id=${row.render_job_id} 在 render_jobs 里不存在`);
    }
    if (row.draft_export_id) {
      const exists = db.prepare("SELECT 1 AS ok FROM draft_exports WHERE id = ?").get(row.draft_export_id);
      if (!exists) push(row, "dangling_reference", `draft_export_id=${row.draft_export_id} 在 draft_exports 里不存在`);
    }
  }

  return { checked: rows.length, issues };
}
