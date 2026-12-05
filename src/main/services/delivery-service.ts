import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";
import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";
import { deliveryKeyOf, profileDigestOf, resolveDraftNameTemplate, sha256Hex } from "../edit-plan/canonical";
import { draftTracks, type DraftManifest } from "../edit-plan/draft-manifest";
import {
  DeliveryError,
  isRetryableCode,
  normalizePathForCompare,
  toDeliveryError,
  type DeliveryErrorCode,
} from "../edit-plan/errors";
import type { DeliveryTarget } from "../edit-plan/schemas";
import type { DeliveryRetryFailedResultDto } from "../../shared/schemas/delivery-ipc";
import { deriveExpectedDurationMs, deriveTimeline, type RationalFps } from "../edit-plan/time";
import { CAPCUT_CLI_VERSION, resolveJianyingDraftsDir } from "../workflows/short-drama-batch/jianying-adapter";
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
  /** 最近一次进度事件（来自 delivery_events），UI 用它画进度条而不是猜。 */
  progress: { stage: string; percent: number | null; at: string } | null;
  /**
   * 端口耗时与一致性检查耗时（来自终态事件）。
   *
   * 只记两个数就够解释"这次为什么慢"：慢在渲染/写草稿，还是慢在 QA 上。
   * 拆得更细没有意义——用户能采取的动作只有"等"和"看看是不是素材太大"。
   */
  timings: { portMs: number; qaMs: number } | null;
  /**
   * 最近一次心跳（认领 / progress / settle 三处写）。
   *
   * 只对 running/verifying 有意义：它像心电图，说明"执行者还活着"。
   * 心跳停在 15 分钟前，requeueStaleDeliveries 就会把任务退回队列（§25.104），
   * 所以界面要能在被退回之前就告诉用户"这条已经 N 分钟没动静了"。
   */
  heartbeatAt: string | null;
  /**
   * 这条任务属于计划的哪一版、那一版现在还是不是链头。
   *
   * 交付是按版本做的，可队列是平铺的：不标版本，用户看到「v1 失败」和「v3 成功」
   * 摆在一起，会以为同一条计划时好时坏。`null` 表示计划行已经不在（外键 SET NULL 之外的情形）。
   */
  planVersion: number | null;
  planIsHead: boolean | null;
}

const DELIVERY_STATUSES = new Set<DeliveryStatus>(["queued", "running", "verifying", "succeeded", "failed", "cancelled"]);

/**
 * 正在执行的交付（jobId → AbortController）。
 * 取消不是"改个状态就完事"：必须真的把 ffmpeg / capcut-cli 子进程掐掉，
 * 否则用户点了取消，CPU 还在烧，产物还会在取消之后落盘。
 */
const runningControllers = new Map<string, AbortController>();

function abortControllerFor(jobId: string): AbortController | undefined {
  return runningControllers.get(jobId);
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 列表路径的批量回查结果。
 *
 * 为什么要这个：面板每 3 秒轮询一次，40 行 × 4 次回查就是 160 次 prepare。
 * 回查本身不慢，慢的是「每行都问一遍」这件事——数据没变，问的次数不该随行数增长。
 */
interface JobExtras {
  progress: DeliveryJobView["progress"];
  timings: DeliveryJobView["timings"];
  planVersion: number | null;
  planIsHead: boolean | null;
}

function toView(row: DeliveryJobRow, extras?: JobExtras): DeliveryJobView {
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
    progress: extras ? extras.progress : readProgress(row.id),
    timings: extras ? extras.timings : readTimings(row.id),
    heartbeatAt: row.heartbeat_at,
    planVersion: extras ? extras.planVersion : readPlanVersion(row.id),
    planIsHead: extras ? extras.planIsHead : readPlanIsHead(row.id),
  };
}

/**
 * 写进度：percent 只增不减。
 *
 * ffmpeg 按段渲染，段与段之间的回调会把 percent 从高往低报一次（第 2 段开始时又回到 33%）。
 * 原样记下来的后果不是「数字难看」，而是 ETA 会把「还剩 3 分钟」突然改成「还剩 18 分钟」——
 * 进度条往前走、剩余时间往后跳，用户只能认为它坏了。回退值一律夹到已记录的最大值。
 */
function recordProgress(
  row: DeliveryJobRow,
  progress: { stage: string; percent?: number },
  now: string,
): void {
  const previous = readProgress(row.id);
  const incoming = typeof progress.percent === "number" && Number.isFinite(progress.percent) ? progress.percent : null;
  const percent =
    incoming === null
      ? (previous?.percent ?? null)
      : previous?.percent != null && incoming < previous.percent
        ? previous.percent
        : incoming;
  recordEvent(row, "progress", { stage: progress.stage, percent }, now);
}

/**
 * 进度只留最近一条事件：任务表不新增列，也不需要 migration。
 *
 * 排序用 rowid 而不是 created_at：事件是只追加的，rowid 就是写入顺序；
 * 而 created_at 来自注入的 `now`，同一毫秒内多条、或调用方把时钟往回拨，
 * 按时间倒序会取到更早写入的那条——进度看起来「退回去了」。
 */
function readProgress(jobId: string): DeliveryJobView["progress"] {
  const row = getDatabase()
    .prepare(
      `SELECT payload_json, created_at FROM delivery_events
        WHERE delivery_job_id = ? AND kind = 'progress'
        ORDER BY rowid DESC LIMIT 1`
    )
    .get(jobId) as { payload_json: string | null; created_at: string } | undefined;
  if (!row) return null;
  const payload = parseJson<{ stage?: string; percent?: number }>(row.payload_json, {});
  const percent = typeof payload.percent === "number" && Number.isFinite(payload.percent) ? payload.percent : null;
  return { stage: payload.stage ?? "running", percent, at: row.created_at };
}

function getRow(id: string): DeliveryJobRow | undefined {
  return getDatabase().prepare("SELECT * FROM delivery_jobs WHERE id = ?").get(id) as DeliveryJobRow | undefined;
}

export function getDeliveryJob(id: string): DeliveryJobView {
  const row = getRow(id);
  if (!row) throw new DeliveryError("delivery_not_found", `交付任务不存在：${id}`);
  return toView(row);
}

/**
 * 交付队列查询（SPEC §15.1 `muxi:delivery:list`）。
 *
 * 过滤放在 SQL 里而不是界面里：队列是全项目的，失败的旧任务会一直堆在
 * 前面，只取 50 条再让界面筛，会把用户真正关心的「还在跑的那两个」挤掉。
 */
export interface ListDeliveryJobsInput {
  projectId: string;
  editPlanId?: string;
  statuses?: DeliveryStatus[];
  targets?: DeliveryTarget[];
  limit?: number;
}

/**
 * 计划版本号。用一次 LEFT JOIN 取，避免逐行子查询；计划被删时外键已置空，
 * 这里仍返回 `null` 而不是猜一个版本。
 */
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

/** 计划是否仍是链头（没有后继取代它）。没有计划行时返回 `null`：未知不等于「不是」。 */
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

export function listDeliveryJobs(input: ListDeliveryJobsInput): DeliveryJobView[] {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (input.editPlanId) {
    where.push("edit_plan_id = ?");
    params.push(input.editPlanId);
  } else {
    where.push("project_id = ?");
    params.push(input.projectId);
  }
  if (input.statuses && input.statuses.length > 0) {
    where.push(`status IN (${input.statuses.map(() => "?").join(", ")})`);
    params.push(...input.statuses);
  }
  if (input.targets && input.targets.length > 0) {
    where.push(`target IN (${input.targets.map(() => "?").join(", ")})`);
    params.push(...input.targets);
  }

  params.push(limit);
  const rows = getDatabase()
    .prepare(`SELECT * FROM delivery_jobs WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`)
    .all(...params) as unknown as DeliveryJobRow[];
  // 一次查完这批任务的进展/耗时/版本，而不是逐行回查（面板每 3 秒轮询一次）。
  const extras = readExtras(rows.map((row) => row.id));
  return rows.map((row) => toView(row, extras.get(row.id)));
}

/**
 * 事件载荷上限（SPEC §17.2）：交付事件是审计线索，不是数据仓库。
 * 超限的载荷会被截断成 {truncated:true, bytes, preview}，而不是把 8MB 的 checks
 * 写进 delivery_events 让列表接口拖死。
 */
