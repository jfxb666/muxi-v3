import { getDatabase } from "../database/connection";

/**
 * 一个方案（含它的历史版本）到底交出去过几次、哪一版成的（SPEC-10 §25.142）。
 *
 * 计划粒度的计数只回答「这一版试了几次」；用户真正想知道的是「这个方案交出去过
 * 几次」——v1 失败、v2 成功后，v1 的那些失败不该从界面上消失。所以按 `variant_id`
 * 串起版本链，而不是按 `edit_plan_id`。
 */

export interface ChainEntry {
  planId: string;
  planVersion: number;
  target: "mp4" | "jianying";
  status: string;
  attempt: number;
  startedAt: string;
  finishedAt: string | null;
  errorCode: string | null;
}

export interface ChainHistory {
  variantId: string | null;
  /** 版本链上出现过的 planVersion，升序；没有版本链时只有一个。 */
  versions: number[];
  /** 最近在前。 */
  entries: ChainEntry[];
}

export function deliveryChainHistory(input: {
  editPlanId: string;
  limit?: number;
}): ChainHistory {
  const db = getDatabase();
  const plan = db
    .prepare("SELECT variant_id, project_id FROM edit_plans WHERE id = ?")
    .get(input.editPlanId) as { variant_id: string | null; project_id: string } | undefined;

  const limit = Math.min(Math.max(input.limit ?? 20, 1), 200);
  const sql = plan?.variant_id
    ? `SELECT j.edit_plan_id AS planId, p.plan_version AS planVersion, j.target, j.status,
              j.attempt, j.started_at AS startedAt, j.finished_at AS finishedAt, j.error_code AS errorCode
         FROM delivery_jobs j JOIN edit_plans p ON p.id = j.edit_plan_id
        WHERE p.project_id = ? AND p.variant_id = ?
        ORDER BY j.rowid DESC LIMIT ?`
    : `SELECT j.edit_plan_id AS planId, p.plan_version AS planVersion, j.target, j.status,
              j.attempt, j.started_at AS startedAt, j.finished_at AS finishedAt, j.error_code AS errorCode
         FROM delivery_jobs j JOIN edit_plans p ON p.id = j.edit_plan_id
        WHERE j.edit_plan_id = ?
        ORDER BY j.rowid DESC LIMIT ?`;

  const rows = (
    plan?.variant_id
      ? db.prepare(sql).all(plan.project_id, plan.variant_id, limit)
      : db.prepare(sql).all(input.editPlanId, limit)
  ) as unknown as ChainEntry[];

  const entries = rows.map((row) => ({
    ...row,
    planVersion: Number(row.planVersion),
    attempt: Number(row.attempt),
  }));
  const versions = [...new Set(entries.map((entry) => entry.planVersion))].sort((a, b) => a - b);
  return { variantId: plan?.variant_id ?? null, versions, entries };
}
