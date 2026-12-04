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

/** 时间窗口内的同一套口径（SPEC-10 §25.109）。 */
export interface DeliveryStatsWindow {
  days: number;
  total: number;
  decided: number;
  successRate: number | null;
}

export interface DeliveryStats {
  total: number;
  byStatus: Record<DeliveryStatusCount, number>;
  /** `succeeded + failed`；取消与进行中都不算。 */
  decided: number;
  /** 0–1 之间；`decided < MIN_DECIDED_SAMPLES` 时为 null。 */
  successRate: number | null;
  /** 最近一次成功交付的端口耗时，供界面与基准对照。 */
  medianPortMs: number | null;
  /** 请求的窗口天数；没请求窗口时为 null。 */
  windowDays: number | null;
  /** 窗口内的数字；与总量同一套口径，便于「最近 vs 全部」对照。 */
  window: DeliveryStatsWindow | null;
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
  /** 只看最近 N 天（按 created_at）。给了才返回 window。 */
  sinceDays?: number;
  now?: Date;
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

  const windowDays = input.sinceDays ?? null;
  const window = windowDays === null ? null : windowStats(input, windowDays);

  return {
    total,
    byStatus,
    decided,
    successRate,
    medianPortMs: medianPortMs(input),
    windowDays,
    window,
  };
}

/**
 * 窗口内的计数：一次查询、条件聚合，不额外往返。
 *
 * 用 `created_at` 而不是 `finished_at` 划窗口：排队三天的任务也是「这周交的」，
 * 按完成时间算会把它算成刚刚发生。
 */
function windowStats(
  input: { projectId: string; editPlanId?: string; target?: "mp4" | "jianying"; now?: Date },
  days: number,
): DeliveryStatsWindow {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - Math.max(days, 1) * 86_400_000).toISOString();
  const sql = [
    "SELECT COUNT(*) AS total,",
    "       SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,",
    "       SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed",
    "  FROM delivery_jobs",
    " WHERE project_id = ?",
    "   AND created_at >= ?",
    "   AND (? IS NULL OR edit_plan_id = ?)",
    "   AND (? IS NULL OR target = ?)",
  ].join("\n");
  const row = getDatabase()
    .prepare(sql)
    .get(
      input.projectId,
      since,
      input.editPlanId ?? null,
      input.editPlanId ?? null,
      input.target ?? null,
      input.target ?? null,
    ) as unknown as { total: number; succeeded: number | null; failed: number | null };

  const succeeded = row.succeeded ?? 0;
  const failed = row.failed ?? 0;
  const decided = succeeded + failed;
  return {
    days,
    total: row.total,
    decided,
    successRate: decided >= MIN_DECIDED_SAMPLES ? succeeded / decided : null,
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

/** 一条计划的交付足迹（SPEC-10 §25.111）。 */
export interface PlanDeliveryCount {
  planId: string;
  total: number;
  succeeded: number;
  failed: number;
  /** 其中几次跑的是该计划**当前**的 CEP 内容（按 spec_sha256 比对）。 */
  currentVersion: number;
  /** 最近一次任务的状态；没有任务时为 null。 */
  lastStatus: DeliveryStatusCount | null;
  lastAt: string | null;
}

/**
 * 每条方案被交付过几次、最后一次成没成。
 *
 * 面板原来只知道「这条计划存在」，不知道「交过几次」。选版本时最该看的就是这个：
 * 校验通过但交过三次全失败，和一次没交过，风险完全不同。
 *
 * 一次查询：聚合与「最近一条」用同一个窗口完成。逐行查会变成 30 次往返，
 * 而这正是上一轮刚在队列里修掉的那类问题。
 */
export function planDeliveryHistory(input: {
  projectId: string;
  editPlanIds?: string[];
}): PlanDeliveryCount[] {
  const ids = input.editPlanIds && input.editPlanIds.length > 0 ? input.editPlanIds : null;
  const sql = [
    "WITH agg AS (",
    "  SELECT j.edit_plan_id AS planId,",
    "         COUNT(*) AS total,",
    "         SUM(CASE WHEN j.status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,",
    "         SUM(CASE WHEN j.status = 'failed' THEN 1 ELSE 0 END) AS failed,",
    "         SUM(CASE WHEN j.spec_sha256 = p.spec_sha256 THEN 1 ELSE 0 END) AS currentVersion,",
    "         MAX(j.rowid) AS lastRow",
    "    FROM delivery_jobs j LEFT JOIN edit_plans p ON p.id = j.edit_plan_id",
    "   WHERE j.project_id = ? AND j.edit_plan_id IS NOT NULL",
    ids ? "     AND j.edit_plan_id IN (" + ids.map(() => "?").join(", ") + ")" : "",
    "   GROUP BY j.edit_plan_id",
    ")",
    "SELECT a.planId, a.total, a.succeeded, a.failed, a.currentVersion, l.status AS lastStatus, l.created_at AS lastAt",
    "  FROM agg a JOIN delivery_jobs l ON l.rowid = a.lastRow",
  ]
    .filter((line) => line.length > 0)
    .join("\n");

  const rows = getDatabase()
    .prepare(sql)
    .all(input.projectId, ...(ids ?? [])) as unknown as Array<{
    planId: string;
    total: number;
    succeeded: number | null;
    failed: number | null;
    currentVersion: number | null;
    lastStatus: string | null;
    lastAt: string | null;
  }>;

  return rows.map((row) => ({
    planId: row.planId,
    total: row.total,
    succeeded: row.succeeded ?? 0,
    failed: row.failed ?? 0,
    currentVersion: row.currentVersion ?? 0,
    lastStatus: (row.lastStatus as DeliveryStatusCount | null) ?? null,
    lastAt: row.lastAt,
  }));
}