const MAX_EVENT_PAYLOAD_BYTES = 4096;

function serializeEventPayload(payload: Record<string, unknown>): string {
  const encoded = JSON.stringify(payload);
  if (Buffer.byteLength(encoded, "utf8") <= MAX_EVENT_PAYLOAD_BYTES) return encoded;
  return JSON.stringify({
    truncated: true,
    bytes: Buffer.byteLength(encoded, "utf8"),
    preview: encoded.slice(0, 512),
  });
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
    .run(randomUUID(), job.project_id, job.id, kind, payload ? serializeEventPayload(payload) : null, now);
}

export interface StartDeliveryInput {
  editPlanId: string;
  targets?: DeliveryTarget[];
  mode?: DeliveryMode;
  /**
   * 预检快照（SPEC-10 §25.17）。由 IPC 层算好传进来：服务不该碰文件系统与剪映草稿库，
   * 测试也就不必为了避开真实草稿库而绕路。
   */
  preflight?:
    | {
        ready: boolean;
        /** 这份快照覆盖了哪些目标：只查过 MP4 的快照不能放行剪映。 */
        targets?: string[];
        /** 快照对应的 spec 指纹：与当前计划不一致就是过期结论。 */
        specSha256?: string;
        checks: Array<{ id: string; status: string; message: string }>;
      }
    | null;
  /** 用户看到提醒后仍要开始；不传则遇到 warn 直接拒绝。 */
  acknowledgeWarnings?: boolean;
  now?: string;
}

export interface StartDeliveryResult {
  plan: EditPlanView;
  jobs: DeliveryJobView[];
  /** 直接复用的成功任务 id：产物还在磁盘上，不必再跑一遍。 */
  reused: string[];
  /** 产物已丢失、被重新排队的任务 id（复用不可信时宁可重做）。 */
  revived: string[];
}

/**
 * 幂等起点：同一 (specSha256, target, profileDigest) 永远算出同一个 deliveryKey，
 * 因此重复点击只会命中已有任务行，不会产生第二条渲染。
 */
/**
 * 预检闸门：fail 一律不放行；warn 需要用户显式确认。
 * 放在服务层而不是只放 UI——IPC 可被任何客户端直接调用，「只有按钮会拦」等于没拦。
 */
/**
 * 预检闸门。
 *
 * 两层：内容层（快照必须对应当前版本、且覆盖要交付的目标，否则 clone 一份旧
 * 结论就能绕过检查），以及结论层（fail 直接挡、warn 需要显式确认）。
 * 没有快照时放行：IPC 与测试都可以不传，前端负责先算。
 */
function assertPreflightGate(
  preflight:
    | {
        ready: boolean;
        targets?: string[];
        specSha256?: string;
        checks: Array<{ id: string; status: string; message: string }>;
      }
    | null
    | undefined,
  acknowledged: boolean | undefined,
  targets: DeliveryTarget[],
  plan: EditPlanView
): void {
  if (!preflight) return;
  if (preflight.specSha256 && preflight.specSha256 !== plan.specSha256) {
    throw new DeliveryError("preflight_stale", "预检结论对应的是另一个版本，请重跑预检", {
      snapshotSha: preflight.specSha256,
      currentSha: plan.specSha256,
    });
  }
  if (preflight.targets) {
    const missing = targets.filter((target) => !preflight.targets!.includes(target));
    if (missing.length > 0) {
      throw new DeliveryError("preflight_stale", `预检没有覆盖 ${missing.join(" / ")} 目标，请重跑预检`, {
        missing,
        covered: preflight.targets,
      });
    }
  }
  const failures = preflight.checks.filter((check) => check.status === "fail");
  if (failures.length > 0) {
    throw new DeliveryError("preflight_failed", "交付前预检未通过，先修掉上面的问题", { checks: failures });
  }
  const warnings = preflight.checks.filter((check) => check.status === "warn");
  if (warnings.length > 0 && acknowledged !== true) {
    throw new DeliveryError("preflight_needs_ack", "预检有 " + warnings.length + " 项提醒，需要确认后继续", { checks: warnings });
  }
}
/**
 * 一次启动多条计划的交付（§25.132）。
 *
 * 逐条走 `startDelivery`，**不做整体事务**：19 条能起、1 条被拒时保留 19 条的
 * 排队状态，把被拒的原因单独返回。批量操作里最容易犯的错就是「一条坏拖累全部」，
 * 而用户真正需要知道的是「哪几条没起来、为什么」。
 *
 * 每条计划带一个 `expectedSpecSha256`：这是前端展示该行时看到的版本指纹。
 * 它替代了单条交付里「预检快照 sha 必须等于计划 sha」的检查——批量场景下一个环境级
 * 预检不可能同时等于多条计划的指纹，但「我看到的是哪一版」这件事仍然必须对得上。
 */
export interface StartDeliveriesInput {
  editPlanIds: string[];
  /** 每条计划展示时的版本指纹；必填（§25.133）。 */
  expectedSpecSha256: Record<string, string | undefined>;
  targets?: DeliveryTarget[];
  mode?: DeliveryMode;
  preflight?: Parameters<typeof startDelivery>[0]["preflight"];
  acknowledgeWarnings?: boolean;
  now?: string;
}

export interface StartDeliveriesResult {
  started: Array<{ editPlanId: string; jobIds: string[] }>;
  failed: Array<{ editPlanId: string; code: string; message: string }>;
}

