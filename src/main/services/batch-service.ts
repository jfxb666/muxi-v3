import { getDatabase } from "../database/connection";
import { randomUUID } from "node:crypto";
import { getAssetById } from "./asset-service";
import { touchProject } from "./project-service";
import { isAutoRenderEligible } from "../ai/evidence-logic";
import { computeVariantSimilarity, type VariantComposition } from "./variant-similarity";
import { validateVariant } from "./variant-validator";
import { expandToDuration, loadProjectSeries, type SeriesAsset } from "./continuous-range";
import { getBatchBudgetStatus, normalizeApiBudget } from "./budget-service";
import { buildQualityBaseline, detectQualityCapabilities } from "./planning-quality-service";
import { describeQualityGate, evaluateQualityGate, qualityGateNextStep, type QualityGateResult } from "./planning-quality-gate";

export interface CreateBatchInput {
  projectId: string;
  name?: string;
  targetCount: number;
  minCount: number;
  maxCount: number;
  durationMinSec: number;
  durationMaxSec: number;
  durationToleranceSec?: number;
  maxHookReuse?: number;
  maxEndingReuse?: number;
  qualityThreshold: string;
  dedupeThreshold: number;
  strategy: string;
  platform?: string;
  aspectRatio?: string;
  apiBudgetUsd?: number | null;
  renderPreset?: { width?: number; height?: number; fps?: number; crf?: number; preset?: string };
}

const PLATFORMS = new Set(["generic", "douyin", "kuaishou", "wechat_channels", "xiaohongshu", "youtube_shorts"]);
const ASPECT_RATIOS = new Set(["original", "9:16", "16:9", "1:1", "4:5"]);

export function createBatch(input: CreateBatchInput) {
  const db = getDatabase();
  if (input.minCount > input.targetCount) throw new Error("minCount 不能大于 targetCount");
  if (input.targetCount > input.maxCount) throw new Error("targetCount 不能大于 maxCount");
  if (!Number.isInteger(input.durationMinSec) || input.durationMinSec < 5) throw new Error("时长下限必须是不小于 5 秒的整数");
  if (!Number.isInteger(input.durationMaxSec) || input.durationMaxSec > 900) throw new Error("时长上限不能超过 900 秒");
  if (![input.minCount, input.targetCount, input.maxCount].every((count) => Number.isInteger(count) && count >= 1 && count <= 100)) {
    throw new Error("条数必须是 1-100 之间的整数");
  }
  if (input.durationMinSec >= input.durationMaxSec) throw new Error("时长下限必须小于上限");
  const durationToleranceSec = input.durationToleranceSec ?? 30;
  if (!Number.isInteger(durationToleranceSec) || durationToleranceSec < 0 || durationToleranceSec > 600) {
    throw new Error("时长超出容忍值必须是 0-600 秒之间的整数");
  }
  const maxHookReuse = input.maxHookReuse ?? 3;
  const maxEndingReuse = input.maxEndingReuse ?? 3;
  if (![maxHookReuse, maxEndingReuse].every((limit) => Number.isInteger(limit) && limit >= 1 && limit <= 20)) {
    throw new Error("开头/结尾复用上限必须是 1-20 之间的整数");
  }
  if (input.dedupeThreshold < 0 || input.dedupeThreshold > 1) throw new Error("去重阈值必须在 0-1 之间");
  const platform = input.platform || "generic";
  const aspectRatio = input.aspectRatio || "original";
  if (!PLATFORMS.has(platform)) throw new Error(`不支持的平台: ${platform}`);
  if (!ASPECT_RATIOS.has(aspectRatio)) throw new Error(`不支持的画幅: ${aspectRatio}`);
  const apiBudgetUsd = normalizeApiBudget(input.apiBudgetUsd);

  const id = randomUUID();
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, max_hook_reuse, max_ending_reuse, quality_threshold, dedupe_threshold, strategy, api_budget_usd, status, platform, aspect_ratio, render_preset)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planning', ?, ?, ?)`
  ).run(
    id, input.projectId, input.name?.trim() || "", input.targetCount, input.minCount, input.maxCount,
    input.durationMinSec, input.durationMaxSec, durationToleranceSec, maxHookReuse, maxEndingReuse,
    input.qualityThreshold, input.dedupeThreshold, input.strategy,
    apiBudgetUsd, platform, aspectRatio, JSON.stringify(input.renderPreset || {})
  );
  touchProject(input.projectId);
  const created = getBatchById(id);
  if (!created) throw new Error("批次创建后读取失败");
  return { ...created, budget: getBatchBudgetStatus(id) };
}

