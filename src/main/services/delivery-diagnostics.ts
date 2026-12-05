import fs from "node:fs";
import { failureDraft, failureDraftGap, type FailureDraftFacts } from "../../shared/draft-failure";
import { diagnosticsSummary, type DiagnosticsSummary } from "../../shared/diagnostics-summary";
import path from "node:path";
import { app } from "electron";
import { getDatabase } from "../database/connection";
import { auditDeliveryJobs, type DeliveryAuditResult } from "./delivery-consistency";
import { timingBaseline, type TimingBaseline } from "./delivery-baseline";
import { getEditPlan } from "./edit-plan-service";
import { healthFor, type EnvironmentHealth } from "./delivery-health";
import { environmentCheckForCode, type EnvironmentCheckRef } from "../../shared/delivery-environment";
import { DeliveryError } from "../edit-plan/errors";
import { reconcileDeliveryFingerprint, type FingerprintReport } from "./delivery-fingerprint";
import { listReclaimRecords } from "./delivery-reclaim";

/**
 * 交付失败的可诊断包（SPEC-10 §25.19）。
 *
 * 为什么需要它：用户说“交付失败了”时，我们能问的只有 error_code 与 message，
 * 而真正决定成败的东西——第几次尝试、卡在哪个阶段、哪条 check 挂了、用户当时
 * 有没有确认预检提醒——都在别的表里。让人手工 `SELECT` 是把自己的工作推给用户。
 *
 * 只写本地文件、不上传；路径原样保留（本地优先产品里，路径是最有用的线索）。
 */

export interface DeliveryDiagnosticsEvent {
  /** 写入顺序（SQLite rowid）：同一 tick 内多条事件时间戳相同，只有它能分出先后。 */
  seq: number;
  kind: string;
  at: string;
  payload: unknown;
}

export interface DeliveryDiagnostics {
  /** 交付指纹核对（§25.126）。 */
  schemaVersion: 1;
  generatedAt: string;
  app: { version: string; platform: string; arch: string; capcutCliVersion: string | null };
  plan: {
    id: string;
    planVersion: number;
    status: string;
    specSha256: string;
    expectedDurationMs: number;
    variantId: string | null;
    batchId: string | null;
  };
  fingerprint: FingerprintReport;
  /** 一句话摘要 + 下一步（§26.68）：收到包的人不读事件流也能判断。 */
  summary: DiagnosticsSummary;
  /** 失败时那份草稿的现场（§26.67）。 */
  failureDraft: (FailureDraftFacts & { gap: string | null }) | null;
  job: {
    id: string;
    target: string;
    status: string;
    mode: string;
    attempt: number;
    maxAttempts: number;
    deliveryKey: string;
    errorCode: string | null;
    errorMessage: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    renderJobId: string | null;
    draftExportId: string | null;
    facts: unknown;
    lastStage: string | null;
  };
  /**
   * 失败任务常常**没有**检查：失败发生在端口执行阶段，那一刻还没有任何 check 产生。
   * 因此这里给数组而不是 null——调用方可以直接遍历，不用先判空。
   */
  checks: unknown[];
  events: DeliveryDiagnosticsEvent[];
  /**
   * 同一项目的数据自洽审计。
   *
   * 报障时最常见的两句是「这条为什么失败」与「这条数据本身对不对」，分开跑会漏掉后者。
   * 因此诊断包一次带齐；审计是只读的，生成诊断包不会改动任何任务。
   */
  audit: DeliveryAuditResult;
  /** 这个项目最近的清理记录（§25.137）：成片/草稿「不见了」常常是有人刚清理过。 */
  reclaim: {
    records: Array<{
      id: string;
      requestedBy: string;
      removedCount: number;
      removedBytes: number;
      createdAt: string;
    }>;
    lastAt: string | null;
  };
  /**
   * 同项目、同目标最近若干次成功交付的耗时中位数。
   *
   * 单看绝对阈值无法回答「这台机器上这次算不算慢」：样本不足时 `sufficient` 为 false，
   * 界面据此说「还没有可比的历史」，而不是把 1 次样本当基准。
   */
  baseline: TimingBaseline;
  /**
   * 本次失败归到哪个环境检查项（若它的错误码是环境类）。
   *
   * 归因表在 `src/shared/delivery-environment.ts`：队列头、诊断包、将来的告警引用同一张表，
   * 避免「新增一个环境码只有一处知道」导致两边结论互相矛盾。非环境类错误码为 null。
   */
  environment: EnvironmentCheckRef | null;
  /** 本项目最近一次预检的结论与年龄；没查过是 `unknown`，不是「正常」。 */
  lastPreflight: EnvironmentHealth | null;
}

interface JobRow {
  id: string;
  project_id: string;
  edit_plan_id: string;
  target: string;
  status: string;
  mode: string;
  attempt: number;
  max_attempts: number;
  delivery_key: string;
  spec_sha256: string;
  profile_version: number;
  started_at: string | null;
  finished_at: string | null;
  render_job_id: string | null;
  draft_export_id: string | null;
  checks_json: string | null;
  error_code: string | null;
  error_message: string | null;
}

interface EventRow {
  /** SQLite 的 rowid：事件的写入顺序（同一 tick 内多条事件的时间戳相同，只有它能分出先后）。 */
  seq: number;
  kind: string;
  created_at: string;
  payload_json: string | null;
}

/** 事件最多 200 条：诊断包是给人看的，不是审计归档（审计在 delivery_events 里）。 */
const MAX_EVENTS = 200;
/** 诊断包里带几条清理审计：够看清「最近一次」就够，不搬整部流水（§25.137）。 */
const RECLAIM_RECORDS_IN_DIAGNOSTICS = 5;

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { unparsable: true, raw: raw.slice(0, 2000) };
  }
}