export function startDeliveries(input: StartDeliveriesInput): StartDeliveriesResult {
  const ids = Array.from(new Set(input.editPlanIds ?? []));
  if (ids.length === 0) {
    throw new DeliveryError("invalid_input", "没有选中任何计划");
  }
  // 版本核对在批量里是**必需**的：单条交付靠预检快照 sha 兜底，批量没有这个兜底
  // （一个环境级预检不可能等于多条计划的指纹）。缺一条指纹就整批拒绝，而不是
  // 悄悄降级成「无核对」——那正是上一轮留下的风险（§25.133）。
  const expectedMap = input.expectedSpecSha256 ?? {};
  const missing = ids.filter((id) => !expectedMap[id]);
  if (missing.length > 0) {
    throw new DeliveryError("invalid_input", "批量交付必须为每条计划带上版本指纹", {
      missingSpecSha256For: missing,
    });
  }
  const started: StartDeliveriesResult["started"] = [];
  const failed: StartDeliveriesResult["failed"] = [];
  for (const editPlanId of ids) {
    try {
      const expected = expectedMap[editPlanId]!;
      {
        const plan = getEditPlan(editPlanId);
        if (plan.specSha256 !== expected) {
          throw new DeliveryError("preflight_stale", "这条计划在你看到之后变过版本，请刷新后再交付", {
            editPlanId,
            expected,
            currentSha: plan.specSha256,
          });
        }
      }
      // 环境级预检只用于「目标覆盖 / 未通过 / 需确认」，指纹核对改由每条计划自己做。
      const preflight = input.preflight ? { ...input.preflight, specSha256: undefined } : undefined;
      const result = startDelivery({
        editPlanId,
        targets: input.targets,
        mode: input.mode,
        preflight,
        acknowledgeWarnings: input.acknowledgeWarnings,
        now: input.now,
      });
      started.push({ editPlanId, jobIds: result.jobs.map((job) => job.id) });
    } catch (err) {
      const error = toDeliveryError(err);
      failed.push({ editPlanId, code: error.code, message: error.message });
    }
  }
  return { started, failed };
}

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
  assertPreflightGate(input.preflight, input.acknowledgeWarnings, targets, plan);

  return inImmediateTransaction(getDatabase(), () => {
    const jobs: DeliveryJobView[] = [];
    const reused: string[] = [];
    const revived: string[] = [];
    for (const target of targets) {
      const profileDigest = profileDigestOf(plan.spec, target);
      const baseKey = deliveryKeyOf(plan.specSha256, target, profileDigest);
      // deliveryKey 不包含 planId：两个内容相同的计划会算出同一个 key。
      // 但任务行归属于各自的计划（list/aggregate 都按 edit_plan_id 过滤），
      // 所以命中别人的行时必须派生一个"按计划"的 key，否则会出现
      // “start 说已在跑、aggregate 说未开始、产物挂在别的计划下”。
      const shared = getDatabase().prepare("SELECT * FROM delivery_jobs WHERE delivery_key = ?").get(baseKey) as
        | DeliveryJobRow
        | undefined;
      const key = shared && shared.edit_plan_id !== plan.id ? sha256Hex(baseKey + "|" + plan.id) : baseKey;
      const existing = (
        shared && shared.edit_plan_id === plan.id
          ? shared
          : getDatabase().prepare("SELECT * FROM delivery_jobs WHERE delivery_key = ?").get(key)
      ) as DeliveryJobRow | undefined;

      if (existing) {
        if (mode === "recreate" && ["succeeded", "failed", "cancelled"].includes(existing.status)) {
          // 条件里再判一次终态：读与写之间任务可能刚被重试/恢复拉起，
          // 那时重置 attempt 会把它从 running 打回 queued，产生第二个并行执行者。
          const reset = getDatabase()
            .prepare(
              `UPDATE delivery_jobs
                  SET status = 'queued', mode = 'recreate', attempt = 0,
                      checks_json = NULL, error_code = NULL, error_message = NULL,
                      started_at = NULL, finished_at = NULL, heartbeat_at = NULL, updated_at = ?
                WHERE id = ? AND status IN ('succeeded','failed','cancelled')`
            )
            .run(now, existing.id);
          if (Number(reset.changes) !== 1) {
            // 没重置成功说明它已经不在终态：按现状返回，别谎报「已重新排队」。
            jobs.push(toView(getRow(existing.id)!));
            continue;
          }
          recordEvent(existing, "recreate_requested", { target }, now);
          jobs.push(toView(getRow(existing.id)!));
        } else if (existing.status === "succeeded" && !artifactStillThere(existing)) {
          // 产物没了：复用不可信。按 recreate 重新排队并说明原因（§25.120）。
          const reset = getDatabase()
            .prepare(
              `UPDATE delivery_jobs
                  SET status = 'queued', mode = 'recreate', attempt = 0,
                      checks_json = NULL, error_code = NULL, error_message = NULL,
                      started_at = NULL, finished_at = NULL, heartbeat_at = NULL, updated_at = ?
                WHERE id = ? AND status = 'succeeded'`
            )
            .run(now, existing.id);
          if (Number(reset.changes) === 1) {
            recordEvent(existing, "recreate_requested", { target, reason: "artifact_missing" }, now);
            revived.push(existing.id);
          }
          jobs.push(toView(getRow(existing.id)!));
        } else {
          if (existing.status === "succeeded") reused.push(existing.id);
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
      recordEvent(
        { id, project_id: plan.projectId },
        "created",
        {
          target,
          mode,
          acknowledgedWarnings: input.acknowledgeWarnings === true,
          // 预检快照只留摘要：事后要回答的是「当时环境过没过、有没有提醒」，
          // 而不是把整份 check 再存一遍（checks_json 在终态已经存了证据）。
          preflight: input.preflight
            ? {
                ready: input.preflight.ready,
                fails: input.preflight.checks.filter((check) => check.status === "fail").length,
                warns: input.preflight.checks.filter((check) => check.status === "warn").length,
              }
            : null,
        },
        now
      );
      jobs.push(toView(getRow(id)!));
    }
    return { plan, jobs, reused, revived };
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
  /** spec = 直接回显 CEP 段序（未经容器解复用），probed = 真的从产物读出来的。 */
  sequenceSource?: "spec" | "probed";
  /** 逐段的「成片帧 vs 素材帧」比对结果；null/缺省表示没测到（不能当通过）。 */
  frameMatches?: Array<{ index: number; outputMs: number; sourceMs: number; diff: number; ok: boolean }> | null;
  /** 画面比对的覆盖范围：核了哪些段、跳过哪些、哪些没核到。 */
  frameCoverage?: { checked: number[]; skipped: number[]; unverified: number[]; total: number } | null;
  /** 图片片尾无法直接进入 MP4 拼接（不是视频流），置为 "image" 让 QA 如实记账。 */
  outroSkipped?: "image" | null;
  /** 成片里到底有没有音轨：ffprobe 读出来的；null 表示这次没读到（不能当通过）。 */
  audioPresent?: boolean | null;
  /** 成片的最大音量（dB）；静音段渲染会插入静音音轨，只能靠它判断「真的有声音」（§26.130）。 */
  maxVolumeDb?: number | null;
  /** 字幕是否真的烧进画面；旁挂 SRT 路径留作核对。 */
  subtitlesBurned?: boolean;
  srtPath?: string | null;
}

export interface JianyingPortResult {
  draftName: string;
  draftPath: string;
  draftPathExists: boolean;
  sidecarPresent: boolean;
  sidecarStatus: string | null;
  sidecarSha256: string | null;
  /** 侧车的结构字段：缺省 null 表示读不到（B 类会给 warn 而不是假 pass）。 */
  sidecarSchemaVersion?: number | null;
  sidecarSourceFingerprint?: string | null;
  sidecarCapcutCliVersion?: string | null;
  timelineIds?: string[];
  mainTimelineId: string;
  timelineCount: number;
  sumDurationUs: number | null;
  capcutCliVersion: string;
  lintExitCode: number | null;
  jianyingSupport: string | null;
  sequence: string[];
  /** 这次草稿用了哪些文件、哪一段源码（§26.57）；旧版把等价信息写进 workflow manifest。 */
  manifest?: DraftManifest;
  /** 应有轨结构（主轨 / 片尾 / 模板），按 CEP 算，不是从草稿读回（§26.59）。 */
  tracks?: Array<{ role: "main" | "outro" | "template"; startMs: number; durationMs: number; itemCount: number }>;
  /** 从草稿真读回的轨（§26.60），读不到为 null。 */
  actualTracks?: Array<{ index: number; type: string; name: string; segments: number; durationUs: number }> | null;
  /** 主轨逐段音量（§26.132）：读不到为 null（加密/格式变化），不能当 0 处理。 */
  mainVolumes?: number[] | null;
  /** 读到的主轨名（诊断用）。 */
  mainTrackName?: string | null;
  /** 从草稿读回的片尾/模板轨时间范围（§26.134）：读不到为 null。 */
  overlayRanges?: Array<{ role: string; startMs: number; durationMs: number; segments: number }> | null;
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
/**
 * 把草稿目录改名隔离。**改名没成功就返回 null**——返回一个「打算用的路径」会让调用方
 * 既写进 draft_exports 又记「已隔离」事件，而磁盘上什么都没有，事后无从分辨。
 */
function quarantineDraftPath(draftPath: string, attempt: number, now: string): string | null {
  // 后缀带 attempt：同一路径被同一 attempt 反复抢占时仍能区分（§12.3 #4）。
  const stamp = now.replace(/[:.]/g, "-");
  const suffix = attempt > 0 ? `-a${attempt}-${stamp}` : `-dup-${stamp}`;
  const quarantine = `${draftPath}${suffix}`;
  try {
    if (!fs.existsSync(draftPath)) return null;
    fs.renameSync(draftPath, quarantine);
    return quarantine;
  } catch {
    return null;
  }
}

/**
 * 一条 succeeded 任务的产物还在不在（SPEC-10 §25.120）。
 *
 * 幂等只到「不重复建行」是不够的：用户可能手删了成片、清空了草稿库，或者换了机器。
 * 复用一条指向不存在文件的任务，比重新渲染更糟——界面显示「已完成」，点开却报
 * 文件不存在。所以复用的前提永远是「证据还在」。
 */
function artifactStillThere(job: DeliveryJobRow): boolean {
  if (job.status !== "succeeded") return false;
  if (!job.checks_json) return false;
  let facts: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(job.checks_json) as { facts?: unknown };
    facts = parsed && typeof parsed.facts === "object" && parsed.facts ? (parsed.facts as Record<string, unknown>) : null;
  } catch {
    // checks_json 坏掉时按「不知道」处理：宁可重做，也不要复用一条读不出证据的任务。
    return false;
  }
  if (!facts) return false;
  const key = job.target === "mp4" ? "outputPath" : "draftPath";
  const value = facts[key];
  return typeof value === "string" && value.trim() !== "" && existsSyncSafe(value);
}

function existsSyncSafe(target: string): boolean {
  try {
    return fs.existsSync(target);
  } catch {
    return false;
  }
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
  const controller = new AbortController();
  runningControllers.set(row.id, controller);
  const context: DeliveryPortContext = {
    job,
    plan,
    mode: job.mode,
    signal: controller.signal,
    onProgress: (progress) => {
      if (controller.signal.aborted) return;
      getDatabase()
        .prepare("UPDATE delivery_jobs SET heartbeat_at = ?, updated_at = ? WHERE id = ? AND status = 'running'")
        .run(now(), now(), job.id);
      recordProgress(row, progress, now());
    },
  };

  try {
    if (controller.signal.aborted) {
      return failJob(row, new DeliveryError("ffmpeg_exit", "交付在启动前已被取消", { cancelled: true }), now());
    }
    // 端口耗时单独量：它包含 FFmpeg 渲染 / capcut-cli 写草稿，是真正的长尾。
    const portStart = Date.now();
    if (row.target === "mp4") {
      const result = await input.ports.mp4(context);
      return finishMp4(row, plan, result, now(), Date.now() - portStart);
    }
    const result = await input.ports.jianying(context);
    return finishJianying(row, plan, result, now(), Date.now() - portStart);
  } catch (error) {
    // 剪映端口是「先写盘再回报」：失败时可能已经落了一个半成品目录。
    // 这里立刻按 jobId 扫一遍并隔离，别等到下次启动——否则用户在剪映里会看到孤儿草稿。
    if (row.target === "jianying") {
      try {
        reconcileOrphanDrafts({ onlyDeliveryJobId: row.id, now });
      } catch {
        // 扫描失败不改变交付结论：孤儿目录还有启动期扫描兜底。
      }
    }
    return failJob(row, error, now());
  } finally {
    runningControllers.delete(row.id);
  }
}


/** 第 index 段在时间线上从哪儿开始（毫秒）——切点就是每段的起点。 */
function cutTimeOf(plan: EditPlanView, index: number): number {
  const derived = deriveTimeline(plan.spec.segments);
  return derived[index]?.startMs ?? 0;
}
function finishMp4(
  row: DeliveryJobRow,
  plan: EditPlanView,
  result: Mp4PortResult,
  now: string,
  portMs = 0,
): DeliveryJobView {
  const qaStart = Date.now();
  // 端口契约是「写成功了才回报」，但回报不等于磁盘还在：用户可能清理了输出目录。
  // 这里独立核对一次，让证据链自己说话，而不是替端口背书。
  const outputOnDisk = existsSyncSafe(result.outputPath);
  const checks = buildMp4Checks({
    exists: result.sizeBytes > 0,
    outputOnDisk,
    sizeBytes: result.sizeBytes,
    expectedDurationMs:
      result.outroSkipped === "image"
        ? plan.expectedDurationMs - (plan.spec.outro?.durationMs ?? 0)
        : plan.expectedDurationMs,
    actualDurationMs: result.durationMs,
    rate: rateOf(plan),
    expectedSequence: plan.spec.segments.map((segment) => segment.assetId),
    actualSequence: result.sequence,
    sequenceVerified: result.sequenceSource === "probed",
    // 静音段（§26.87/§26.123）：全段静音时成片应彻底没有音轨，混有配音时应有。
    audioPresent: result.audioPresent ?? null,
    maxVolumeDb: result.maxVolumeDb ?? null,
    muteSegments: plan.spec.segments.filter((segment) => segment.audioMode === "mute").length,
    totalSegments: plan.spec.segments.length,
    // 视频片尾会带声音；图片片尾不进来（§26.4）。
    outroHasAudio: plan.spec.outro !== null && result.outroSkipped !== "image",
    frameMatches: result.frameMatches ?? null,
    frameCoverage: result.frameCoverage ?? null,
    templateInPlan: plan.spec.template !== null,
    outroSkipped: result.outroSkipped ?? null,
    subtitlesBurned: result.subtitlesBurned === true,
    srtPath: result.srtPath ?? null,
    captionsRequested: plan.spec.captions.mode === "burned_in" && plan.spec.captions.segments.length > 0,
  });
  return settle(
    row,
    plan,
    checks,
    {
      outputPath: result.outputPath,
      sizeBytes: result.sizeBytes,
      durationMs: result.durationMs,
      sequence: result.sequence,
      // 音轨的事实也放进 facts：卡片、诊断包、验收都要能直接读「成片到底有没有声音」，
      // 而不是去 checks 里翻 evidence（§26.130）。
      audioPresent: result.audioPresent ?? null,
      maxVolumeDb: result.maxVolumeDb ?? null,
      outroSkipped: result.outroSkipped ?? null,
    },
    now,
    () => {
      // 产物行在 afterSucceed 里一次性写入（那时才知道 checks 的最终结论）。
    },
    (allChecks, job) => {
      projectMp4Delivery(job, plan, result, allChecks, now);
    },
    { portMs, qaMs: Date.now() - qaStart },
  );
}

function finishJianying(
  row: DeliveryJobRow,
  plan: EditPlanView,
  result: JianyingPortResult,
  now: string,
  portMs = 0,
): DeliveryJobView {
  const qaStart = Date.now();
  let quarantinedPath: string | null = null;
  // Windows 的路径比较必须归一化：C:\Drafts\X 与 c:\drafts\x 是同一个目录，
  // 但 SQLite 的 BINARY 比较认为是两行，直接查会漏判并覆盖用户草稿。
  const targetKey = normalizePathForCompare(result.draftPath);
  // 只有"数据库里已有行指向同一目录"才算冲突：草稿目录通常由本次 dump 自己创建，
  // 拿磁盘存在性当冲突信号会把每一次正常产出都当成重复。
  const taken = getDatabase()
    .prepare("SELECT draft_path FROM draft_exports")
    .all()
    .some((item) => normalizePathForCompare((item as { draft_path: string }).draft_path) === targetKey);
  let draftPath = result.draftPath;
  if (taken) {
    const moved = quarantineDraftPath(result.draftPath, row.attempt, now);
    if (moved) {
      quarantinedPath = moved;
      draftPath = moved;
    } else {
      // 改名没成功：目录还叫原名，只有 quarantined_path 记 null，事实与行一致。
      recordEvent(row, "quarantine_failed", { from: result.draftPath }, now);
    }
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

  // 主轨时长：片尾要接在它后面，模板要铺到「主轨 + 片尾」末尾（jianying-adapter.ts:167-183）。
  const mainMs = deriveExpectedDurationMs({ segments: plan.spec.segments, outro: null });
  const checks = buildJianyingChecks({
    // 隔离改名之后，断言必须针对最终路径，否则"目录存在"是改名前的旧事实。
    draftPathExists: existsSyncSafe(draftPath),
    sidecarPresent: result.sidecarPresent,
    sidecarStatus: result.sidecarStatus,
    expectedTimelineCount: 1,
    actualTimelineCount: result.timelineCount,
    expectedTracks: result.tracks ?? draftTracks(plan.spec),
    // 静音段数来自 CEP 本身：草稿侧没有这个字段，QA 只能如实提示（§26.87）。
    muteSegments: plan.spec.segments.filter((segment) => segment.audioMode === "mute").length,
    // 静音是否真的落进草稿：从草稿回读主轨音量（§26.132）；读不到就是 null。
    muteVolumes: result.mainVolumes ?? null,
    // 段数必须一起传：QA 靠它判断「回读到的主轨分段」与「方案段」能不能一一对应，
    // 不传就等于放弃了这项核对（`volumes.length !== (totalSegments ?? volumes.length)` 恒成立）。
    totalSegments: plan.spec.segments.length,
    // 覆盖层该落在哪：片尾紧接主轨，模板从 0 铺到片尾末尾（jianying-adapter.ts:167-183 就是这么排的）。
    overlayPlan: {
      outro: plan.spec.outro ? { startMs: mainMs, durationMs: plan.spec.outro.durationMs } : undefined,
      template: plan.spec.template ? { startMs: 0, durationMs: mainMs + (plan.spec.outro?.durationMs ?? 0) } : undefined,
    },
    overlayRanges: result.overlayRanges ?? null,
    // 字幕模式与条数同样来自 CEP：草稿侧不写字幕轨，QA 只能如实提示（§26.119）。
    captionsMode: plan.spec.captions.mode,
    captionSegments: plan.spec.captions.segments.length,
    actualTracks: result.actualTracks ?? null,
    expectedDurationMs: plan.expectedDurationMs,
    actualDurationUs: result.sumDurationUs,
    lintExitCode: result.lintExitCode,
    capcutCliVersion: result.capcutCliVersion,
    draftName: result.draftName,
    draftPath,
    sidecarSchemaVersion: result.sidecarSchemaVersion ?? null,
    sidecarSourceFingerprint: result.sidecarSourceFingerprint ?? null,
    expectedFingerprint: plan.specSha256,
    sidecarCapcutCliVersion: result.sidecarCapcutCliVersion ?? null,
    expectedCapcutCliVersion: CAPCUT_CLI_VERSION,
    // 模板只在没有占位符时才可能等于真实草稿名；有占位符时由 adapter 命名，
    // 这里把推导值当“参考”，不匹配只给 warn（见 delivery-qa.ts）。
    expectedDraftName: plan.spec.delivery.jianying.draftNameTemplate.includes("$")
      ? undefined
      : plan.spec.delivery.jianying.draftNameTemplate,
  });
  const facts = {
    draftPath: result.draftPath,
    draftName: result.draftName,
    durationMs: result.sumDurationUs === null ? null : Math.round(result.sumDurationUs / 1000),
    sequence: result.sequence,
    manifest: result.manifest ?? null,
    actualTracks: result.actualTracks ?? null,
    tracks: result.tracks ?? null,
  };
  return settle(row, plan, checks, facts, now, () => {
    // 回填子行也要带状态：settle 的条件更新若因取消而未生效，这里就不该再挂草稿行。
    getDatabase()
      .prepare("UPDATE delivery_jobs SET draft_export_id = ? WHERE id = ? AND status IN ('running','verifying')")
      .run(draftExportId, row.id);
    // 草稿的结构证据必须留在 draft_exports 上，否则事后无法解释"当时为什么判 pass"。
    getDatabase()
      .prepare("UPDATE draft_exports SET checks_json = ? WHERE id = ?")
      .run(JSON.stringify(checks), draftExportId);
    if (quarantinedPath) recordEvent(row, "quarantined_draft", { quarantinedPath }, now);
  }, undefined, { portMs, qaMs: Date.now() - qaStart });
}

function settle(
  row: DeliveryJobRow,
  plan: EditPlanView,
  checks: DeliveryCheck[],
  facts: Record<string, unknown>,
  now: string,
  beforeSettle: () => void,
  afterSucceed?: (allChecks: DeliveryCheck[], job: DeliveryJobRow) => void,
  timings?: { portMs: number; qaMs: number }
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

    // 「这次好了」需要留痕：从第几次、什么错误恢复过来的（§25.141）。
    const recovery = recoveryOf(row);
    const factsWithRecovery = recovery ? { ...facts, recoveredFrom: recovery } : facts;
    const allChecks = appendParityChecks(row, plan, checks, factsWithRecovery);
    const overall = overallCheckStatus(allChecks);
    const payload = JSON.stringify({ checks: allChecks, facts: factsWithRecovery });
    if (overall === "fail") {
      getDatabase()
        .prepare(
          `UPDATE delivery_jobs
              SET status = 'failed', checks_json = ?, error_code = 'qa_failed',
                  error_message = '一致性检查未通过', finished_at = ?, updated_at = ?
            WHERE id = ? AND status = 'verifying'`
        )
        .run(payload, now, now, row.id);
      recordEvent(
        row,
        "failed",
        { code: "qa_failed", checks: allChecks.filter((item) => item.status === "fail"), ...(timings ? { timings } : {}) },
        now
      );
    } else {
      getDatabase()
        .prepare(
          `UPDATE delivery_jobs
              SET status = 'succeeded', checks_json = ?, error_code = NULL, error_message = NULL,
                  finished_at = ?, updated_at = ?
            WHERE id = ? AND status = 'verifying'`
        )
        .run(payload, now, now, row.id);
      afterSucceed?.(allChecks, getRow(row.id)!);
      recordEvent(row, "succeeded", { overall, ...(timings ? { timings } : {}) }, now);
    }
    return toView(getRow(row.id)!);
  });
}

/**
 * 本次成功之前，同一份内容（`delivery_key`）失败过几次、最后一次为什么失败。
 *
 * 只在**确实重试过**时返回：第一次就成功没有「从什么恢复」可言，写一条 `attempt: 0` 的
 * 假记录会让「恢复过」这个事实贬值。
 */
function recoveryOf(row: DeliveryJobRow): { attempt: number; errorCode: string | null; at: string | null } | null {
  if (row.attempt <= 1) return null;
  // 事实源是事件而不是任务行：重试复用同一行（attempt 自增），行上只剩最后一次结果。
  const events = getDatabase()
    .prepare(
      `SELECT payload_json, created_at FROM delivery_events
        WHERE delivery_job_id = ? AND kind = 'failed'
        ORDER BY rowid DESC LIMIT 10`
    )
    .all(row.id) as unknown as Array<{ payload_json: string | null; created_at: string }>;
  for (const event of events) {
    const payload = parseJson<{ code?: string; attempt?: number }>(event.payload_json, {});
    if (!payload.code || payload.code === "attempts_exhausted") continue;
    const attempt = typeof payload.attempt === "number" && payload.attempt > 0 ? payload.attempt : row.attempt - 1;
    return { attempt, errorCode: payload.code, at: event.created_at };
  }
  return null;
}

/**
 * C 类（parity）只有在"另一侧已经 succeeded"时才可算：两个交付物都落盘后，
 * 时长/段序才有可比对象。顺序无关——先完成的一方不做，后完成的一方补齐。
 */
function appendParityChecks(
  row: DeliveryJobRow,
  plan: EditPlanView,
  checks: DeliveryCheck[],
  facts: Record<string, unknown>
): DeliveryCheck[] {
  const counterpartyTarget: DeliveryTarget = row.target === "mp4" ? "jianying" : "mp4";
  const other = getDatabase()
    .prepare(
      `SELECT * FROM delivery_jobs
        WHERE edit_plan_id = ? AND target = ? AND status = 'succeeded'
        ORDER BY created_at DESC, rowid DESC LIMIT 1`
    )
    .get(row.edit_plan_id, counterpartyTarget) as DeliveryJobRow | undefined;
  if (!other) return checks;
  const otherFacts = parseJson<{ facts?: Record<string, unknown> }>(other.checks_json, {}).facts ?? {};
  const mp4Facts = row.target === "mp4" ? facts : otherFacts;
  const jianyingFacts = row.target === "mp4" ? otherFacts : facts;
  const durationOf = (value: Record<string, unknown>): number | null =>
    typeof value.durationMs === "number" && Number.isFinite(value.durationMs) ? value.durationMs : null;
  const sequenceOf = (value: Record<string, unknown>): string[] =>
    Array.isArray(value.sequence) ? value.sequence.filter((item): item is string => typeof item === "string") : [];
  const rate: RationalFps = { fpsNum: plan.spec.style.canvas.fpsNum, fpsDen: plan.spec.style.canvas.fpsDen };
  return [
    ...checks,
    ...buildParityChecks({
      rate,
      mp4DurationMs: durationOf(mp4Facts),
      jianyingDurationMs: durationOf(jianyingFacts),
      mp4Sequence: sequenceOf(mp4Facts),
      jianyingSequence: sequenceOf(jianyingFacts),
    }),
  ];
}

function failJob(row: DeliveryJobRow, error: unknown, now: string): DeliveryJobView {
  const normalized = toDeliveryError(error);
  const retryable = normalized.retryable && row.attempt < row.max_attempts;
  const finalCode = normalized.code;
  // 失败详情同时进 facts：诊断包读事件，界面读 job.facts——
  // 卡片上要能直接说「就是第 3 段坏了」，不该为了一个段号再跑一次诊断。
  const previous = parseJson<{ checks?: DeliveryCheck[]; facts?: Record<string, unknown> }>(row.checks_json, {});
  const facts = {
    ...(previous.facts ?? {}),
    errorDetails: normalized.details ?? null,
  };
  getDatabase()
    .prepare(
      `UPDATE delivery_jobs
          SET status = 'failed', error_code = ?, error_message = ?, checks_json = ?, finished_at = ?, updated_at = ?
        WHERE id = ? AND status IN ('running','verifying')`
    )
    .run(
      finalCode,
      normalized.message,
      JSON.stringify({ checks: previous.checks ?? [], facts }),
      now,
      now,
      row.id
    );
  // 失败事件带上 details（例如 ffmpeg_exit 的 segmentIndex），诊断包里才能指到具体段。
  recordEvent(
    row,
    "failed",
    { code: finalCode, retryable, attempt: row.attempt, details: normalized.details ?? null },
    now
  );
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
  // 先掐子进程，再落状态：顺序反了会出现"已取消但 ffmpeg 还在写"，产物在 cancel 之后落盘。
  abortControllerFor(row.id)?.abort();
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
function retryBackoffMs(attempt: number): number {
  const index = Math.min(Math.max(attempt - 1, 0), RETRY_BACKOFF_MS.length - 1);
  return RETRY_BACKOFF_MS[index]!;
}

/**
 * 一个计划所在版本链的**链头**（最新那一版）。
 *
 * 改版不改行：`reviseEditPlan` 会新建一行并让旧行变成 `superseded`。
 * 所以「计划内容改过没有」必须顺着 `supersedes_plan_id` 往下走，而不是看自己那一行
 * （看自己那一行永远相等，等于没检查）。
 */
function headPlanOf(planId: string): { id: string; specSha256: string } | null {
  const db = getDatabase();
  const rows = db
    .prepare("SELECT id, spec_sha256, supersedes_plan_id FROM edit_plans WHERE project_id = (SELECT project_id FROM edit_plans WHERE id = ?)")
    .all(planId) as unknown as Array<{ id: string; spec_sha256: string; supersedes_plan_id: string | null }>;
  if (rows.length === 0) return null;
  const successorOf = new Map(rows.map((row) => [row.supersedes_plan_id ?? "", row]));
  let current = rows.find((row) => row.id === planId) ?? null;
  if (!current) return null;
  // 环保护：链上最多走 rows.length 步。
  for (let step = 0; step < rows.length; step += 1) {
    const next = successorOf.get(current.id);
    if (!next) break;
    current = next;
  }
  return { id: current.id, specSha256: current.spec_sha256 };
}

/**
 * 这条任务跑的是不是计划**当前**的内容（§25.134）。
 *
 * 重试与重做的边界：重试会把**同一条任务**重新排队，落的还是旧的 `spec_sha256`。
 * 如果计划内容已经改过，重试只会把过时内容再验一遍——用户等 30 秒，拿到的
 * 是一份「旧内容的成片」，还以为它就是现在这份。这种情况必须让他去重做。
 */
function planStatusOf(editPlanId: string): string | null {
  const row = getDatabase().prepare("SELECT status FROM edit_plans WHERE id = ?").get(editPlanId) as
    | { status: string }
    | undefined;
  return row?.status ?? null;
}
function planVersionDrifted(row: DeliveryJobRow): boolean {
  const head = headPlanOf(row.edit_plan_id);
  // 计划读不到（被删）时不在这里断言漂移：让后续的正常路径报具体原因。
  return head ? head.specSha256 !== row.spec_sha256 : false;
}

export function retryDelivery(input: { jobId: string; now?: string }): DeliveryJobView {
  const row = getRow(input.jobId);
  if (!row) throw new DeliveryError("delivery_not_found", `交付任务不存在：${input.jobId}`);
  // 计划被取代后不能再排队：哪怕内容逐字相同，这条任务代表的是「已退休的版本」。
  if (planStatusOf(row.edit_plan_id) === "superseded") {
    throw new DeliveryError("job_version_drift", "旧版本内容：这条任务所属的计划已被新版本取代，请用当前版本重做", {
      planId: row.edit_plan_id,
    });
  }
  if (row.status !== "failed" && row.status !== "cancelled") {
    throw new DeliveryError("invalid_state", `只有 failed/cancelled 任务可重试，当前 ${row.status}`, { jobId: row.id });
  }
  if (planVersionDrifted(row)) {
    throw new DeliveryError(
      "job_version_drift",
      "这条任务跑的是旧版本内容：重试只会把过时内容再验一遍，请用当前版本重做",
      { jobSha: row.spec_sha256 },
    );
  }

  if (row.attempt >= row.max_attempts) {
    throw new DeliveryError("attempts_exhausted", "重试次数已用尽", { attempt: row.attempt, maxAttempts: row.max_attempts });
  }
  // cancelled 没有 error_code，允许用户重新排队；failed 仍按可重试码 gate。
  if (row.status === "failed" && !isRetryableCode(row.error_code as DeliveryErrorCode)) {
    throw new DeliveryError("not_retryable", `错误 ${String(row.error_code)} 重跑不会改变结果`);
  }
  const now = input.now ?? new Date().toISOString();
  getDatabase()
    .prepare(
      `UPDATE delivery_jobs
          SET status = 'queued', error_code = NULL, error_message = NULL, finished_at = NULL, updated_at = ?
        WHERE id = ? AND status IN ('failed','cancelled')`
    )
    .run(now, row.id);
  recordEvent(row, "retry_scheduled", { attempt: row.attempt, from: row.status }, now);
  return toView(getRow(row.id)!);
}

/**
 * 批量重试：一次把「还能重试的失败件」重新排队（SPEC §25.36）。
 *
 * 只碰 `failed`，不碰 `cancelled`——取消是用户的决定，不该被一次批量操作推翻。
 * 每一条要么被重排、要么带着原因进 skipped：静默跳过会让用户以为全都重试了。
 * 整体一个事务：批量操作最怕「重排了一半」这种中间态。
 */
export interface RetryFailedInput {
  projectId: string;
  editPlanId?: string;
  /** 被环境项挡住的错误码：这类失败重跑只会得到同一个错（§26.30）。 */
  skipCodes?: string[];
  now?: string;
}

export type RetryFailedResult = DeliveryRetryFailedResultDto;

export function retryFailedDeliveries(input: RetryFailedInput): RetryFailedResult {
  const now = input.now ?? new Date().toISOString();
  return inImmediateTransaction(getDatabase(), () => {
    const rows = (input.editPlanId
      ? getDatabase()
          .prepare("SELECT * FROM delivery_jobs WHERE edit_plan_id = ? AND status = 'failed' ORDER BY created_at ASC")
          .all(input.editPlanId)
      : getDatabase()
          .prepare("SELECT * FROM delivery_jobs WHERE project_id = ? AND status = 'failed' ORDER BY created_at ASC")
          .all(input.projectId)) as unknown as DeliveryJobRow[];

    const retried: string[] = [];
    const skipped: RetryFailedResult["skipped"] = [];
    for (const row of rows) {
      if (row.attempt >= row.max_attempts) {
        skipped.push({ jobId: row.id, reason: "attempts_exhausted" });
        continue;
      }
      // 环境项没解决时重试只会得到同一个错：由调用方点名哪些错误码被环境挡住（§26.30）。
      if (input.skipCodes && row.error_code && input.skipCodes.includes(row.error_code)) {
        skipped.push({ jobId: row.id, reason: "blocked_by_environment" });
        continue;
      }
      // 版本漂移优先于「可不可重试」：即使错误码本身可重试，重跑旧内容也没意义（§25.134）。
      if (planVersionDrifted(row)) {
        skipped.push({ jobId: row.id, reason: "plan_changed" });
        continue;
      }
      if (!isRetryableCode(row.error_code as DeliveryErrorCode)) {
        skipped.push({ jobId: row.id, reason: "not_retryable" });
        continue;
      }
      const changes = getDatabase()
        .prepare(
          `UPDATE delivery_jobs
              SET status = 'queued', error_code = NULL, error_message = NULL, finished_at = NULL, updated_at = ?
            WHERE id = ? AND status = 'failed'`
        )
        .run(now, row.id).changes;
      if (changes !== 1) {
        // 行在事务内被别人动过（例如另一处 retry）：不记重试，避免事件与状态不一致。
        skipped.push({ jobId: row.id, reason: "not_retryable" });
        continue;
      }
      recordEvent(row, "retry_scheduled", { attempt: row.attempt, from: "failed", bulk: true }, now);
      retried.push(row.id);
    }
    return { retried, skipped };
  });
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
      // 崩溃前卡在哪一步，是恢复后最该知道的事实：重排后从 0% 重新开始，
      // 但「上次是渲染到 87% 崩的」能解释为什么这次又慢又热（§26.102）。
      const last = readProgress(row.id);
      recordEvent(
        row,
        "recovered_interrupted",
        { from: row.status, stage: last?.stage ?? null, percent: last?.percent ?? null },
        now
      );
      requeued.push(row.id);
    }
    return { requeued, exhausted: interrupted.filter((row) => row.attempt >= row.max_attempts).map((row) => row.id) };
  });
}

