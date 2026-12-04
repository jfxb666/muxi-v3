import { getDatabase } from "../database/connection";

/**
 * 交付历史统计：这条方案/这个项目到底稳不稳。
 *
 * 界面此前只显示最近 40 条任务，看完仍需自己数。成功率是重试决策的直接依据
 * （「交过 12 次成 9 次」和「交过 2 次成 1 次」该给的建议不一样），
 * 也是判断某方案是否值得继续投入的证据。
 *
 * 口径（刻意写死，避免各处各算一套）：
 * - `cancelled` 不计入分母：用户主动取消不该算作失败，否则「反复改一版就取消」
 *   会把一条本来正常的方案压成低成功率；
 * - 分母是 `succeeded + failed`，少于 `MIN_DECIDED_SAMPLES` 时 `successRate: null`，
 *   界面写「样本不足」——1/1 是 100%，但它说明不了稳定性。
 */

export const MIN_DECIDED_SAMPLES = 3;

export type DeliveryStatusCount =
  | "queued"
  | "running"
  | "verifying"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface DeliveryStats {
  total: number;
  byStatus: Record<DeliveryStatusCount, number>;
  /** `succeeded + failed`；取消与进行中都不算。 */
  decided: number;
  /** 0–1 之间；`decided < MIN_DECIDED_SAMPLES` 时为 null。 */
  successRate: number | null;
  /** 最近一次成功交付的端口耗时，供界面与基准对照。 */
  medianPortMs: number | null;
}

const EMPTY_BY_STATUS: Record<DeliveryStatusCount, number> = {
  queued: 0,
  running: 0,
  verifying: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
};

export function deliveryStats(input: {
  projectId: string;
  editPlanId?: string;
  target?: "mp4" | "jianying";
}): DeliveryStats {
  const rows = getDatabase()
    .prepare(
      `SELECT status, COUNT(*) AS count
         FROM delivery_jobs
        WHERE project_id = ?
          AND (? IS NULL OR edit_plan_id = ?)
          AND (? IS NULL OR target = ?)
        GROUP BY status`
    )
    .all(
      input.projectId,
      input.editPlanId ?? null,
      input.editPlanId ?? null,
      input.target ?? null,
      input.target ?? null,
    ) as unknown as Array<{ status: string; count: number }>;

  const byStatus = { ...EMPTY_BY_STATUS };
  for (const row of rows) {
    if (row.status in byStatus) byStatus[row.status as DeliveryStatusCount] = row.count;
  }
  const total = Object.values(byStatus).reduce((sum, value) => sum + value, 0);
  const decided = byStatus.succeeded + byStatus.failed;
  const successRate = decided >= MIN_DECIDED_SAMPLES ? byStatus.succeeded / decided : null;

  return {
    total,
    byStatus,
    decided,
    successRate,
    medianPortMs: medianPortMs(input),
  };
}

function medianPortMs(input: { projectId: string; editPlanId?: string; target?: "mp4" | "jianying" }): number | null {
  const rows = getDatabase()
    .prepare(
      `SELECT e.payload_json AS payload
         FROM delivery_events e
         JOIN delivery_jobs j ON j.id = e.delivery_job_id
        WHERE j.project_id = ? AND j.status = 'succeeded' AND e.kind = 'succeeded'
          AND (? IS NULL OR j.edit_plan_id = ?)
          AND (? IS NULL OR j.target = ?)
        ORDER BY e.rowid DESC
        LIMIT 10`
    )
    .all(
      input.projectId,
      input.editPlanId ?? null,
      input.editPlanId ?? null,
      input.target ?? null,
      input.target ?? null,
    ) as unknown as Array<{ payload: string | null }>;

  const values: number[] = [];
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload ?? "null") as { timings?: { portMs?: unknown } };
      if (typeof payload?.timings?.portMs === "number" && Number.isFinite(payload.timings.portMs)) {
        values.push(payload.timings.portMs);
      }
    } catch {
      continue;
    }
  }
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? Math.round(sorted[middle]!)
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}
