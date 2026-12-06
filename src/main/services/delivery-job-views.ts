import { getDatabase } from "../database/connection";
import { DeliveryError, isRetryableCode, type DeliveryErrorCode } from "../edit-plan/errors";
import type { DeliveryCheck } from "./delivery-qa";
import type { DeliveryAggregate, DeliveryJobRow, DeliveryJobView, DeliveryStatus } from "./delivery-service";

const DELIVERY_STATUSES = new Set<DeliveryStatus>(["queued", "running", "verifying", "succeeded", "failed", "cancelled"]);

export interface DeliveryJobExtras {
  progress: DeliveryJobView["progress"];
  timings: DeliveryJobView["timings"];
  planVersion: number | null;
  planIsHead: boolean | null;
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 进度只留最近一条事件（按写入顺序 rowid 倒序）。 */
export function readProgress(jobId: string): DeliveryJobView["progress"] {
  const row = getDatabase()
    .prepare(
      `SELECT payload_json, created_at FROM delivery_events
        WHERE delivery_job_id = ? AND kind = 'progress'
        ORDER BY rowid DESC LIMIT 1`,
    )
    .get(jobId) as { payload_json: string | null; created_at: string } | undefined;
  if (!row) return null;
  const payload = parseJsonSafe<{ stage?: string; percent?: number }>(row.payload_json, {});
  const percent = typeof payload.percent === "number" && Number.isFinite(payload.percent) ? payload.percent : null;
  return { stage: payload.stage ?? "running", percent, at: row.created_at };
}

/** 终态事件里记的耗时；没有终态就没有耗时。 */
function readTimings(jobId: string): { portMs: number; qaMs: number } | null {
  const event = getDatabase()
    .prepare(
      "SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind IN ('succeeded','failed') ORDER BY rowid DESC LIMIT 1",
    )
    .get(jobId) as { payload_json: string | null } | undefined;
  const payload = parseJsonSafe<{ timings?: { portMs?: number; qaMs?: number } }>(event?.payload_json ?? null, {});
  const timings = payload.timings;
  if (!timings || typeof timings.portMs !== "number" || typeof timings.qaMs !== "number") return null;
  return { portMs: timings.portMs, qaMs: timings.qaMs };
}

function readPlanVersion(jobId: string): number | null {
  const row = getDatabase()
    .prepare(
      [
        "SELECT p.plan_version AS plan_version",
        "FROM delivery_jobs j LEFT JOIN edit_plans p ON p.id = j.edit_plan_id",
        "WHERE j.id = ?",
      ].join(" "),
    )
    .get(jobId) as { plan_version: number | null } | undefined;
  return row?.plan_version ?? null;
}

function readPlanIsHead(jobId: string): boolean | null {
  const row = getDatabase()
    .prepare(
      [
        "SELECT",
        "  CASE WHEN p.id IS NULL THEN NULL",
        "       WHEN EXISTS (SELECT 1 FROM edit_plans c WHERE c.supersedes_plan_id = p.id) THEN 0",
        "       ELSE 1 END AS is_head",
        "FROM delivery_jobs j LEFT JOIN edit_plans p ON p.id = j.edit_plan_id",
        "WHERE j.id = ?",
      ].join(" "),
    )
    .get(jobId) as { is_head: number | null } | undefined;
  if (!row || row.is_head === null) return null;
  return row.is_head === 1;
}

/** 一次查完一批任务的最新进展、终态耗时与所属计划版本（窗口函数按 rowid 倒序取最新）。 */
export function readExtras(ids: string[]): Map<string, DeliveryJobExtras> {
  const result = new Map<string, DeliveryJobExtras>();
  if (ids.length === 0) return result;
  const placeholders = ids.map(() => "?").join(", ");

  const progressRows = getDatabase()
    .prepare(
      [
        "SELECT delivery_job_id, payload_json, created_at FROM (",
        "  SELECT delivery_job_id, payload_json, created_at,",
        "         ROW_NUMBER() OVER (PARTITION BY delivery_job_id ORDER BY rowid DESC) AS rn",
        "    FROM delivery_events",
        `   WHERE kind = 'progress' AND delivery_job_id IN (${placeholders})`,
        ") WHERE rn = 1",
      ].join("\n"),
    )
    .all(...ids) as unknown as Array<{ delivery_job_id: string; payload_json: string | null; created_at: string }>;

  const terminalRows = getDatabase()
    .prepare(
      [
        "SELECT delivery_job_id, payload_json FROM (",
        "  SELECT delivery_job_id, payload_json,",
        "         ROW_NUMBER() OVER (PARTITION BY delivery_job_id ORDER BY rowid DESC) AS rn",
        "    FROM delivery_events",
        `   WHERE kind IN ('succeeded','failed') AND delivery_job_id IN (${placeholders})`,
        ") WHERE rn = 1",
      ].join("\n"),
    )
    .all(...ids) as unknown as Array<{ delivery_job_id: string; payload_json: string | null }>;

  const planRows = getDatabase()
    .prepare(
      [
        "SELECT j.id AS job_id, p.plan_version AS plan_version,",
        "       CASE WHEN p.id IS NULL THEN NULL",
        "            WHEN EXISTS (SELECT 1 FROM edit_plans c WHERE c.supersedes_plan_id = p.id) THEN 0",
        "            ELSE 1 END AS is_head",
        "  FROM delivery_jobs j LEFT JOIN edit_plans p ON p.id = j.edit_plan_id",
        ` WHERE j.id IN (${placeholders})`,
      ].join("\n"),
    )
    .all(...ids) as unknown as Array<{ job_id: string; plan_version: number | null; is_head: number | null }>;

  const progressById = new Map(progressRows.map((row) => [row.delivery_job_id, row]));
  const terminalById = new Map(terminalRows.map((row) => [row.delivery_job_id, row]));
  const planById = new Map(planRows.map((row) => [row.job_id, row]));

  for (const id of ids) {
    const progressRow = progressById.get(id);
    let progress: DeliveryJobView["progress"] = null;
    if (progressRow) {
      const payload = parseJsonSafe<{ stage?: string; percent?: number }>(progressRow.payload_json, {});
      progress = {
        stage: payload.stage ?? "running",
        percent: typeof payload.percent === "number" && Number.isFinite(payload.percent) ? payload.percent : null,
        at: progressRow.created_at,
      };
    }

    const payload = parseJsonSafe<{ timings?: { portMs?: number; qaMs?: number } }>(
      terminalById.get(id)?.payload_json ?? null,
      {},
    );
    const timings =
      payload.timings && typeof payload.timings.portMs === "number" && typeof payload.timings.qaMs === "number"
        ? { portMs: payload.timings.portMs, qaMs: payload.timings.qaMs }
        : null;

    const planRow = planById.get(id);
    const planVersion = planRow?.plan_version ?? null;
    const isHead = planRow?.is_head === null || planRow?.is_head === undefined ? null : planRow.is_head === 1;

    result.set(id, { progress, timings, planVersion, planIsHead: isHead });
  }

  return result;
}

/** 将数据库任务行转为渲染/IPC 视图对象。 */
export function toDeliveryJobView(row: DeliveryJobRow, extras?: DeliveryJobExtras): DeliveryJobView {
  if (!DELIVERY_STATUSES.has(row.status as DeliveryStatus)) {
    throw new DeliveryError("internal_error", `delivery_jobs.status 非法：${row.status}`, { id: row.id });
  }
  const payload = parseJsonSafe<{ checks?: DeliveryCheck[]; facts?: Record<string, unknown> }>(row.checks_json, {});
  return {
    id: row.id,
    projectId: row.project_id,
    editPlanId: row.edit_plan_id,
    target: row.target,
    status: row.status as DeliveryStatus,
    mode: row.mode === "recreate" ? "recreate" : "ensure",
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    deliveryKey: row.delivery_key,
    specSha256: row.spec_sha256,
    profileVersion: row.profile_version,
    renderJobId: row.render_job_id,
    draftExportId: row.draft_export_id,
    checks: payload.checks ?? [],
    facts: payload.facts ?? null,
    error: row.error_code
      ? { code: row.error_code, message: row.error_message ?? "", retryable: isRetryableCode(row.error_code as DeliveryErrorCode) }
      : null,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    progress: extras ? extras.progress : readProgress(row.id),
    timings: extras ? extras.timings : readTimings(row.id),
    heartbeatAt: row.heartbeat_at,
    planVersion: extras ? extras.planVersion : readPlanVersion(row.id),
    planIsHead: extras ? extras.planIsHead : readPlanIsHead(row.id),
  };
}

/** 聚合 MP4 与剪映双目标状态（纯函数，9 种组合）。 */
export function aggregateDeliveryStatus(
  mp4: DeliveryStatus | null,
  jianying: DeliveryStatus | null,
): DeliveryAggregate {
  const statuses = [mp4, jianying].filter((item): item is DeliveryStatus => item !== null);
  if (statuses.length === 0) return "not_started";
  if (statuses.some((item) => item === "running" || item === "verifying")) return "running";
  if (statuses.some((item) => item === "queued")) return "queued";
  const succeeded = statuses.filter((item) => item === "succeeded").length;
  if (succeeded === statuses.length) return "succeeded";
  const failed = statuses.filter((item) => item === "failed").length;
  const cancelled = statuses.filter((item) => item === "cancelled").length;
  if (succeeded > 0 && (failed > 0 || cancelled > 0)) return "partial";
  if (failed > 0) return "failed";
  return "cancelled";
}