/** 每条任务保留多少条进度事件（SPEC-10 §25.108）。 */
export const KEEP_PROGRESS_EVENTS = 200;

/**
 * 裁剪进度事件，只留每条任务最新的若干条。
 *
 * 只裁 `progress`：它是遥测，跑得越久写得越多，而且每条的用途只有一个——
 * 让界面显示「现在到哪一步」。审计线索（created / 终态 / 恢复 / 隔离 / 重建）
 * 一条都不动：那些是「为什么」，删掉就再也解释不了。
 *
 * 为什么按 job 而不是按项目或时间：事件量的分布极不均匀，一两条长任务能占九成。
 * 按 job 保留最新 N 条，既保住了每条的现场，也不会让短任务的记录被长任务挤掉。
 */
export function pruneProgressEvents(options: { keepPerJob?: number } = {}): { deleted: number } {
  const keep = Math.max(options.keepPerJob ?? KEEP_PROGRESS_EVENTS, 1);
  const result = getDatabase()
    .prepare(
      [
        "DELETE FROM delivery_events WHERE rowid IN (",
        "  SELECT rowid FROM (",
        "    SELECT rowid, ROW_NUMBER() OVER (PARTITION BY delivery_job_id ORDER BY rowid DESC) AS rn",
        "      FROM delivery_events WHERE kind = 'progress'",
        "  ) WHERE rn > ?",
        ")",
      ].join("\n"),
    )
    .run(keep);
  return { deleted: Number(result.changes ?? 0) };
}