export function buildDeliveryDiagnostics(jobId: string, now: Date = new Date()): DeliveryDiagnostics {
  const db = getDatabase();
  const row = db.prepare("SELECT * FROM delivery_jobs WHERE id = ?").get(jobId) as JobRow | undefined;
  if (!row) throw new DeliveryError("delivery_not_found", `交付任务不存在：${jobId}`, { jobId });
  const plan = getEditPlan(row.edit_plan_id);
  // 取**最后** MAX_EVENTS 条：`ORDER BY created_at ASC LIMIT 200` 拿到的是最早的 200 条，
  // 出了问题的长任务恰恰会把关键事件挤出窗口。rowid 即写入顺序，再翻成升序给人看。
  const events = (
    db
      .prepare(
        `SELECT rowid AS seq, kind, created_at, payload_json FROM delivery_events
          WHERE delivery_job_id = ?
          ORDER BY rowid DESC
          LIMIT ?`
      )
      .all(jobId, MAX_EVENTS) as unknown as EventRow[]
  )
    .reverse()
    .map((event) => ({
      seq: event.seq,
      kind: event.kind,
      at: event.created_at,
      payload: parseJson(event.payload_json),
    }));

  const payload = (parseJson(row.checks_json) ?? {}) as { checks?: unknown; facts?: unknown };
  // 失败现场由共享判据算出（§26.67）：卡片、复制报告、诊断包三处同一份结论。
  const draft = failureDraft(payload.facts ?? null);
  const failureDraftField = draft ? { ...draft, gap: failureDraftGap(draft) } : null;
  const lastProgress = [...events].reverse().find((event) => event.kind === "progress");
  const lastStage =
    lastProgress && lastProgress.payload && typeof lastProgress.payload === "object"
      ? String((lastProgress.payload as { stage?: unknown }).stage ?? "") || null
      : null;

  const environment = environmentCheckForCode(row.error_code);
  const reclaimRecords = listReclaimRecords(row.project_id, RECLAIM_RECORDS_IN_DIAGNOSTICS).map((record) => ({
    id: record.id,
    requestedBy: record.requestedBy,
    removedCount: record.removedCount,
    removedBytes: record.removedBytes,
    createdAt: record.createdAt,
  }));
  const lastPreflight = healthFor(row.project_id, { now: now.toISOString() });
  // 收到诊断包的人第一眼要「失败在哪、下一步做什么」，不读事件流（§26.68）。
  const summary = diagnosticsSummary({
    status: row.status,
    errorCode: row.error_code,
    environment,
    failureDraft: draft,
    lastPreflight: lastPreflight ? { state: lastPreflight.state, headline: preflightHeadline(lastPreflight) } : null,
    lastReclaimAt: reclaimRecords[0]?.createdAt ?? null,
  });

  return {
    schemaVersion: 1,
    summary,
    generatedAt: now.toISOString(),
    app: {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      capcutCliVersion: readCapcutCliVersion(),
    },
    fingerprint: reconcileDeliveryFingerprint({
      job: {
        target: row.target as "mp4" | "jianying",
        specSha256: row.spec_sha256,
        deliveryKey: row.delivery_key,
        profileVersion: row.profile_version,
      },
      plan: { specSha256: plan.specSha256, spec: plan.spec },
    }),
    plan: {
      id: plan.id,
      planVersion: plan.planVersion,
      status: plan.status,
      specSha256: plan.specSha256,
      expectedDurationMs: plan.expectedDurationMs,
      variantId: plan.variantId,
      batchId: plan.batchId,
    },
    job: {
      id: row.id,
      target: row.target,
      status: row.status,
      mode: row.mode,
      attempt: row.attempt,
      maxAttempts: row.max_attempts,
      deliveryKey: row.delivery_key,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      renderJobId: row.render_job_id,
      draftExportId: row.draft_export_id,
      facts: payload.facts ?? null,
      lastStage,
    },
    checks: Array.isArray(payload.checks) ? payload.checks : [],
    failureDraft: failureDraftField,
    events,
    audit: auditDeliveryJobs({ projectId: row.project_id }),
    baseline: timingBaseline({
      projectId: row.project_id,
      target: row.target,
      excludeJobId: row.id,
    }),
    environment,
    reclaim: { records: reclaimRecords, lastAt: reclaimRecords[0]?.createdAt ?? null },
    lastPreflight,
  };
}

function preflightHeadline(health: { fails: Array<{ message: string }>; warns: Array<{ message: string }> }): string {
  const fails = health.fails.map((item) => item.message);
  if (fails.length > 0) return fails.slice(0, 2).join("；");
  return health.warns.map((item) => item.message).slice(0, 1).join("；");
}

function readCapcutCliVersion(): string | null {
  try {
    const manifest = path.join(process.cwd(), "node_modules", "capcut-cli", "package.json");
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

/**
 * 落盘位置：<userData>/diagnostics/delivery-<jobId 前 8>-<时间戳>.json。
 * 不写进项目目录：诊断包属于这台机器，不属于某个项目，也不该被 git 看见。
 */
export function writeDeliveryDiagnostics(jobId: string, now: Date = new Date()): { path: string; diagnostics: DeliveryDiagnostics } {
  const diagnostics = buildDeliveryDiagnostics(jobId, now);
  const dir = path.join(app.getPath("userData"), "diagnostics");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `delivery-${jobId.slice(0, 8)}-${stamp}.json`);
  fs.writeFileSync(file, `${JSON.stringify(diagnostics, null, 2)}\n`, "utf8");
  return { path: file, diagnostics };
}
