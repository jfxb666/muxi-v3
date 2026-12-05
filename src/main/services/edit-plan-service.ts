import { getDatabase } from "../database/connection";
import { inImmediateTransaction } from "../database/transaction";
import { generatePlanId, specSha256Of } from "../edit-plan/canonical";
import { DeliveryError } from "../edit-plan/errors";
import { isAutoRenderEligible } from "../ai/evidence-logic";
import { checkContinuousSegments, loadProjectSeries } from "./continuous-range";
import type { CepEnvelope, CepSpec } from "../edit-plan/schemas";
import { deriveExpectedDurationMs } from "../edit-plan/time";
import { parseCepSpec } from "../edit-plan/validate";
import type { CepSegment } from "../edit-plan/schemas";
import { diffSpecs, type EditPlanDiff } from "../edit-plan/diff";
export type { EditPlanDiff } from "../edit-plan/diff";
import { buildCepSpecFromVariant, transcriptsForAssets } from "../edit-plan/from-variant";
import { captionsForPlan } from "../edit-plan/captions";
import {
  validateSemanticsOnly,
  validateCepDocument,
  type MaterialResolver,
  type PlanCheck,
  type PlanStatus,
} from "../edit-plan/validate";

/**
 * SPEC-10 §8 / §14：CEP 的持久化与版本管理。
 *
 * 语义列（spec_json / spec_sha256 / plan_version / expected_duration_ms）只 INSERT；
 * status 与 validation_json 允许 UPDATE。版本号在 BEGIN IMMEDIATE 内 "读 max + 1"，
 * 唯一性由表达式索引 ux_edit_plans_version 兜底（variant_id 可空，普通 UNIQUE 不生效）。
 */