/** 心跳超过这个时间没更新，就认为执行它的进程已经不在了（SPEC-10 §25.104）。 */
export const STALE_HEARTBEAT_MS = 15 * 60_000;

/**
 * 把心跳过期的 running/verifying 任务退回队列。
 *
 * 崩溃恢复只在启动时扫一次；但主进程还活着、子进程（ffmpeg / capcut-cli）卡死或被杀，
 * 任务会永远停在「rendering 42%」。这条路径把窗口从「下次启动」缩到「15 分钟」。
 *
 * 三条边界：
 * 1. **本进程正在跑的绝不退回**——它有活的 AbortController，心跳由 onProgress 续着，
 *    误退回会让同一任务被两个执行者同时写；
 * 2. 心跳缺失时退到 updated_at / started_at 兜底，避免老行因为「没有心跳」永远不被处理；
 * 3. 次数用尽的直接收敛成 failed(attempts_exhausted)，而不是无限退回。
 */
export function requeueStaleDeliveries(
  options: { now?: string; staleAfterMs?: number } = {},
): { requeued: string[]; exhausted: string[] } {
  const now = options.now ?? new Date().toISOString();
  const staleAfterMs = Math.max(options.staleAfterMs ?? STALE_HEARTBEAT_MS, 0);
  const nowMs = Date.parse(now);

  return inImmediateTransaction(getDatabase(), () => {
    const rows = getDatabase()
      .prepare("SELECT * FROM delivery_jobs WHERE status IN ('running','verifying')")
      .all() as unknown as DeliveryJobRow[];
    const requeued: string[] = [];
    const exhausted: string[] = [];

    for (const row of rows) {
      // 本进程正在执行：心跳由它自己续，不是过期。
      if (runningControllers.has(row.id)) continue;
      const last = row.heartbeat_at ?? row.updated_at ?? row.started_at;
      const lastMs = last ? Date.parse(last) : Number.NaN;
      if (Number.isFinite(nowMs) && Number.isFinite(lastMs)) {
        if (nowMs - lastMs <= staleAfterMs) continue;
      } else if (!Number.isFinite(lastMs)) {
        // 时间戳全是坏的：不敢判断「过期」，跳过比乱退安全。
        continue;
      }

      if (row.attempt >= row.max_attempts) {
        getDatabase()
          .prepare(
            [
              "UPDATE delivery_jobs",
              "   SET status = 'failed', error_code = 'attempts_exhausted',",
              "       error_message = '心跳停止且重试次数已用尽', finished_at = ?, updated_at = ?",
              " WHERE id = ? AND status IN ('running','verifying')",
            ].join(" "),
          )
          .run(now, now, row.id);
        recordEvent(row, "failed", { code: "attempts_exhausted", during: "stale_heartbeat" }, now);
        exhausted.push(row.id);
        continue;
      }

      getDatabase()
        .prepare(
          [
            "UPDATE delivery_jobs",
            "   SET status = 'queued', started_at = NULL, heartbeat_at = NULL, updated_at = ?",
            " WHERE id = ? AND status IN ('running','verifying')",
          ].join(" "),
        )
        .run(now, row.id);
      recordEvent(row, "recovered_interrupted", { from: row.status, reason: "stale_heartbeat" }, now);
      requeued.push(row.id);
    }

    return { requeued, exhausted };
  });
}