export function getBatchById(id: string) {
  const db = getDatabase();
  return db.prepare("SELECT * FROM batches WHERE id = ?").get(id) as
    | {
        id: string; project_id: string; name: string; target_count: number; min_count: number; max_count: number;
        duration_min_sec: number; duration_max_sec: number; duration_tolerance_sec: number; quality_threshold: string; dedupe_threshold: number;
        max_hook_reuse: number; max_ending_reuse: number;
        strategy: string; status: string; estimated_capacity_min: number | null; estimated_capacity_max: number | null;
        estimated_reason: string | null; platform: string; aspect_ratio: string; render_preset: string;
        api_budget_usd: number | null;
        created_at: string; updated_at: string;
      }
    | undefined;
}

export function listBatches(projectId: string) {
  const db = getDatabase();
  const rows = db.prepare("SELECT * FROM batches WHERE project_id = ? ORDER BY created_at DESC").all(projectId) as unknown as NonNullable<ReturnType<typeof getBatchById>>[];
  return rows.map((row) => ({ ...row, budget: getBatchBudgetStatus(row.id) }));
}

export function updateBatchBudget(batchId: string, apiBudgetUsd: unknown) {
  const db = getDatabase();
  const batch = getBatchById(batchId);
  if (!batch) throw new Error("批次不存在");
  const budget = normalizeApiBudget(apiBudgetUsd);
  db.prepare(
    "UPDATE batches SET api_budget_usd = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(budget, batchId);
  touchProject(batch.project_id);
  const updated = getBatchById(batchId);
  if (!updated) throw new Error("批次更新后读取失败");
  return { ...updated, budget: getBatchBudgetStatus(batchId) };
}

export function estimateCapacity(projectId: string, durationMinSec: number, durationMaxSec: number) {
  const db = getDatabase();
  const approvedCandidates = db.prepare(
    "SELECT id, start_ms, end_ms, evidence_status FROM candidates WHERE project_id = ? AND review_status = 'approved'"
  ).all(projectId) as Array<{ id: string; start_ms: number; end_ms: number; evidence_status: string }>;

  const evidenceEligible = approvedCandidates.filter((c) => isAutoRenderEligible(c.evidence_status));
  const excludedNoEvidence = approvedCandidates.length - evidenceEligible.length;

  const inRange = evidenceEligible.filter((c) => {
    const durSec = (c.end_ms - c.start_ms) / 1000;
    return durSec >= durationMinSec * 0.8 && durSec <= durationMaxSec * 1.5;
  });

  const assumptions: string[] = [];
  if (approvedCandidates.length === 0) {
    assumptions.push("暂无已审核通过的高光候选，请先在高光审核中通过至少 1 条");
  }
  if (excludedNoEvidence > 0) {
    assumptions.push(`${excludedNoEvidence} 条候选缺少可追溯场景证据，已从自动批量产能中排除，可在高光审核中人工核实`);
  }
  const usableCount = inRange.length;
  if (evidenceEligible.length > 0 && usableCount === 0) {
    assumptions.push(`有 ${approvedCandidates.length} 条候选但均不满足时长范围 ${durationMinSec}-${durationMaxSec}s`);
  }

  const minCapacity = Math.max(0, Math.floor(usableCount * 0.5));
  const maxCapacity = usableCount;

  return {
    candidateCount: approvedCandidates.length,
    evidenceEligibleCount: evidenceEligible.length,
    excludedNoEvidence,
    usableCount,
    minCapacity,
    maxCapacity,
    assumptions,
    isFirstEstimate: true,
  };
}

const STRATEGY_OPENERS: Record<string, (index: number) => string> = {
  "强钩子开场": (i) => `第 ${i + 1} 条：先呈现冲突/惊讶瞬间，再补前因`,
  "悬念递进": (i) => `第 ${i + 1} 条：逐层揭示线索，结尾留悬念`,
  "反转揭示": (i) => `第 ${i + 1} 条：先建立预期，再展示反转证据`,
  "情绪爆发": (i) => `第 ${i + 1} 条：围绕情绪峰值构建完整弧线`,
  "关键台词": (i) => `第 ${i + 1} 条：以高信息密度台词做结构锚点`,
  "结果先行": (i) => `第 ${i + 1} 条：先展示结果，再回溯过程`,
};

export interface GeneratePlanResult {
  ok: boolean;
  errorSummary?: string;
  variantCount?: number;
  dedupeMerged?: number;
  excludedNoEvidence?: number;
  /** SPEC-05 质量闭环：常规策划同样按批次门槛判定一次，与剧情线策划同一口径。 */
  quality?: {
    threshold: string;
    passed: boolean;
    averages: { hookEvidence: number; endingSuspense: number; maxSimilarity: number; densityPerMinute: number };
    failures: Array<{ metric: string; actual: number; required: number; message: string }>;
    nextStep: string | null;
    summary: string;
  };
}

interface UsableCandidate {
  id: string;
  asset_id: string;
  start_ms: number;
  end_ms: number;
  reason: string;
  confidence: string;
  evidence_status: string;
}

interface PlannedSegment {
  candidate?: UsableCandidate;
  /** SPEC-09 连续模型：片段以素材 + 区间为准，候选只在首尾段存在。 */
  assetId?: string;
  startMs: number;
  endMs: number;
  role: string;
}

function buildComposition(
  seed: number,
  usable: UsableCandidate[],
  batch: { duration_min_sec: number; duration_max_sec: number; duration_tolerance_sec?: number; strategy: string },
  series: SeriesAsset[]
): { strategyName: string; segments: PlannedSegment[]; title: string; hook: string; synopsis: string } | null {
  const strategyNames = Object.keys(STRATEGY_OPENERS);
  const strategyName = batch.strategy === "auto" ? strategyNames[seed % strategyNames.length] : batch.strategy;
  const anchor = usable[seed % usable.length];

  const minMs = batch.duration_min_sec * 1000;
  const maxMs = (batch.duration_max_sec + (batch.duration_tolerance_sec ?? 30)) * 1000;
  const span = Math.max(0, maxMs - minMs);
  const desiredMs = Math.round(minMs + ((seed % 5) / 4) * span);

  // SPEC-09：中间一律不剪。高光候选只用来决定"从哪一秒开始"，之后按集序连续铺到目标时长。
  const lateWindow = strategyName === "结果先行" || strategyName === "反转揭示";
  const anchorSpan = Math.max(0, anchor.end_ms - anchor.start_ms);
  const startMs = lateWindow
    ? Math.max(anchor.start_ms, anchor.end_ms - Math.min(anchorSpan, Math.round(desiredMs * 0.35)))
    : anchor.start_ms;

  const expanded = expandToDuration(series, { assetId: anchor.asset_id, ms: startMs }, desiredMs);
  if (!expanded.ok) return null;
  if (expanded.totalMs < minMs || expanded.totalMs > maxMs) return null;

  const segments: PlannedSegment[] = expanded.segments.map((segment, index) => ({
    candidate: index === 0 ? anchor : undefined,
    assetId: segment.assetId,
    startMs: segment.startMs,
    endMs: segment.endMs,
    role: index === 0 ? "hook" : "body",
  }));

  return {
    strategyName,
    segments,
    title: "",
    hook: STRATEGY_OPENERS[strategyName]?.(seed) || strategyName,
    synopsis: `${(startMs / 1000).toFixed(1)}s 起连续 ${(expanded.totalMs / 1000).toFixed(1)}s（${segments.length} 段，中间不剪）`,
  };
}

export function generateBatchPlan(batchId: string, options: { onlyIfEmpty?: boolean } = {}): GeneratePlanResult {
  const db = getDatabase();
  const batch = getBatchById(batchId);
  if (!batch) return { ok: false, errorSummary: "批次不存在" };

  const approvedCandidates = db.prepare(
    "SELECT * FROM candidates WHERE project_id = ? AND review_status = 'approved' ORDER BY start_ms ASC"
  ).all(batch.project_id) as unknown as UsableCandidate[];

  if (approvedCandidates.length === 0) {
    return { ok: false, errorSummary: "没有已审核通过的高光候选，无法生成方案" };
  }

  const evidenceEligible = approvedCandidates.filter((c) => isAutoRenderEligible(c.evidence_status));
  const excludedNoEvidence = approvedCandidates.length - evidenceEligible.length;
  if (evidenceEligible.length === 0) {
    return {
      ok: false,
      errorSummary: `${approvedCandidates.length} 条已通过候选均缺少可追溯场景证据，已阻止自动组合；请在高光审核中逐条人工核实或重新分析`,
      excludedNoEvidence,
    };
  }

  const usable = evidenceEligible.filter((c) => {
    const durSec = (c.end_ms - c.start_ms) / 1000;
    return durSec >= 3 && durSec <= batch.duration_max_sec * 1.5;
  });
  if (usable.length === 0) {
    return { ok: false, errorSummary: `候选片段过短或超出可用范围（批次 ${batch.duration_min_sec}-${batch.duration_max_sec}s）` };
  }

  // SPEC-09：连续模型需要按集序铺开，先把项目素材序列读一次。
  const series = loadProjectSeries(db, batch.project_id);
  if (series.length === 0) {
    return { ok: false, errorSummary: "项目没有可用素材，无法按连续模型生成方案" };
  }

  // C-05：新一轮策划只追加新方案；已有方案及其版本快照不得因重新策划而被删除。
  let qualityGate: QualityGateResult | null = null;
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get(batchId) as { count: number };
    if (options.onlyIfEmpty && existing.count > 0) throw new Error("该批次已存在方案，工作流不会覆盖已有编排");
    const titleOffset = existing.count;
    const priorRows = db.prepare(`SELECT v.id AS variant_id, COALESCE(vs.candidate_id, '') AS candidate_id,
        COALESCE(vs.asset_id, c.asset_id) AS asset_id,
        COALESCE(vs.start_ms, c.start_ms) AS start_ms, COALESCE(vs.end_ms, c.end_ms) AS end_ms, vs.order_index
      FROM variants v JOIN variant_segments vs ON vs.variant_id = v.id
      LEFT JOIN candidates c ON c.id = vs.candidate_id
      WHERE v.batch_id = ? ORDER BY v.id, vs.order_index`).all(batchId) as Array<{
        variant_id: string; candidate_id: string; asset_id: string; start_ms: number; end_ms: number; order_index: number;
      }>;
    const priorByVariant = new Map<string, VariantComposition>();
    for (const row of priorRows) {
      const composition = priorByVariant.get(row.variant_id) ?? { id: row.variant_id, segments: [] };
      composition.segments.push({
        // 连续模型下中间整集段没有候选，去重键统一用 asset:<id>，与新建方案保持同一套身份。
        candidateId: row.candidate_id || `asset:${row.asset_id ?? ""}`,
        assetId: row.asset_id,
        startMs: row.start_ms,
        endMs: row.end_ms,
        orderIndex: row.order_index,
      });
      priorByVariant.set(row.variant_id, composition);
    }
    const priorCompositions = [...priorByVariant.values()];
    const planRunId = randomUUID();
    db.prepare("INSERT INTO variant_plan_runs (id, batch_id, planner_type) VALUES (?, ?, ?)").run(planRunId, batchId, "standard");

    const targetCount = Math.min(batch.target_count, batch.max_count);
    const accepted: VariantComposition[] = [];
    let variantCount = 0;
    let dedupeMerged = 0;

    for (let i = 0; i < targetCount; i++) {
      let created = false;
      const attempts = Math.max(6, usable.length * 4);
      for (let attempt = 0; attempt < attempts; attempt++) {
        const seed = i + attempt * Math.max(1, usable.length);
        const plan = buildComposition(seed, usable, batch, series);
        if (!plan) continue;

        const composition: VariantComposition = {
          id: "",
          segments: plan.segments.map((segment, index) => ({
            candidateId: segment.candidate?.id ?? `asset:${segment.assetId ?? ""}`,
            assetId: segment.assetId ?? segment.candidate?.asset_id ?? "",
            startMs: segment.startMs,
            endMs: segment.endMs,
            orderIndex: index,
          })),
        };

        const duplicate = priorCompositions.some(
          (item) => computeVariantSimilarity(item, composition, batch.dedupe_threshold).duplicate
        ) || accepted.some(
          (item) => computeVariantSimilarity(item, composition, batch.dedupe_threshold).duplicate
        );
        if (duplicate) continue;

        const variantId = randomUUID();
        db.prepare(
          "INSERT INTO variants (id, batch_id, plan_run_id, strategy_type, title, hook, synopsis, status, plan_status, ending_candidate_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', 'pending_validation', ?)"
        ).run(
          variantId,
          batchId,
          planRunId,
          plan.strategyName,
          `${batch.name || "批次"}#${titleOffset + variantCount + 1}`,
          plan.hook,
          plan.synopsis,
          // 常规策划只从高光候选选开头，不产出结尾候选；留空表示"这批没有结尾身份可评估"。
          plan.segments.find((segment) => segment.role === "ending")?.candidate?.id ?? null
        );
        const insertSegment = db.prepare(
          "INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        );
        plan.segments.forEach((segment, index) => {
          insertSegment.run(randomUUID(), variantId, segment.candidate?.id ?? null, segment.assetId ?? segment.candidate?.asset_id ?? null, index, segment.role, segment.startMs, segment.endMs);
        });
        composition.id = variantId;
        accepted.push(composition);
        variantCount++;
        created = true;
        break;
      }

      if (!created) dedupeMerged++;
    }

    const variantIds = accepted.map((item) => item.id);
    const validationResults = variantIds.map((variantId) => validateVariant(variantId));
    const invalidResults = validationResults.filter((result) => !result.ok);
    if (invalidResults.length > 0) {
      const details = invalidResults.flatMap((result) => result.errors).slice(0, 5).join("；");
      throw new Error(`新方案未通过成片校验，已回滚本轮生成：${details}`);
    }

    const totalVariantCount = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get(batchId) as { count: number };
    // SPEC-05：与剧情线策划共用同一道门槛，避免两条策划路径对同一份配置给出不同结论。
    const baseline = buildQualityBaseline(batchId, db);
    qualityGate = evaluateQualityGate(baseline, batch.quality_threshold, detectQualityCapabilities(batchId, db));
    db.prepare(
      "UPDATE batches SET status = ?, estimated_capacity_min = ?, estimated_capacity_max = ?, estimated_reason = ?, quality_report = ?, updated_at = datetime('now') WHERE id = ? AND status NOT IN ('rendered','archived')"
    ).run(
      qualityGate.passed ? "ready_to_render" : "quality_below_threshold",
      Math.max(0, Math.floor(totalVariantCount.count * 0.8)),
      totalVariantCount.count,
      `可用候选 ${usable.length} 条；生成 ${variantCount} 条差异方案；因相似度过高跳过 ${dedupeMerged} 条；排除无证据候选 ${excludedNoEvidence} 条；${describeQualityGate(qualityGate)}`,
      JSON.stringify({
        generatedAt: baseline.generatedAt,
        threshold: qualityGate.threshold,
        passed: qualityGate.passed,
        rules: qualityGate.rules,
        averages: baseline.averages,
        failures: qualityGate.failures,
        nextStep: qualityGateNextStep(qualityGate),
        variantCount: baseline.variantCount,
      }),
      batchId
    );

    if (variantCount === 0) {
      // C-05：零结果时回滚整个事务——旧方案与批次状态保持事务前原样，不清空历史方案。
      db.exec("ROLLBACK");
      return {
        ok: false,
        errorSummary: `可用候选不足或组合相似度过高（${batch.dedupe_threshold}），未生成可渲染方案；请补充候选或放宽时长条件`,
        variantCount: 0,
        dedupeMerged,
        excludedNoEvidence,
      };
    }
    db.exec("COMMIT");
    return {
      ok: true,
      variantCount,
      dedupeMerged,
      excludedNoEvidence,
      quality: qualityGate
        ? {
            threshold: qualityGate.threshold,
            passed: qualityGate.passed,
            averages: qualityGate.averages,
            failures: qualityGate.failures,
            nextStep: qualityGateNextStep(qualityGate),
            summary: describeQualityGate(qualityGate),
          }
        : undefined,
    };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function listVariants(batchId: string) {
  const db = getDatabase();
  return db.prepare(
    `SELECT v.*, r.planner_type AS planner_type, r.created_at AS plan_run_created_at,
            (SELECT count(*) FROM variant_segments vs WHERE vs.variant_id = v.id) AS segment_count,
            (SELECT COALESCE(SUM(COALESCE(vs.end_ms, c.end_ms) - COALESCE(vs.start_ms, c.start_ms)), 0)
               FROM variant_segments vs LEFT JOIN candidates c ON c.id = vs.candidate_id
              WHERE vs.variant_id = v.id) AS total_duration_ms
       FROM variants v LEFT JOIN variant_plan_runs r ON r.id = v.plan_run_id
      WHERE v.batch_id = ? ORDER BY COALESCE(r.created_at, v.created_at) ASC, v.created_at ASC`
  ).all(batchId) as unknown as Array<{
    id: string; batch_id: string; plan_run_id: string | null; planner_type: string | null;
    plan_run_created_at: string | null; strategy_type: string; title: string; hook: string; synopsis: string;
    status: string; plan_status: string; segment_count: number; total_duration_ms: number;
    created_at: string; updated_at: string;
  }>;
}

export function listVariantSegments(variantId: string) {
  const db = getDatabase();
  return db.prepare(
    `SELECT vs.id, vs.variant_id, COALESCE(vs.candidate_id, '') AS candidate_id,
            COALESCE(vs.asset_id, c.asset_id) AS asset_id,
            vs.order_index, vs.role,
            COALESCE(vs.start_ms, c.start_ms) AS effective_start_ms,
            COALESCE(vs.end_ms, c.end_ms) AS effective_end_ms,
            COALESCE(vs.start_ms, c.start_ms) AS start_ms,
            COALESCE(vs.end_ms, c.end_ms) AS end_ms,
            c.reason, c.evidence_status, c.review_status
       FROM variant_segments vs LEFT JOIN candidates c ON c.id = vs.candidate_id
      WHERE vs.variant_id = ? ORDER BY vs.order_index ASC`
  ).all(variantId) as unknown as Array<{
    id: string; variant_id: string; candidate_id: string; order_index: number; role: string;
    start_ms: number; end_ms: number; effective_start_ms: number; effective_end_ms: number;
    asset_id: string; reason: string; evidence_status: string;
  }>;
}