export interface EditPlanRow {
  id: string;
  project_id: string;
  batch_id: string | null;
  variant_id: string | null;
  schema_version: number;
  plan_version: number;
  spec_sha256: string;
  spec_json: string;
  envelope_json: string;
  expected_duration_ms: number;
  status: string;
  validation_json: string | null;
  validated_at: string | null;
  locked_at: string | null;
  supersedes_plan_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface EditPlanView {
  id: string;
  projectId: string;
  batchId: string | null;
  variantId: string | null;
  schemaVersion: number;
  planVersion: number;
  specSha256: string;
  expectedDurationMs: number;
  status: PlanStatus | "locked" | "superseded";
  envelope: CepEnvelope;
  spec: CepSpec;
  checks: PlanCheck[];
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  supersedesPlanId: string | null;
  /** 链头：没有任何行的 `supersedes_plan_id` 指向它。列表平铺时靠它区分「当前版本」与「历史」。 */
  isHead: boolean;
}

const PLAN_STATUSES = new Set(["draft", "validated", "rejected", "locked", "superseded"]);

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 一次查出「哪些 id 已经被别的行取代」，避免逐行 EXISTS 的 N+1。
 *
 * 只在本页 id 上查：本页之外的行不影响本页的链头判定。
 */
function supersededIds(ids: string[]): Set<string> {
  if (ids.length === 0) return new Set();
  const placeholders = ids.map(() => "?").join(",");
  const rows = getDatabase()
    .prepare(
      "SELECT DISTINCT supersedes_plan_id AS id FROM edit_plans WHERE supersedes_plan_id IN (" + placeholders + ")",
    )
    .all(...ids) as unknown as Array<{ id: string }>;
  return new Set(rows.map((row) => row.id));
}

function toView(row: EditPlanRow, isHead = true): EditPlanView {
  if (!PLAN_STATUSES.has(row.status)) {
    throw new DeliveryError("internal_error", `edit_plans.status 非法：${row.status}`, { id: row.id });
  }
  const validation = parseJson<{ checks?: PlanCheck[] }>(row.validation_json, { checks: [] });
  return {
    id: row.id,
    projectId: row.project_id,
    batchId: row.batch_id,
    variantId: row.variant_id,
    schemaVersion: row.schema_version,
    planVersion: row.plan_version,
    specSha256: row.spec_sha256,
    expectedDurationMs: row.expected_duration_ms,
    status: row.status as EditPlanView["status"],
    envelope: parseJson<CepEnvelope>(row.envelope_json, {} as CepEnvelope),
    spec: parseJson<CepSpec>(row.spec_json, {} as CepSpec),
    checks: validation.checks ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lockedAt: row.locked_at,
    supersedesPlanId: row.supersedes_plan_id,
    isHead,
  };
}

function getRow(id: string): EditPlanRow | undefined {
  return getDatabase().prepare("SELECT * FROM edit_plans WHERE id = ?").get(id) as EditPlanRow | undefined;
}

function requireRow(id: string): EditPlanRow {
  const row = getRow(id);
  if (!row) throw new DeliveryError("plan_not_found", `CEP 不存在：${id}`);
  return row;
}

function assertProject(projectId: string): void {
  const project = getDatabase().prepare("SELECT id FROM projects WHERE id = ?").get(projectId) as
    | { id: string }
    | undefined;
  if (!project) throw new DeliveryError("project_missing", `项目不存在：${projectId}`);
}

export function getEditPlan(id: string): EditPlanView {
  const row = requireRow(id);
  return toView(row, !supersededIds([row.id]).has(row.id));
}

export interface EditPlanPage {
  plans: EditPlanView[];
  total: number;
}

export function listEditPlans(input: {
  projectId: string;
  variantId?: string;
  limit?: number;
  offset?: number;
}): EditPlanPage {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const offset = Math.max(input.offset ?? 0, 0);
  const rows = input.variantId
    ? (getDatabase()
        .prepare(
          "SELECT * FROM edit_plans WHERE project_id = ? AND variant_id = ? ORDER BY plan_version DESC LIMIT ? OFFSET ?"
        )
        .all(input.projectId, input.variantId, limit, offset) as unknown as EditPlanRow[])
    : (getDatabase()
        .prepare(
          "SELECT * FROM edit_plans WHERE project_id = ? ORDER BY created_at DESC, plan_version DESC LIMIT ? OFFSET ?"
        )
        .all(input.projectId, limit, offset) as unknown as EditPlanRow[]);
  const totalRow = input.variantId
    ? (getDatabase()
        .prepare("SELECT COUNT(*) AS c FROM edit_plans WHERE project_id = ? AND variant_id = ?")
        .get(input.projectId, input.variantId) as { c: number })
    : (getDatabase()
        .prepare("SELECT COUNT(*) AS c FROM edit_plans WHERE project_id = ?")
        .get(input.projectId) as { c: number });
  const replaced = supersededIds(rows.map((row) => row.id));
  return { plans: rows.map((row) => toView(row, !replaced.has(row.id))), total: totalRow.c };
}

export interface CreateEditPlanInput {
  projectId: string;
  batchId?: string | null;
  variantId?: string | null;
  spec: unknown;
  createdBy: string;
  supersedesPlanId?: string | null;
  now?: string;
  /**
   * 创建期的提示（例如「片尾素材未登记，已跳过」）。落成 plan_note 检查项，
   * 而不是只在那一次调用的返回值里说一句——返回值只在对话框里出现一次，
   * 之后没人能再看到这条计划为什么少了片尾（§26.97）。
   */
  notes?: string[];
}

/**
 * L1 失败不落库（调用方拿到 spec_invalid，没有 planId 可引用）；
 * L2 失败落 rejected（保留可诊断证据，但不可交付）。
 */
export function createEditPlan(input: CreateEditPlanInput): EditPlanView {
  assertProject(input.projectId);
  const spec = parseCepSpec(input.spec);
  const now = input.now ?? new Date().toISOString();
  const expectedDurationMs = deriveExpectedDurationMs({ segments: spec.segments, outro: spec.outro });
  // 批次时长窗口只管主轨：旧版策划器按 segments 铺满的区间判 min/max（
  // `src/main/services/story-batch-planner.ts:149`），片尾是 draft-build 才挂上去的，从不参与预算（§26.17）。
  const mainDurationMs = deriveExpectedDurationMs({ segments: spec.segments, outro: null });
  const planSha = specSha256Of(spec);

  if (input.supersedesPlanId) {
    const previous = requireRow(input.supersedesPlanId);
    if (previous.project_id !== input.projectId) {
      throw new DeliveryError("spec_invalid", "supersedesPlanId 属于其他项目", { planId: input.supersedesPlanId });
    }
    // 锁定保护的是「内容不能再变」（spec_json 只增不改），不是「不能改版」。
    // 已批准的基线必须能被新版本取代，否则 v1 锁定之后这条线就断了。
    if (previous.status === "superseded") {
      throw new DeliveryError("invalid_state", "该 CEP 已被更新版本取代", { planId: input.supersedesPlanId });
    }
  }

  return inImmediateTransaction(getDatabase(), () => {
    const versionRow = getDatabase()
      .prepare(
        `SELECT COALESCE(MAX(plan_version), 0) AS v
           FROM edit_plans
          WHERE project_id = ? AND ifnull(variant_id, '') = ifnull(?, '')`
      )
      .get(input.projectId, input.variantId ?? null) as { v: number };
    const planVersion = versionRow.v + 1;
    const planId = generatePlanId();
    const envelope: CepEnvelope = {
      planId,
      planVersion,
      createdAt: now,
      createdBy: input.createdBy,
      expectedDurationMs,
      derivedFrom: {
        batchId: input.batchId ?? null,
        variantId: input.variantId ?? null,
        plannerVersion: "cep-1",
        sourceFingerprint: null,
      },
      supersedesPlanId: input.supersedesPlanId ?? null,
    };

    const document = { schemaVersion: 1 as const, envelope, spec };
    const semantics = validateSemanticsOnly(document);
    // I13：批次时长窗口是产品侧约束（用户设的 30–60s），语义校验看不到批次表，
    // 这里补一次，让"越界"在创建阶段就被记为 rejected，而不是等到执行时才发现。
    const windowCheck = batchDurationWindowCheck(input.batchId ?? null, mainDurationMs);
    const outroWindowCheck = batchOutroWindowCheck(input.batchId ?? null, mainDurationMs, expectedDurationMs, spec.outro);
    // 复用上限：旧版在策划阶段就算好了「同一开头/结尾在项目内最多用几次」，但它只管
    // 策划给出的方案；手动/导入/改版产生的方案绕过了那一道。这里按 variant_segments
    // 的事实再核一次，越界在创建阶段就记成 rejected（§26.13）。
    const reuseChecks = batchReuseChecks({
      projectId: input.projectId,
      variantId: input.variantId ?? null,
      batchId: input.batchId ?? null,
      assetIds: spec.segments.map((segment) => segment.assetId),
    });
    // 候选资格：旧版 validate-iterate 要求「候选已人工通过 + 证据可自动渲染 + 不重复使用」，
    // 那条规则管的是「哪段能进成片」，与来源无关，新版必须同样执行（§26.15）。
    const sourceChecks = variantSourceChecks({
      variantId: input.variantId ?? null,
      assetIds: spec.segments.map((segment) => segment.assetId),
    });
    const continuityCheck = sourceContinuityCheck(input.projectId, spec);
    const checks = [
      ...semantics.checks,
      ...(windowCheck ? [windowCheck] : []),
      ...reuseChecks,
      ...sourceChecks,
      ...(continuityCheck ? [continuityCheck] : []),
      ...(outroWindowCheck ? [outroWindowCheck] : []),
      ...(input.notes ?? []).map(
        (note): PlanCheck => ({ id: "plan_note", level: "L2", status: "warn", severity: "warning", message: note })
      ),
    ];
    const rejected =
      semantics.status === "rejected" ||
      windowCheck?.status === "fail" ||
      reuseChecks.some((check) => check.status === "fail") ||
      sourceChecks.some((check) => check.status === "fail");
    const status: PlanStatus = rejected ? "rejected" : "validated";

    getDatabase()
      .prepare(
        `INSERT INTO edit_plans (
           id, project_id, batch_id, variant_id, schema_version, plan_version,
           spec_sha256, spec_json, envelope_json, expected_duration_ms, status,
           validation_json, validated_at, supersedes_plan_id, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        planId,
        input.projectId,
        input.batchId ?? null,
        input.variantId ?? null,
        1,
        planVersion,
        planSha,
        JSON.stringify(spec),
        JSON.stringify(envelope),
        expectedDurationMs,
        status,
        JSON.stringify({ status: rejected ? "rejected" : "validated", checks }),
        status === "validated" ? now : null,
        input.supersedesPlanId ?? null,
        input.createdBy,
        now,
        now
      );

    if (input.supersedesPlanId) {
      getDatabase()
        .prepare("UPDATE edit_plans SET status = 'superseded', updated_at = ? WHERE id = ? AND status IN ('draft','validated','rejected','locked')")
        .run(now, input.supersedesPlanId);
    }

    return toView(requireRow(planId));
  });
}

/**
 * 批次时长窗口（I13）。批次或窗口缺失时返回 null（不凭猜测拦人）。
 * ms → s 取半开区间：视频必须 >= min*1000 且 <= max*1000。
 */
/**
 * SPEC-09 连续成片自查（旧版 `validateVariant` 的硬约束，见 `src/main/services/continuous-range.ts`）。
 *
 * 旧版所有方案都由连续生成器产出，「中间不许剪掉内容」可以硬拦；新版允许高光混剪，
 * 同一份规格在这里可能完全合法。所以这里只给**提示**：告诉用户这条方案不是连续成片、
 * 哪几段跳了内容，要不要改由他决定（§26.16）。
 *
 * 复用旧版的 `checkContinuousSegments` 而不另写一份——同一规则两处实现，迟早分叉。
 */
function sourceContinuityCheck(projectId: string, spec: CepSpec): PlanCheck | null {
  const series = loadProjectSeries(getDatabase(), projectId);
  const violations = checkContinuousSegments(
    spec.segments.map((segment) => ({
      assetId: segment.assetId,
      startMs: segment.srcInMs,
      endMs: segment.srcOutMs,
    })),
    series
  );
  if (violations.length === 0) return null;
  return {
    id: "seg_source_continuity",
    level: "L2",
    status: "warn",
    severity: "warning",
    message: `这条方案不是 SPEC-09 连续成片：${violations.slice(0, 3).join("；")}`,
    evidence: { violations: violations.slice(0, 10), total: violations.length },
  };
}
/**
 * 候选资格（旧版 `validateVariant` 的三条硬规则）。
 *
 * 1. 候选必须 `review_status === 'approved'`——未过审的片段不能进成片；
 * 2. 证据状态必须可自动渲染（`isAutoRenderEligible`），模型推断不能直接出片；
 * 3. 同一候选不得在一条方案里出现两次。
 *
 * 计划改过段时不判：改后的段可能已经换掉了那个候选，按方案的候选身份判会误伤。
 */
function variantSourceChecks(input: { variantId: string | null; assetIds: string[] }): PlanCheck[] {
  if (!input.variantId) return [];
  const rows = getDatabase()
    .prepare(
      "SELECT vs.candidate_id AS candidateId, vs.asset_id AS assetId, vs.order_index AS orderIndex, " +
        "c.review_status AS reviewStatus, c.evidence_status AS evidenceStatus " +
        "FROM variant_segments vs LEFT JOIN candidates c ON c.id = vs.candidate_id " +
        "WHERE vs.variant_id = ? ORDER BY vs.order_index ASC"
    )
    .all(input.variantId) as unknown as Array<{
    candidateId: string | null;
    assetId: string | null;
    orderIndex: number;
    reviewStatus: string | null;
    evidenceStatus: string | null;
  }>;
  if (rows.length === 0) return [];
  const variantAssetIds = rows.map((row) => String(row.assetId ?? ""));
  const edited =
    input.assetIds.length !== rows.length ||
    input.assetIds.some((assetId, index) => assetId !== variantAssetIds[index]);
  if (edited) return [];

  const checks: PlanCheck[] = [];
  const seen = new Map<string, number>();
  for (const row of rows) {
    if (!row.candidateId) continue;
    const label = `片段 ${row.orderIndex + 1}`;
    seen.set(row.candidateId, (seen.get(row.candidateId) ?? 0) + 1);
    if (row.reviewStatus !== "approved") {
      checks.push({
        id: "source_candidate_review",
        level: "L3",
        status: "fail",
        severity: "blocking",
        message: `${label}的候选尚未人工通过（${row.reviewStatus ?? "未知"}），不能进入成片`,
        evidence: { candidateId: row.candidateId, reviewStatus: row.reviewStatus },
      });
    }
    if (!isAutoRenderEligible(row.evidenceStatus ?? "")) {
      checks.push({
        id: "source_candidate_evidence",
        level: "L3",
        status: "fail",
        severity: "blocking",
        message: `${label}的候选缺少可追溯证据（${row.evidenceStatus ?? "未知"}），不能自动渲染`,
        evidence: { candidateId: row.candidateId, evidenceStatus: row.evidenceStatus },
      });
    }
  }
  const duplicated = [...seen.entries()].filter(([, count]) => count > 1);
  if (duplicated.length > 0) {
    checks.push({
      id: "source_candidate_unique",
      level: "L3",
      status: "fail",
      severity: "blocking",
      message: `同一候选被用了 ${duplicated.map(([id, count]) => `${id.slice(0, 8)}=${count}`).join("、")} 次，同一条方案里不能重复用同一个候选`,
      evidence: { duplicated: duplicated.map(([candidateId, count]) => ({ candidateId, count })) },
    });
  }
  return checks;
}
/**
 * 同一项目内「开头 / 结尾」的复用上限（旧版 `batches.max_hook_reuse` / `max_ending_reuse`）。
 *
 * 计数口径与策划器一致：按 `candidate_id` 统计项目内**所有批次**里 role 为 hook / ending 的片段——
 * 复用上限是项目级规则，按批次重置等于让每个新批次从零重来。
 *
 * 候选为空（手动改出来的段、导入的段）时给 warn 而不是 fail：没有指纹不等于违规，
 * 但必须让人知道这一项**没有核对过**。
 */
function batchReuseChecks(input: {
  projectId: string;
  variantId: string | null;
  batchId: string | null;
  assetIds: string[];
}): PlanCheck[] {
  if (!input.batchId || !input.variantId) return [];
  const batch = getDatabase()
    .prepare("SELECT max_hook_reuse AS hooks, max_ending_reuse AS endings FROM batches WHERE id = ?")
    .get(input.batchId) as { hooks: number; endings: number } | undefined;
  if (!batch) return [];
  const segments = getDatabase()
    .prepare("SELECT role, candidate_id, asset_id, order_index FROM variant_segments WHERE variant_id = ? ORDER BY order_index ASC")
    .all(input.variantId) as unknown as Array<{ role: string; candidate_id: string | null; order_index: number }>;
  if (segments.length === 0) return [];
  const hookSegment = segments.find((segment) => segment.role === "hook") ?? segments[0];
  const endingSegment = [...segments].reverse().find((segment) => segment.role === "ending") ?? segments[segments.length - 1];

  const build = (
    kind: "hook" | "ending",
    role: string,
    segment: { candidate_id: string | null },
    limit: number
  ): PlanCheck => {
    const id = kind === "hook" ? "batch_hook_reuse" : "batch_ending_reuse";
    const label = kind === "hook" ? "开头" : "结尾";
    if (!segment.candidate_id) {
      return {
        id,
        level: "L4",
        status: "warn",
        severity: "warning",
        message: `本方案的${label}没有候选指纹（手动改过？）：无法核对项目内复用上限 ${limit} 次`,
        evidence: { limit },
      };
    }
    const row = getDatabase()
      .prepare(
        `SELECT COUNT(*) AS uses FROM variants v
           JOIN variant_segments vs ON vs.variant_id = v.id
           JOIN batches b ON b.id = v.batch_id
          WHERE b.project_id = ? AND vs.role = ? AND vs.candidate_id = ?`
      )
      .get(input.projectId, role, segment.candidate_id) as { uses: number } | undefined;
    const uses = Number(row?.uses ?? 0);
    const ok = uses <= limit;
    return {
      id,
      level: "L4",
      status: ok ? "pass" : "fail",
      severity: ok ? "info" : "blocking",
      message: ok
        ? `本方案的${label}在项目内已用 ${uses}/${limit} 次，未超过上限`
        : `本方案的${label}在项目内已用 ${uses} 次，超过本批次上限 ${limit} 次；请换一个${label}候选`,
      evidence: { uses, limit, candidateId: segment.candidate_id },
    };
  };

  // 改过段的计划：复用账按「方案原始片段」记，而用户眼前这份 CEP 已经换了段。
  // 这时候计数仍可给出，但它对应的不是这一版内容——必须说出来，不能装作核过。
  const variantAssetIds = segments.map((segment) => String((segment as { asset_id?: string | null }).asset_id ?? ""));
  const edited =
    input.assetIds.length !== segments.length ||
    input.assetIds.some((assetId, index) => assetId !== variantAssetIds[index]);
  const unverified: PlanCheck[] = edited
    ? [
        {
          id: "batch_reuse_unverified",
          level: "L4",
          status: "warn",
          severity: "warning",
          message: "本计划改过片段：复用计数按方案原始片段核对，改后版本的复用次数未单独统计",
          evidence: { planSegments: input.assetIds.length, variantSegments: segments.length },
        },
      ]
    : [];

  return [
    build("hook", hookSegment.role, hookSegment, batch.hooks),
    build("ending", endingSegment.role, endingSegment, batch.endings),
    ...unverified,
  ];
}
/**
 * 含片尾的总时长越界（只提示）。
 *
 * 旧版预算不管片尾，所以「含片尾超出窗口」不该判 rejected；但它是真实存在的风险——
 * 平台侧对总时长有硬性上限时，用户需要提前知道。这里只给 warn，并说清口径差异。
 */
function batchOutroWindowCheck(
  batchId: string | null,
  mainDurationMs: number,
  expectedDurationMs: number,
  outro: CepSpec["outro"]
): PlanCheck | null {
  if (!batchId || !outro) return null;
  const row = getDatabase()
    .prepare("SELECT duration_max_sec AS hi, duration_tolerance_sec AS tol FROM batches WHERE id = ?")
    .get(batchId) as { hi: number; tol: number } | undefined;
  if (!row) return null;
  const hiMs = (row.hi + row.tol) * 1000;
  if (expectedDurationMs <= hiMs) return null;
  return {
    id: "batch_total_with_outro",
    level: "L2",
    status: "warn",
    severity: "warning",
    message: `含片尾总时长 ${expectedDurationMs}ms 超出批次窗口上限 ${hiMs}ms，但批次预算只统计主轨 ${mainDurationMs}ms（旧版口径），因此不判超预算；如平台对成片总时长有硬性上限，请注意片尾的 ${outro.durationMs}ms`,
    evidence: { expectedDurationMs, mainDurationMs, outroMs: outro.durationMs, maxMs: hiMs },
  };
}
/** 「差多少」比「超了」有用：用户要据此决定剪掉几秒或调高上限（§26.101）。 */
function windowDelta(expectedMs: number, loMs: number, hiMs: number): string {
  if (expectedMs < loMs) return `比窗口下限少 ${((loMs - expectedMs) / 1000).toFixed(1)} 秒`;
  return `超出窗口上限 ${((expectedMs - hiMs) / 1000).toFixed(1)} 秒`;
}

function batchDurationWindowCheck(batchId: string | null, expectedDurationMs: number): PlanCheck | null {
  if (!batchId) return null;
  const row = getDatabase()
    .prepare("SELECT duration_min_sec AS lo, duration_max_sec AS hi, duration_tolerance_sec AS tol FROM batches WHERE id = ?")
    .get(batchId) as { lo: number; hi: number; tol: number } | undefined;
  if (!row) return null;
  const loMs = row.lo * 1000;
  // 旧版 validate-iterate 的口径：上限之外还给 duration_tolerance_sec 的容差，下限严格（§26.8）。
  const hiMs = (row.hi + row.tol) * 1000;
  const ok = expectedDurationMs >= loMs && expectedDurationMs <= hiMs;
  return {
    id: 'batch_duration_window',
    level: 'L2',
    status: ok ? 'pass' : 'fail',
    severity: ok ? 'info' : 'blocking',
    message: ok
      ? `总时长 ${expectedDurationMs}ms 落在批次窗口 [${loMs}, ${hiMs}]ms（含 ${row.tol}s 上限容差）`
      : `总时长 ${expectedDurationMs}ms ${windowDelta(expectedDurationMs, loMs, hiMs)}（窗口 [${loMs}, ${hiMs}]ms，含 ${row.tol}s 上限容差），请回到编排里调整片段`,
    evidence: {
      expectedDurationMs,
      minMs: loMs,
      maxMs: hiMs,
      toleranceSec: row.tol,
      shortfallMs: Math.max(0, loMs - expectedDurationMs),
      excessMs: Math.max(0, expectedDurationMs - hiMs),
    },
  };
}

/** L3/L4 需要文件系统：validate 命令在素材重新导入后可以反复调用。 */
/**
 * L3/L4 需要读素材（流式哈希），因此这里是 async：主进程在等待 I/O 时必须能让出事件循环，
 * 否则导出页轮询的 IPC 会一起被冻住。
 */
export async function validateEditPlan(input: {
  editPlanId: string;
  resolver: MaterialResolver;
  now?: string;
}): Promise<EditPlanView> {
  const row = requireRow(input.editPlanId);
  if (row.status === "locked") throw new DeliveryError("locked_plan_immutable", "已锁定的 CEP 不再重新校验");
  if (row.status === "superseded") throw new DeliveryError("invalid_state", "已被取代的 CEP 不再重新校验");

  const spec = parseCepSpec(parseJson<CepSpec>(row.spec_json, {} as CepSpec));
  const envelope = parseJson<CepEnvelope>(row.envelope_json, {} as CepEnvelope);
  const document = { schemaVersion: 1 as const, envelope, spec };
  const result = await validateCepDocument(document, input.resolver);
  // 重新校验会整份替换 checks，但创建期的提示（片尾素材未登记……）说的是 spec 里的既有事实，
  // 不会因为又跑了一遍校验就变成假的 —— 不带着走，用户重校验一次就再也看不到它（§26.100）。
  const carried = parseJson<{ checks?: PlanCheck[] }>(row.validation_json, {})
    .checks?.filter((item) => item.id === "plan_note") ?? [];
  const checks: PlanCheck[] = carried.length > 0 ? [...result.checks, ...carried] : result.checks;
  const now = input.now ?? new Date().toISOString();

  const written = getDatabase()
    .prepare(
      `UPDATE edit_plans
          SET status = ?, validation_json = ?, validated_at = ?, updated_at = ?
        WHERE id = ? AND status IN ('draft','validated','rejected')`
    )
    .run(result.status, JSON.stringify({ status: result.status, checks }), now, now, row.id);
  // 读与写之间可能被 lock / supersede：写不进去就说清当前状态，不谎报「已校验」。
  if (Number(written.changes) !== 1) {
    throw new DeliveryError("invalid_state", `CEP 状态已变为 ${requireRow(row.id).status}，校验结果未写入`, {
      planId: row.id,
    });
  }

  return toView(requireRow(row.id));
}

export function lockEditPlan(input: { editPlanId: string; now?: string }): EditPlanView {
  const row = requireRow(input.editPlanId);
  if (row.status === "locked") return toView(row);
  if (row.status === "superseded") throw new DeliveryError("invalid_state", "已被取代的 CEP 不能锁定");
  if (row.status === "rejected") {
    throw new DeliveryError("invalid_state", "校验失败的 CEP 不能锁定", { checks: parseJson(row.validation_json, {}) });
  }
  const now = input.now ?? new Date().toISOString();
  const written = getDatabase()
    .prepare("UPDATE edit_plans SET status = 'locked', locked_at = ?, updated_at = ? WHERE id = ? AND status IN ('draft','validated')")
    .run(now, now, row.id);
  // 同上面一样：判完状态到真正写入之间可能被别人 supersede 掉。
  if (Number(written.changes) !== 1) {
    throw new DeliveryError("invalid_state", `CEP 状态 ${requireRow(row.id).status} 不能锁定`, { planId: row.id });
  }
  return toView(requireRow(row.id));
}

export function supersedeEditPlan(input: {
  editPlanId: string;
  spec: unknown;
  createdBy: string;
  now?: string;
}): EditPlanView {
  const previous = requireRow(input.editPlanId);
  return createEditPlan({
    projectId: previous.project_id,
    batchId: previous.batch_id,
    variantId: previous.variant_id,
    spec: input.spec,
    createdBy: input.createdBy,
    supersedesPlanId: previous.id,
    now: input.now,
  });
}

/**
 * 从既有「整组策划」结果生成 CEP（SPEC-10 §16 的入口）。
 *
 * 这一步之前完全缺失：v30 之后 CEP 是唯一编辑真相，但没有任何代码把
 * variants/variant_segments 翻译成 CEP，导出页的双交付面板永远是空列表。
 */
/** 改一版时用户能改的最小单元：段清单（素材/区间/角色/音频），其余字段沿用基线。 */
export interface ReviseSegmentInput {
  assetId: string;
  srcInMs: number;
  srcOutMs: number;
  role?: CepSegment["role"];
  audioMode?: CepSegment["audioMode"];
}

const ROLE_BY_POSITION = ["hook", "body", "ending"] as const;

/**
 * 段清单 → CEP 段：重新编号、按「同素材且首尾相接」推导 continuity。
 * continuity 不让用户手填：它是可推导事实，手填只会和素材对不上。
 */
function segmentsOfRevision(base: EditPlanView, input: ReviseSegmentInput[]): CepSegment[] {
  return input.map((segment, index) => {
    const previous = input[index - 1];
    const fallbackRole = base.spec.segments[index]?.role ?? ROLE_BY_POSITION[Math.min(index, ROLE_BY_POSITION.length - 1)];
    const continuous = Boolean(
      previous && previous.assetId === segment.assetId && previous.srcOutMs === segment.srcInMs
    );
    return {
      index,
      role: segment.role ?? fallbackRole,
      assetId: segment.assetId,
      srcInMs: segment.srcInMs,
      srcOutMs: segment.srcOutMs,
      continuity: index === 0 ? "hard_cut" : continuous ? "continuous" : "hard_cut",
      audioMode: segment.audioMode ?? "source",
      speed: 1 as const,
    };
  });
}

/**
 * 基于既有计划改一版：只换段清单，sources/style/audio/captions/delivery 全部沿用基线。
 * 新版本照常走 L1/L2（以及批次窗口 L2），不因为「是改版」而跳过校验。
 */
export function reviseEditPlan(input: {
  editPlanId: string;
  segments: ReviseSegmentInput[];
  createdBy: string;
  now?: string;
}): EditPlanView {
  const base = getEditPlan(input.editPlanId);
  if (base.status === "superseded") {
    throw new DeliveryError("invalid_state", "该计划已被更新版本取代，请基于最新版本改版", { planId: base.id });
  }
  if (input.segments.length === 0) {
    throw new DeliveryError("invalid_input", "改版至少要留一个片段", { field: "segments" });
  }
  const segments = segmentsOfRevision(base, input.segments);
  // 字幕坐标是时间线相对时间：片段一变就必须重算，否则烧录字幕会整体错位（§26.47）。
  const captions = {
    ...base.spec.captions,
    segments: captionsForPlan({
      segments,
      transcriptsByAsset: transcriptsForAssets(segments.map((segment) => segment.assetId)),
    }),
  };
  const spec = { ...base.spec, segments, captions };
  return createEditPlan({
    projectId: base.projectId,
    batchId: base.batchId,
    variantId: base.variantId,
    spec,
    createdBy: input.createdBy,
    supersedesPlanId: base.id,
    now: input.now,
    // 创建期的提示（片尾素材未登记之类）对「沿用下来的其余字段」仍然成立：
    // 改版只换段清单，old note 若不带着走，新版本就悄悄看不到这件事了（§26.98）。
    notes: base.checks.filter((item) => item.id === "plan_note").map((item) => item.message),
  });
}

/**
 * 两个版本的差异摘要（SPEC-10 §25.13）。只允许同一项目内比较：跨项目比出来的
 * 「差异」没有业务含义，且容易把别项目的素材名带进当前视图。
 */
export interface PlanChainEntry {
  planId: string;
  planVersion: number;
  status: EditPlanView["status"];
  expectedDurationMs: number;
  createdAt: string;
  supersedesPlanId: string | null;
  /** 链尾（没有后继）即是当前版本。 */
  isHead: boolean;
}

/**
 * 版本链（SPEC-10 §25.14）：从当前版本向上找到根、再向下找所有后继，按 planVersion 排序。
 * 用 UNION（去重）递归，天然对脏数据里的环安全——不会因为一次误写把 IPC 打死。
 */
export function getPlanChain(input: { editPlanId: string }): { plans: PlanChainEntry[] } {
  const db = getDatabase();
  const exists = db
    .prepare("SELECT id FROM edit_plans WHERE id = ?")
    .get(input.editPlanId) as { id: string } | undefined;
  if (!exists) {
    throw new DeliveryError("plan_not_found", `找不到编辑计划：${input.editPlanId}`, {
      editPlanId: input.editPlanId,
    });
  }
  const rows = db
    .prepare(
      [
        "WITH RECURSIVE ancestors(id) AS (",
        "  SELECT ? AS id",
        "  UNION",
        "  SELECT e.supersedes_plan_id FROM edit_plans e JOIN ancestors a ON e.id = a.id",
        "  WHERE e.supersedes_plan_id IS NOT NULL",
        "), descendants(id) AS (",
        "  SELECT ? AS id",
        "  UNION",
        "  SELECT e.id FROM edit_plans e JOIN descendants d ON e.supersedes_plan_id = d.id",
        ")",
        "SELECT id, plan_version, status, expected_duration_ms, created_at, supersedes_plan_id",
        "FROM edit_plans",
        "WHERE id IN (SELECT id FROM ancestors UNION SELECT id FROM descendants)",
        "ORDER BY plan_version ASC, created_at ASC",
      ].join(" "),
    )
    .all(input.editPlanId, input.editPlanId) as unknown as Array<{
    id: string;
    plan_version: number;
    status: EditPlanView["status"];
    expected_duration_ms: number;
    created_at: string;
    supersedes_plan_id: string | null;
  }>;

  const superseded = new Set(rows.map((row) => row.supersedes_plan_id).filter((id): id is string => Boolean(id)));
  return {
    plans: rows.map((row) => ({
      planId: row.id,
      planVersion: row.plan_version,
      status: row.status,
      expectedDurationMs: row.expected_duration_ms,
      createdAt: row.created_at,
      supersedesPlanId: row.supersedes_plan_id,
      isHead: !superseded.has(row.id),
    })),
  };
}

/**
 * 「从方案重新生成」（SPEC-10 §25.15）：丢弃当前版本上的段级改动，回到方案重新派生一版。
 * 与 reviseEditPlan 的分工：revise 保留 sources/style/audio/captions/delivery 只换段；
 * regenerate 全部重新派生，因此能吸收「方案本身变了」（改素材、改顺序、改时长）。
 */
export function regenerateEditPlanFromPlan(input: {
  editPlanId: string;
  createdBy: string;
  now?: string;
}): { plan: EditPlanView; warnings: string[] } {
  const base = getEditPlan(input.editPlanId);
  if (!base.variantId) {
    throw new DeliveryError("invalid_input", "该计划不是从方案派生的，无法从方案重生成", {
      editPlanId: base.id,
      field: "editPlanId",
    });
  }
  if (base.status === "superseded") {
    throw new DeliveryError("invalid_state", "这个版本已经被取代，请在链尾版本上重生成", {
      editPlanId: base.id,
    });
  }
  return createEditPlanFromVariant({
    variantId: base.variantId,
    createdBy: input.createdBy,
    supersedesPlanId: base.id,
    now: input.now,
  });
}

export function compareEditPlans(input: { leftPlanId: string; rightPlanId: string }): EditPlanDiff {
  const left = getEditPlan(input.leftPlanId);
  const right = getEditPlan(input.rightPlanId);
  if (left.projectId !== right.projectId) {
    throw new DeliveryError("spec_invalid", "只能比较同一个项目内的版本", {
      leftPlanId: left.id,
      rightPlanId: right.id,
    });
  }
  const spec = diffSpecs(left.spec, right.spec);
  return {
    left: {
      planId: left.id,
      planVersion: left.planVersion,
      expectedDurationMs: left.expectedDurationMs,
      specSha256: left.specSha256,
    },
    right: {
      planId: right.id,
      planVersion: right.planVersion,
      expectedDurationMs: right.expectedDurationMs,
      specSha256: right.specSha256,
    },
    ...spec,
  };
}

export function createEditPlanFromVariant(input: {
  variantId: string;
  createdBy: string;
  /** 基于某个既有版本改一版：新行 supersedes 它，旧行转 superseded（内容不动）。 */
  supersedesPlanId?: string | null;
  now?: string;
  /**
   * 把字幕升级为「烧进画面」（§25.125）。
   *
   * 只有确有字幕时才改：没有字幕还写 burned_in，等于声明了一件没发生的事，
   * 交付时会被 `mp4_subtitles_burned` 判 fail。
   */
  burnCaptions?: boolean;
}): { plan: EditPlanView; warnings: string[] } {
  const derived = buildCepSpecFromVariant(input.variantId);
  const spec =
    input.burnCaptions === true && derived.spec.captions.segments.length > 0
      ? { ...derived.spec, captions: { ...derived.spec.captions, mode: "burned_in" as const } }
      : derived.spec;
  const plan = createEditPlan({
    projectId: derived.projectId,
    batchId: derived.batchId,
    variantId: derived.variantId,
    spec,
    createdBy: input.createdBy,
    supersedesPlanId: input.supersedesPlanId ?? null,
    now: input.now,
    notes: derived.warnings,
  });
  return { plan, warnings: derived.warnings };
}

/** 一批里可以派生 CEP 的方案状态：`ready` 是 planner 落库时的值，`approved` 留给人工放行。 */
const BATCH_READY_VARIANT_STATUSES = ["ready", "approved"];
/** 已有这些状态的版本，就不必再派生一条同内容的新线。 */
const ACTIVE_PLAN_STATUSES = ["draft", "validated", "locked"];

export interface BatchPlanOutcome {
  created: EditPlanView[];
  skipped: Array<{ variantId: string; reason: "already_planned" | "variant_not_ready"; detail: string }>;
  failed: Array<{ variantId: string; code: string; message: string }>;
}

/**
 * 为一整批里每个「就绪」的方案各派生一条 CEP（SPEC-10 §25.92）。
 *
 * 三个刻意选择：
 * 1. **不整体事务**：19 条好、1 条坏时，用户要的是那 19 条落库。单条失败进 `failed`，
 *    批次继续；每条 `createEditPlan` 自己仍是原子的。
 * 2. **幂等靠跳过而非覆盖**：某方案已有 draft/validated/locked 的版本时跳过并说明原因，
 *    不新造一条同内容的线——否则批量点两次就多出 20 条没人交付的空版本。
 * 3. **失败不中断、也不静默**：错误码与消息原样带回，界面可以逐条显示「第 7 条为什么没成」。
 */
export function createEditPlansFromBatch(input: {
  batchId: string;
  createdBy: string;
  now?: string;
}): BatchPlanOutcome {
  const db = getDatabase();
  const rows = db
    .prepare("SELECT id, status, title FROM variants WHERE batch_id = ? ORDER BY created_at ASC, rowid ASC")
    .all(input.batchId) as unknown as Array<{ id: string; status: string; title: string }>;

  const outcome: BatchPlanOutcome = { created: [], skipped: [], failed: [] };
  const findActive = db.prepare(
    `SELECT id FROM edit_plans
      WHERE variant_id = ? AND status IN (${ACTIVE_PLAN_STATUSES.map(() => "?").join(", ")})
      ORDER BY plan_version DESC LIMIT 1`
  );

  for (const row of rows) {
    if (!BATCH_READY_VARIANT_STATUSES.includes(row.status)) {
      outcome.skipped.push({
        variantId: row.id,
        reason: "variant_not_ready",
        detail: `方案状态是 ${row.status}，只有 ready/approved 才批量派生`,
      });
      continue;
    }
    const existing = findActive.get(row.id, ...ACTIVE_PLAN_STATUSES) as { id: string } | undefined;
    if (existing) {
      outcome.skipped.push({
        variantId: row.id,
        reason: "already_planned",
        detail: `已有可用版本 ${existing.id}，如需改内容请在该版本上「重生成」`,
      });
      continue;
    }
    try {
      const { plan } = createEditPlanFromVariant({ variantId: row.id, createdBy: input.createdBy, now: input.now });
      outcome.created.push(plan);
    } catch (err) {
      const error = err instanceof DeliveryError ? err : null;
      outcome.failed.push({
        variantId: row.id,
        code: error?.code ?? "internal_error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return outcome;
}