/**
 * 一次查完一批任务的最新进展、终态耗时与所属计划版本。
 *
 * 三条口径与单行版完全一致（都是 rowid 倒序取最新一条），否则面板与详情会给出不同的答案。
 * SQLite 的窗口函数让「每组取最新一条」变成一次查询，不需要每行往返。
 */
function readExtras(ids: string[]): Map<string, JobExtras> {
  const result = new Map<string, JobExtras>();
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
      const payload = parseJson<{ stage?: string; percent?: number }>(progressRow.payload_json, {});
      progress = {
        stage: payload.stage ?? "running",
        percent: typeof payload.percent === "number" && Number.isFinite(payload.percent) ? payload.percent : null,
        at: progressRow.created_at,
      };
    }

    const payload = parseJson<{ timings?: { portMs?: number; qaMs?: number } }>(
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

/** 把到期的可重试失败重新排进队列（由宿主定时器调用，例如 5s 一次）。 */
export function retryDueDeliveries(now = new Date().toISOString()): string[] {
  const rows = getDatabase()
    .prepare("SELECT * FROM delivery_jobs WHERE status = 'failed' AND attempt < max_attempts")
    .all() as unknown as DeliveryJobRow[];
  const due: string[] = [];
  for (const row of rows) {
    if (!isRetryableCode(row.error_code as DeliveryErrorCode)) continue;
    // 自动重试也不能重跑旧内容：漂移的任务留给人决定「重试还是重做」（§25.134）。
    if (planVersionDrifted(row)) continue;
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
function aggregateDeliveryStatus(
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
  const extras = readExtras(rows.map((row) => row.id));
  const jobs = rows.map((row) => toView(row, extras.get(row.id)));
  const latest = (target: DeliveryTarget): DeliveryStatus | null => jobs.find((job) => job.target === target)?.status ?? null;
  const mp4 = latest("mp4");
  const jianying = latest("jianying");
  return { editPlanId: plan.id, mp4, jianying, overall: aggregateDeliveryStatus(mp4, jianying), jobs };
}

export type { DeliveryCheckStatus };

/**
 * 退出前把还在跑的交付真正掐掉。
 *
 * 只清定时器是不够的：FFmpeg / capcut-cli 子进程还活着，进程退出时被强杀会留下
 * 半个产物，而任务行仍是 running——下次启动只能靠恢复逻辑兜底。这里主动 abort，
 * 让端口走正常的取消路径收敛到 cancelled/queued。
 */
export function abortAllRunningDeliveries(): number {
  let aborted = 0;
  for (const controller of runningControllers.values()) {
    if (!controller.signal.aborted) {
      controller.abort();
      aborted += 1;
    }
  }
  return aborted;
}

/**
 * 把一次 CEP 的 MP4 交付投影进既有渲染轨道（SPEC §25.2 #1）。
 *
 * 为什么不新造表：剪辑/审批/QA 三条既有链路都挂在 render_jobs 上（qa_reports、
 * approvals 都以 render_job_id 为外键），另起一张并行表等于把"谁能审批"分裂成两套。
 * 为什么不改 render_jobs.clip_id 的可空性：那是已发布的表语义，代价是每次打开旧库
 * 都要兼容两种语义。
 *
 * 采用与 render-service 相同的既有做法：为"派生片段"插一条 clips 行
 * （status='derived'，id 由 planId 决定，重复投影幂等），再挂 render_jobs。
 */
function projectMp4Delivery(
  job: DeliveryJobRow,
  plan: EditPlanView,
  result: Mp4PortResult,
  checks: DeliveryCheck[],
  now: string
): void {
  const first = plan.spec.segments[0];
  if (!first) return;
  // 「成功」的成片必须真的在磁盘上，否则投影出来的 render_jobs 行是在替一个不存在的文件作证。
  if (!existsSyncSafe(result.outputPath)) {
    recordEvent(job, 'artifact_projection_skipped', { reason: 'output_missing', outputPath: result.outputPath }, now);
    return;
  }
  const db = getDatabase();
  // clips.asset_id 是外键：素材行可能已被删除（CEP 是历史快照）。
  // 投影是「让成片进入既有审批链路」的增值动作，不能因为它让交付本身失败。
  const assetExists = db.prepare("SELECT 1 AS ok FROM assets WHERE id = ?").get(first.assetId);
  if (!assetExists) {
    recordEvent(job, "artifact_projection_skipped", { reason: "asset_missing", assetId: first.assetId }, now);
    return;
  }
  const clipId = `clip_cep_${plan.id.replace(/^plan_/, "").slice(0, 8)}`;
  db.prepare(
    `INSERT OR IGNORE INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status)
     VALUES (?, ?, ?, ?, ?, ?, 'derived')`
  ).run(clipId, first.assetId, plan.projectId, `cep_${plan.planVersion}`, first.srcInMs, first.srcOutMs);

  const renderJobId = randomUUID();
  db.prepare(
    `INSERT INTO render_jobs (
       id, clip_id, project_id, output_path, preset, status, progress_stage, progress_percent,
       edit_plan_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'succeeded', 'done', 100, ?, ?, ?)`
  ).run(
    renderJobId,
    clipId,
    plan.projectId,
    result.outputPath,
    JSON.stringify({ source: "edit_plan", planId: plan.id, planVersion: plan.planVersion, profile: plan.spec.delivery.mp4 }),
    plan.id,
    now,
    now
  );

  const failed = checks.filter((check) => check.status === "fail");
  const warned = checks.filter((check) => check.status === "warn");
  const overallStatus = failed.length > 0 ? "fail" : warned.length > 0 ? "warn" : "pass";
  db.prepare(
    `INSERT INTO qa_reports (id, render_job_id, overall_status, checks, ruleset_version, edit_plan_id)
     VALUES (?, ?, ?, ?, 2, ?)`
  ).run(randomUUID(), renderJobId, overallStatus, JSON.stringify(checks), plan.id);

  // 投影发生在 job 已是 succeeded 之后；条件写保证「已取消的任务」不会被挂上产物行。
  db.prepare("UPDATE delivery_jobs SET render_job_id = ? WHERE id = ? AND status = 'succeeded'").run(renderJobId, job.id);
}

/**
 * 崩溃恢复的「草稿目录扫描」（SPEC §12.1 / §25.2 #3）。
 *
 * 剪映端口是先写盘、再回主进程插 `draft_exports` 行（adapter 决定目录内容，
 * 主进程插不进去）。如果进程死在两者之间，磁盘上会留下一个**没有任何数据库行**
 * 的草稿目录：下一次交付用同名模板会被 adapter 判"目录已存在"，用户看到的就是
 * "每次都失败但目录一直在"。
 *
 * 这里只做两件保守的事：
 * 1. 认领标志是侧车里的 `workflowRunId = "delivery:<jobId>"`（我们自己写的，不猜文件名）；
 * 2. 只**改名隔离**，绝不删除——草稿目录里可能有用户已经在剪映里手动改过的内容。
 */
export function reconcileOrphanDrafts(options: {
  draftsDir?: string;
  now?: () => string;
  /** 只处理某个交付任务写的目录：交付失败时可以立刻扫一遍，把窗口从「下次启动」缩到「同一 tick」。 */
  onlyDeliveryJobId?: string;
} = {}): { quarantined: string[]; skipped: string[] } {
  const draftsDir = options.draftsDir ?? resolveJianyingDraftsDir();
  const now = options.now ?? (() => new Date().toISOString());
  const quarantined: string[] = [];
  const skipped: string[] = [];
  if (!fs.existsSync(draftsDir)) return { quarantined, skipped };

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(draftsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    // 目录不可读（权限/被占用）时整轮跳过，不把启动流程一起带崩。
    return { quarantined, skipped: [draftsDir] };
  }
  for (const entry of entries) {
    const draftPath = join(draftsDir, entry.name);
    const sidecarPath = join(draftPath, ".muxi-workflow.json");
    if (!fs.existsSync(sidecarPath)) {
      skipped.push(draftPath);
      continue;
    }
    let sidecar: { workflowRunId?: string } = {};
    try {
      sidecar = parseJson<{ workflowRunId?: string }>(fs.readFileSync(sidecarPath, "utf8"), {});
    } catch {
      // 侧车读不出来（权限、被改成目录、正在被别的进程写）→ 跳过这一条，继续下一条。
      skipped.push(draftPath);
      continue;
    }
    const runId = sidecar.workflowRunId ?? "";
    if (!runId.startsWith("delivery:")) {
      skipped.push(draftPath);
      continue;
    }
    const jobId = runId.slice("delivery:".length);
    if (options.onlyDeliveryJobId && options.onlyDeliveryJobId !== jobId) {
      skipped.push(draftPath);
      continue;
    }
    const job = getDatabase().prepare("SELECT id, status FROM delivery_jobs WHERE id = ?").get(jobId) as
      | { id: string; status: string }
      | undefined;
    if (!job) {
      skipped.push(draftPath);
      continue;
    }
    // 已有行指向这个目录 = 上次其实插成功了，不是孤儿。
    const taken = getDatabase()
      .prepare("SELECT draft_path FROM draft_exports")
      .all()
      .some((item) => normalizePathForCompare((item as { draft_path: string }).draft_path) === normalizePathForCompare(draftPath));
    if (taken) {
      skipped.push(draftPath);
      continue;
    }
    if (job.status === "succeeded") {
      // 状态成功却没有行：属于"库里被人删过"的历史库，不动文件，交给人工。
      skipped.push(draftPath);
      continue;
    }
    const target = quarantineDraftPath(draftPath, 0, now());
    if (!target) {
      // 改名失败：目录还在原地，如实记「没隔离」，不写一条假事件。
      skipped.push(draftPath);
      recordEvent(getRow(job.id)!, "orphan_quarantine_failed", { from: draftPath }, now());
      continue;
    }
    quarantined.push(target);
    recordEvent(getRow(job.id)!, "orphan_draft_quarantined", { from: draftPath, to: target }, now());
  }
  return { quarantined, skipped };
}

/** 终态事件里记的耗时；没有终态就没有耗时，别拿 0 冒充。 */
function readTimings(jobId: string): { portMs: number; qaMs: number } | null {
  const event = getDatabase()
    .prepare(
      // 与 readProgress 同一口径：终态事件也是只追加，取最后写入的那条（created_at 可被时钟影响）。
      "SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind IN ('succeeded','failed') ORDER BY rowid DESC LIMIT 1"
    )
    .get(jobId) as { payload_json: string | null } | undefined;
  const payload = parseJson<{ timings?: { portMs?: number; qaMs?: number } }>(event?.payload_json ?? null, {});
  const timings = payload.timings;
  if (!timings || typeof timings.portMs !== "number" || typeof timings.qaMs !== "number") return null;
  return { portMs: timings.portMs, qaMs: timings.qaMs };
}
