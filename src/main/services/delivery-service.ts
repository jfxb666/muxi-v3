import { randomUUID } from "node:crypto";
import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";
import { deliveryKeyOf, profileDigestOf, resolveDraftNameTemplate } from "../edit-plan/canonical";
import { DeliveryError, isRetryableCode, toDeliveryError, type DeliveryErrorCode } from "../edit-plan/errors";
import type { DeliveryTarget } from "../edit-plan/schemas";
import type { RationalFps } from "../edit-plan/time";
import { getEditPlan, type EditPlanView } from "./edit-plan-service";
import {
  buildJianyingChecks,
  buildMp4Checks,
  buildParityChecks,
  overallCheckStatus,
  type DeliveryCheck,
  type DeliveryCheckStatus,
} from "./delivery-qa";

/**
 * SPEC-10 §10–§12：双交付任务。
 *
 * 不新增 workflow stage：delivery 是 CEP 的两条"执行投影"，各自有独立任务行、
 * 独立重试与独立终态；聚合状态永远派生，绝不落库。
 */

export type DeliveryStatus = "queued" | "running" | "verifying" | "succeeded" | "failed" | "cancelled";
export type DeliveryMode = "ensure" | "recreate";
export type DeliveryAggregate = "not_started" | "queued" | "running" | "succeeded" | "partial" | "failed" | "cancelled";

export const RETRY_BACKOFF_MS = [5_000, 30_000] as const;

export interface DeliveryJobRow {
  id: string;
  project_id: string;
  edit_plan_id: string;
  target: DeliveryTarget;
  delivery_key: string;
  spec_sha256: string;
  profile_version: number;
  status: string;
  mode: string;
  attempt: number;
  max_attempts: number;
  render_job_id: string | null;
  draft_export_id: string | null;
  checks_json: string | null;
  error_code: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeliveryJobView {
  id: string;
  projectId: string;
  editPlanId: string;
  target: DeliveryTarget;
  status: DeliveryStatus;
  mode: DeliveryMode;
  attempt: number;
  maxAttempts: number;
  deliveryKey: string;
  specSha256: string;
  profileVersion: number;
  renderJobId: string | null;
  draftExportId: string | null;
  checks: DeliveryCheck[];
  facts: Record<string, unknown> | null;
  error: { code: string; message: string; retryable: boolean } | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const DELIVERY_STATUSES = new Set<DeliveryStatus>(["queued", "running", "verifying", "succeeded", "failed", "cancelled"]);

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toView(row: DeliveryJobRow): DeliveryJobView {
  if (!DELIVERY_STATUSES.has(row.status as DeliveryStatus)) {
    throw new DeliveryError("internal_error", `delivery_jobs.status 非法：${row.status}`, { id: row.id });
  }
  const payload = parseJson<{ checks?: DeliveryCheck[]; facts?: Record<string, unknown> }>(row.checks_json, {});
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
  };
}

function getRow(id: string): DeliveryJobRow | undefined {
  return getDatabase().prepare("SELECT * FROM delivery_jobs WHERE id = ?").get(id) as DeliveryJobRow | undefined;
}

export function getDeliveryJob(id: string): DeliveryJobView {
  const row = getRow(id);
  if (!row) throw new DeliveryError("delivery_not_found", `交付任务不存在：${id}`);
  return toView(row);
}

export function listDeliveryJobs(input: { projectId: string; editPlanId?: string; limit?: number }): DeliveryJobView[] {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const rows = input.editPlanId
    ? (getDatabase()
        .prepare("SELECT * FROM delivery_jobs WHERE edit_plan_id = ? ORDER BY created_at DESC LIMIT ?")
        .all(input.editPlanId, limit) as unknown as DeliveryJobRow[])
    : (getDatabase()
        .prepare("SELECT * FROM delivery_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?")
        .all(input.projectId, limit) as unknown as DeliveryJobRow[]);
  return rows.map(toView);
}

function recordEvent(
  job: Pick<DeliveryJobRow, "id" | "project_id">,
  kind: string,
  payload?: Record<string, unknown>,
  now = new Date().toISOString()
): void {
  getDatabase()
    .prepare(
      `INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, schema_version, payload_json, created_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`
    )
    .run(randomUUID(), job.project_id, job.id, kind, payload ? JSON.stringify(payload) : null, now);
}

export interface StartDeliveryInput {
  editPlanId: string;
  targets?: DeliveryTarget[];
  mode?: DeliveryMode;
  now?: string;
}

export interface StartDeliveryResult {
  plan: EditPlanView;
  jobs: DeliveryJobView[];
}

/**
 * 幂等起点：同一 (specSha256, target, profileDigest) 永远算出同一个 deliveryKey，
 * 因此重复点击只会命中已有任务行，不会产生第二条渲染。
 */
export function startDelivery(input: StartDeliveryInput): StartDeliveryResult {
  const plan = getEditPlan(input.editPlanId);
  if (plan.status !== "validated" && plan.status !== "locked") {
    throw new DeliveryError("invalid_state", `CEP 状态 ${plan.status} 不允许交付（需 validated 或 locked）`, {
      planId: plan.id,
      status: plan.status,
    });
  }
  const targets = input.targets && input.targets.length > 0 ? Array.from(new Set(input.targets)) : (["mp4", "jianying"] as DeliveryTarget[]);
  const mode: DeliveryMode = input.mode === "recreate" ? "recreate" : "ensure";
  const now = input.now ?? new Date().toISOString();

  return inImmediateTransaction(getDatabase(), () => {
    const jobs: DeliveryJobView[] = [];
    for (const target of targets) {
      const profileDigest = profileDigestOf(plan.spec, target);
      const key = deliveryKeyOf(plan.specSha256, target, profileDigest);
      const existing = getDatabase().prepare("SELECT * FROM delivery_jobs WHERE delivery_key = ?").get(key) as
        | DeliveryJobRow
        | undefined;

      if (existing) {
        if (mode === "recreate" && ["succeeded", "failed", "cancelled"].includes(existing.status)) {
          getDatabase()
            .prepare(
              `UPDATE delivery_jobs
                  SET status = 'queued', mode = 'recreate', attempt = 0,
                      checks_json = NULL, error_code = NULL, error_message = NULL,
                      started_at = NULL, finished_at = NULL, heartbeat_at = NULL, updated_at = ?
                WHERE id = ?`
            )
            .run(now, existing.id);
          recordEvent(existing, "recreate_requested", { target }, now);
          jobs.push(toView(getRow(existing.id)!));
        } else {
          jobs.push(toView(existing));
        }
        continue;
      }

      const id = randomUUID();
      getDatabase()
        .prepare(
          `INSERT INTO delivery_jobs (
             id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version,
             status, mode, attempt, max_attempts, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, 0, 3, ?, ?)`
        )
        .run(id, plan.projectId, plan.id, target, key, plan.specSha256, plan.spec.delivery.profileVersion, mode, now, now);
      recordEvent({ id, project_id: plan.projectId }, "created", { target, mode }, now);
      jobs.push(toView(getRow(id)!));
    }
    return { plan, jobs };
  });
}

/**
 * 认领：attempt 只在这里 +1。
 * 条件 UPDATE 保证两个 worker 抢同一行时只有一个 changes=1，另一个拿到空。
 */
export function claimNextDeliveryJob(now = new Date().toISOString()): DeliveryJobView | null {
  return inImmediateTransaction(getDatabase(), () => {
    const candidate = getDatabase()
      .prepare("SELECT id FROM delivery_jobs WHERE status = 'queued' ORDER BY created_at ASC, rowid ASC LIMIT 1")
      .get() as { id: string } | undefined;
    if (!candidate) return null;
    const result = getDatabase()
      .prepare(
        `UPDATE delivery_jobs
            SET status = 'running', attempt = attempt + 1, started_at = ?, heartbeat_at = ?, updated_at = ?
          WHERE id = ? AND status = 'queued' AND attempt < max_attempts`
      )
      .run(now, now, now, candidate.id);
    if (Number(result.changes) !== 1) {
      // attempt 已耗尽：把它收敛为终态，避免永远占着队首。
      const row = getRow(candidate.id);
      if (row && row.status === "queued" && row.attempt >= row.max_attempts) {
        getDatabase()
          .prepare(
            `UPDATE delivery_jobs
                SET status = 'failed', error_code = 'attempts_exhausted',
                    error_message = '重试次数已用尽', finished_at = ?, updated_at = ?
              WHERE id = ? AND status = 'queued'`
          )
          .run(now, now, candidate.id);
        recordEvent(row, "failed", { code: "attempts_exhausted" }, now);
      }
      return null;
    }
    const row = getRow(candidate.id)!;
    recordEvent(row, "claimed", { attempt: row.attempt }, now);
    return toView(row);
  });
}

export interface Mp4PortResult {
  renderJobId: string | null;
  outputPath: string;
  sizeBytes: number;
  durationMs: number | null;
  sequence: string[];
}

export interface JianyingPortResult {
  draftName: string;
  draftPath: string;
  draftPathExists: boolean;
  sidecarPresent: boolean;
  sidecarStatus: string | null;
  sidecarSha256: string | null;
  mainTimelineId: string;
  timelineCount: number;
  sumDurationUs: number | null;
  capcutCliVersion: string;
  lintExitCode: number | null;
  jianyingSupport: string | null;
  sequence: string[];
}

export interface DeliveryPortContext {
  job: DeliveryJobView;
  plan: EditPlanView;
  mode: DeliveryMode;
  signal?: AbortSignal;
  onProgress: (progress: { stage: string; percent?: number }) => void;
}

export interface DeliveryPorts {
  mp4(context: DeliveryPortContext): Promise<Mp4PortResult>;
  jianying(context: DeliveryPortContext): Promise<JianyingPortResult>;
}

function rateOf(plan: EditPlanView): RationalFps {
  return { fpsNum: plan.spec.style.canvas.fpsNum, fpsDen: plan.spec.style.canvas.fpsDen };
}

/** 草稿路径已属于另一个 plan 时，把新目录改名隔离，而不是覆盖别人的草稿。 */
function quarantineDraftPath(draftPath: string, now: string): string {
  const suffix = `.muxi-dup-${now.replace(/[:.]/g, "-")}`;
  const quarantine = `${draftPath}${suffix}`;
  try {
    // 延迟 require，避免把 fs 依赖带进纯逻辑测试。
    const fs = require("node:fs") as typeof import("node:fs");
    if (fs.existsSync(draftPath)) fs.renameSync(draftPath, quarantine);
  } catch {
    // 改名失败也不阻断：仍记录 quarantined_path，交由人工清理。
  }
  return quarantine;
}

export interface ExecuteDeliveryInput {
  jobId: string;
  ports: DeliveryPorts;
  now?: string;
}

export async function executeDeliveryJob(input: ExecuteDeliveryInput): Promise<DeliveryJobView> {
  const row = getRow(input.jobId);
  if (!row) throw new DeliveryError("delivery_not_found", `交付任务不存在：${input.jobId}`);
  if (row.status !== "running") {
    throw new DeliveryError("invalid_state", `交付任务状态 ${row.status} 不可执行（需 running）`, { jobId: row.id });
  }
  const plan = getEditPlan(row.edit_plan_id);
  const job = toView(row);
  const now = () => input.now ?? new Date().toISOString();
  const context: DeliveryPortContext = {
    job,
    plan,
    mode: job.mode,
    onProgress: (progress) => {
      getDatabase()
        .prepare("UPDATE delivery_jobs SET heartbeat_at = ?, updated_at = ? WHERE id = ? AND status = 'running'")
        .run(now(), now(), job.id);
      recordEvent(row, "progress", { ...progress }, now());
    },
  };

  try {
    if (row.target === "mp4") {
      return finishMp4(row, plan, await input.ports.mp4(context), now());
    }
    return finishJianying(row, plan, await input.ports.jianying(context), now());
  } catch (error) {
    return failJob(row, error, now());
  }
}

function finishMp4(row: DeliveryJobRow, plan: EditPlanView, result: Mp4PortResult, now: string): DeliveryJobView {
  const checks = buildMp4Checks({
    exists: result.sizeBytes > 0,
    sizeBytes: result.sizeBytes,
    expectedDurationMs: plan.expectedDurationMs,
    actualDurationMs: result.durationMs,
    rate: rateOf(plan),
    expectedSequence: plan.spec.segments.map((segment) => segment.assetId),
    actualSequence: result.sequence,
  });
  return settle(row, checks, { durationMs: result.durationMs, sequence: result.sequence }, now, () => {
    getDatabase()
      .prepare("UPDATE delivery_jobs SET render_job_id = ? WHERE id = ?")
      .run(result.renderJobId, row.id);
  });
}

function finishJianying(row: DeliveryJobRow, plan: EditPlanView, result: JianyingPortResult, now: string): DeliveryJobView {
  let quarantinedPath: string | null = null;
  const existingPath = getDatabase().prepare("SELECT id FROM draft_exports WHERE draft_path = ?").get(result.draftPath) as
    | { id: string }
    | undefined;
  let draftPath = result.draftPath;
  if (existingPath) {
    quarantinedPath = quarantineDraftPath(result.draftPath, now);
    draftPath = quarantinedPath;
  }
  const draftExportId = randomUUID();
  getDatabase()
    .prepare(
      `INSERT INTO draft_exports (
         id, project_id, edit_plan_id, draft_name, draft_path, main_timeline_id, timeline_count,
         sidecar_sha256, capcut_cli_version, jianying_support, lint_exit_code, checks_json, quarantined_path, generated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    )
    .run(
      draftExportId,
      row.project_id,
      row.edit_plan_id,
      result.draftName,
      draftPath,
      result.mainTimelineId,
      result.timelineCount,
      result.sidecarSha256,
      result.capcutCliVersion,
      result.jianyingSupport,
      result.lintExitCode,
      quarantinedPath,
      now
    );

  const checks = buildJianyingChecks({
    draftPathExists: result.draftPathExists,
    sidecarPresent: result.sidecarPresent,
    sidecarStatus: result.sidecarStatus,
    expectedTimelineCount: 1,
    actualTimelineCount: result.timelineCount,
    expectedDurationMs: plan.expectedDurationMs,
    actualDurationUs: result.sumDurationUs,
    lintExitCode: result.lintExitCode,
    capcutCliVersion: result.capcutCliVersion,
    draftName: result.draftName,
    expectedDraftName: resolveDraftNameTemplate(plan.spec.delivery.jianying.draftNameTemplate, {
      variantId: plan.variantId,
      planVersion: plan.planVersion,
    }),
  });
  const facts = { durationMs: result.sumDurationUs === null ? null : Math.round(result.sumDurationUs / 1000), sequence: result.sequence };
  return settle(row, checks, facts, now, () => {
    getDatabase().prepare("UPDATE delivery_jobs SET draft_export_id = ? WHERE id = ?").run(draftExportId, row.id);
    if (quarantinedPath) recordEvent(row, "quarantined_draft", { quarantinedPath }, now);
  });
}

function settle(
  row: DeliveryJobRow,
  checks: DeliveryCheck[],
  facts: Record<string, unknown>,
  now: string,
  beforeSettle: () => void
): DeliveryJobView {
  return inImmediateTransaction(getDatabase(), () => {
    // 先 update 到 verifying，只有在 running/verifying 时才允许继续 —— 这挡住 cancel 之后的写入。
    const verified = getDatabase()
      .prepare("UPDATE delivery_jobs SET status = 'verifying', heartbeat_at = ?, updated_at = ? WHERE id = ? AND status IN ('running','verifying')")
      .run(now, now, row.id);
    if (Number(verified.changes) !== 1) {
      return toView(getRow(row.id)!);
    }
    recordEvent(row, "verifying", undefined, now);
    beforeSettle();

    const overall = overallCheckStatus(checks);
    const payload = JSON.stringify({ checks, facts });
    if (overall === "fail") {
      getDatabase()
        .prepare(
          `UPDATE delivery_jobs
              SET status = 'failed', checks_json = ?, error_code = 'qa_failed',
                  error_message = '一致性检查未通过', finished_at = ?, updated_at = ?
            WHERE id = ? AND status = 'verifying'`
        )
        .run(payload, now, now, row.id);
      recordEvent(row, "failed", { code: "qa_failed", checks: checks.filter((item) => item.status === "fail") }, now);
    } else {
      getDatabase()
        .prepare(
          `UPDATE delivery_jobs
              SET status = 'succeeded', checks_json = NULL, error_code = NULL, error_message = NULL,
                  finished_at = ?, updated_at = ?
            WHERE id = ? AND status = 'verifying'`
        )
        .run(now, now, row.id);
      // succeeded 行也要保留证据（QA 结论必须可回看）。
      getDatabase().prepare("UPDATE delivery_jobs SET checks_json = ? WHERE id = ?").run(payload, row.id);
      recordEvent(row, "succeeded", { overall }, now);
    }
    return toView(getRow(row.id)!);
  });
}

function failJob(row: DeliveryJobRow, error: unknown, now: string): DeliveryJobView {
  const normalized = toDeliveryError(error);
  const retryable = normalized.retryable && row.attempt < row.max_attempts;
  const finalCode = normalized.code;
  getDatabase()
    .prepare(
      `UPDATE delivery_jobs
          SET status = 'failed', error_code = ?, error_message = ?, finished_at = ?, updated_at = ?
        WHERE id = ? AND status IN ('running','verifying')`
    )
    .run(finalCode, normalized.message, now, now, row.id);
  recordEvent(row, "failed", { code: finalCode, retryable }, now);
  if (!retryable && normalized.retryable) {
    recordEvent(row, "failed", { code: "attempts_exhausted" }, now);
  }
  return toView(getRow(row.id)!);
}

export function cancelDelivery(input: { jobId: string; now?: string }): DeliveryJobView {
  const row = getRow(input.jobId);
  if (!row) throw new DeliveryError("delivery_not_found", `交付任务不存在：${input.jobId}`);
  if (!["queued", "running", "verifying"].includes(row.status)) {
    return toView(row);
  }
  const now = input.now ?? new Date().toISOString();
  getDatabase()
    .prepare(
      `UPDATE delivery_jobs SET status = 'cancelled', finished_at = ?, updated_at = ?
        WHERE id = ? AND status IN ('queued','running','verifying')`
    )
    .run(now, now, row.id);
  recordEvent(row, "cancelled", undefined, now);
  return toView(getRow(row.id)!);
}

/** 退避：第 1 次失败等 5s，第 2 次等 30s；第 3 次（attempt=max）不再自动重排。 */
export function retryBackoffMs(attempt: number): number {
  const index = Math.min(Math.max(attempt - 1, 0), RETRY_BACKOFF_MS.length - 1);
  return RETRY_BACKOFF_MS[index]!;
}

export function retryDelivery(input: { jobId: string; now?: string }): DeliveryJobView {
  const row = getRow(input.jobId);
  if (!row) throw new DeliveryError("delivery_not_found", `交付任务不存在：${input.jobId}`);
  if (row.status !== "failed") {
    throw new DeliveryError("invalid_state", `只有 failed 任务可重试，当前 ${row.status}`, { jobId: row.id });
  }
  if (row.attempt >= row.max_attempts) {
    throw new DeliveryError("attempts_exhausted", "重试次数已用尽", { attempt: row.attempt, maxAttempts: row.max_attempts });
  }
  if (!isRetryableCode(row.error_code as DeliveryErrorCode)) {
    throw new DeliveryError("not_retryable", `错误 ${String(row.error_code)} 重跑不会改变结果`);
  }
  const now = input.now ?? new Date().toISOString();
  getDatabase()
    .prepare(
      `UPDATE delivery_jobs
          SET status = 'queued', error_code = NULL, error_message = NULL, finished_at = NULL, updated_at = ?
        WHERE id = ? AND status = 'failed'`
    )
    .run(now, row.id);
  recordEvent(row, "retry_scheduled", { attempt: row.attempt }, now);
  return toView(getRow(row.id)!);
}

export interface RecoveryResult {
  requeued: string[];
  exhausted: string[];
}

/** 崩溃恢复：running/verifying 一律回 queued（attempt 不回退，且不会重复计一次）。 */
export function recoverInterruptedDeliveries(now = new Date().toISOString()): RecoveryResult {
  return inImmediateTransaction(getDatabase(), () => {
    const interrupted = getDatabase()
      .prepare("SELECT * FROM delivery_jobs WHERE status IN ('running','verifying')")
      .all() as unknown as DeliveryJobRow[];
    const requeued: string[] = [];
    for (const row of interrupted) {
      if (row.attempt >= row.max_attempts) {
        getDatabase()
          .prepare(
            `UPDATE delivery_jobs
                SET status = 'failed', error_code = 'attempts_exhausted',
                    error_message = '崩溃恢复时重试次数已用尽', finished_at = ?, updated_at = ?
              WHERE id = ? AND status IN ('running','verifying')`
          )
          .run(now, now, row.id);
        recordEvent(row, "failed", { code: "attempts_exhausted", during: "recovery" }, now);
        continue;
      }
      getDatabase()
        .prepare(
          `UPDATE delivery_jobs
              SET status = 'queued', started_at = NULL, heartbeat_at = NULL, updated_at = ?
            WHERE id = ? AND status IN ('running','verifying')`
        )
        .run(now, row.id);
      recordEvent(row, "recovered_interrupted", { from: row.status }, now);
      requeued.push(row.id);
    }
    return { requeued, exhausted: interrupted.filter((row) => row.attempt >= row.max_attempts).map((row) => row.id) };
  });
}

/** 把到期的可重试失败重新排进队列（由宿主定时器调用，例如 5s 一次）。 */
export function retryDueDeliveries(now = new Date().toISOString()): string[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM delivery_jobs WHERE status = 'failed' AND attempt < max_attempts")
    .all() as unknown as DeliveryJobRow[];
  const due: string[] = [];
  for (const row of rows) {
    if (!isRetryableCode(row.error_code as DeliveryErrorCode)) continue;
    const backoff = retryBackoffMs(row.attempt);
    const updatedAt = Date.parse(row.updated_at);
    if (Number.isNaN(updatedAt)) continue;
    if (Date.parse(now) - updatedAt < backoff) continue;
    getDatabase()
      .prepare(
        `UPDATE delivery_jobs
            SET status = 'queued', error_code = NULL, error_message = NULL, finished_at = NULL, updated_at = ?
          WHERE id = ? AND status = 'failed'`
      )
      .run(now, row.id);
    recordEvent(row, "retry_scheduled", { attempt: row.attempt, backoffMs: backoff }, now);
    due.push(row.id);
  }
  return due;
}

/**
 * 聚合：纯函数，9 种组合。
 * partial 只在"一成一败"时出现；任何 running 都压过 queued 的展示优先级。
 */
export function aggregateDeliveryStatus(
  mp4: DeliveryStatus | null,
  jianying: DeliveryStatus | null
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

export interface DeliveryAggregateView {
  editPlanId: string;
  mp4: DeliveryStatus | null;
  jianying: DeliveryStatus | null;
  overall: DeliveryAggregate;
  jobs: DeliveryJobView[];
}

export function aggregateDelivery(editPlanId: string): DeliveryAggregateView {
  const plan = getEditPlan(editPlanId);
  const rows = getDatabase()
    .prepare("SELECT * FROM delivery_jobs WHERE edit_plan_id = ? ORDER BY created_at DESC")
    .all(plan.id) as unknown as DeliveryJobRow[];
  const jobs = rows.map(toView);
  const latest = (target: DeliveryTarget): DeliveryStatus | null => jobs.find((job) => job.target === target)?.status ?? null;
  const mp4 = latest("mp4");
  const jianying = latest("jianying");
  return { editPlanId: plan.id, mp4, jianying, overall: aggregateDeliveryStatus(mp4, jianying), jobs };
}

export type { DeliveryCheckStatus };
