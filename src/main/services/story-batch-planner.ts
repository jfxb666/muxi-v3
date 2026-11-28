import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../database/connection";
import { computeVariantSimilarity, type VariantComposition } from "./variant-similarity";
import { validateVariant } from "./variant-validator";
import { isAutoRenderEligible } from "../ai/evidence-logic";
import { expandContinuousRange, loadProjectSeries, type RangeSegment, type SeriesAsset } from "./continuous-range";

interface StoryCandidate {
  candidate_id: string;
  asset_id: string;
  start_ms: number;
  end_ms: number;
  reason: string;
  evidence_status: string;
  candidate_review_status: string;
  event_id: string;
  episode_order: number;
  source_start_ms: number;
  event_order: number;
  event_title: string;
  event_review_status: string;
  thread_id: string;
  thread_title: string;
  thread_type: "conflict" | "emotion" | "suspense";
  thread_order: number;
  link_role: "hook" | "body" | "ending" | "supporting";
  link_confidence: string;
}

interface StoryThreadPool {
  id: string;
  title: string;
  type: string;
  hooks: StoryCandidate[];
  bodies: StoryCandidate[];
  endings: StoryCandidate[];
}

interface PlannedStoryVariant {
  thread: StoryThreadPool;
  hook: StoryCandidate;
  body: StoryCandidate[];
  ending: StoryCandidate;
  /** SPEC-09：展开后的连续片段序列（跨集时中间各集整集完整）。 */
  segments: RangeSegment[];
  totalMs: number;
  score: number;
}

export interface StoryBatchPlanResult {
  ok: boolean;
  errorSummary?: string;
  warning?: string;
  variantCount?: number;
  requestedCount?: number;
  hookReuse?: Record<string, number>;
  endingReuse?: Record<string, number>;
  hookReuseLabels?: Record<string, string>;
  endingReuseLabels?: Record<string, string>;
  hookLimit?: number;
  endingLimit?: number;
}

/** SPEC-09：方案指纹＝连续片段的"素材 + 区间"，取代旧的候选 id 串。 */
function planSignature(segments: RangeSegment[]): string {
  return segments.map((segment) => `${segment.assetId}:${segment.startMs}-${segment.endMs}`).join("|");
}

function hasTimeOverlap(a: StoryCandidate, b: StoryCandidate): boolean {
  if (a.asset_id !== b.asset_id) return false;
  return Math.min(a.end_ms, b.end_ms) - Math.max(a.start_ms, b.start_ms) > 500;
}

/** Story order inside one thread: thread position, then episode, then source timecode. */
function compareStoryOrder(a: StoryCandidate, b: StoryCandidate): number {
  if (a.thread_order !== b.thread_order) return a.thread_order - b.thread_order;
  if (a.episode_order !== b.episode_order) return a.episode_order - b.episode_order;
  return a.source_start_ms - b.source_start_ms;
}

/**
 * SPEC-09 连续成片模型：策划只选"从哪开始、到哪结束"，中间内容一律整段保留。
 *
 * 一条方案由钩子候选给出起点、结尾候选给出终点，再由 `expandContinuousRange` 展开成连续片段：
 * 首段播到该集结尾，中间各集整集，末段从该集 0 秒播到终点。不再从候选池里挑"中间几段"，
 * 因此不存在"把原片剪碎"的可能——同一集内就是一个区间，跨集则按集序连播。
 * 这取代了旧的 `followsStoryOrder` + 滑窗拼接：旧模型允许 body 用任意几段候选拼起来，
 * 正是"剧情断断续续"的来源。
 */
function combinationsForThread(
  thread: StoryThreadPool,
  minMs: number,
  maxMs: number,
  series: SeriesAsset[]
): Array<Omit<PlannedStoryVariant, "score">> {
  const plans: Array<Omit<PlannedStoryVariant, "score">> = [];
  for (const hook of thread.hooks) {
    for (const ending of thread.endings) {
      if (hook.candidate_id === ending.candidate_id) continue;
      if (hook.asset_id === ending.asset_id && ending.end_ms <= hook.start_ms) continue;
      const expanded = expandContinuousRange(
        series,
        { assetId: hook.asset_id, ms: hook.start_ms },
        { assetId: ending.asset_id, ms: ending.end_ms }
      );
      if (!expanded.ok) continue;
      if (expanded.totalMs < minMs || expanded.totalMs > maxMs) continue;
      plans.push({ thread, hook, body: [], ending, segments: expanded.segments, totalMs: expanded.totalMs });
    }
  }
  return plans;
}

function loadProjectReuseCounts(db: DatabaseSync, projectId: string): { hook: Map<string, number>; ending: Map<string, number> } {
  // Reuse limits are a project-level rule, so every earlier batch of the same project counts.
  // Scoping this by batch_id let a fresh batch restart every hook/ending counter at zero.
  const rows = db.prepare(`SELECT vs.candidate_id, vs.role, COUNT(*) AS uses
      FROM variants v
      JOIN variant_segments vs ON vs.variant_id = v.id
      JOIN batches b ON b.id = v.batch_id
      WHERE b.project_id = ? AND vs.role IN ('hook','ending')
      GROUP BY vs.candidate_id, vs.role`).all(projectId) as Array<{ candidate_id: string; role: string; uses: number }>;
  const hook = new Map<string, number>();
  const ending = new Map<string, number>();
  for (const row of rows) {
    const target = row.role === "hook" ? hook : row.role === "ending" ? ending : null;
    if (target) target.set(row.candidate_id, Number(row.uses) || 0);
  }
  return { hook, ending };
}

export function generateStoryBatchPlan(
  batchId: string,
  options: { onlyIfEmpty?: boolean; maxHookReuse?: number; maxEndingReuse?: number } = {},
  db: DatabaseSync = getDatabase()
): StoryBatchPlanResult {
  const batch = db.prepare("SELECT * FROM batches WHERE id = ?").get(batchId) as
    | { id: string; project_id: string; name: string; target_count: number; min_count: number; max_count: number; duration_min_sec: number; duration_max_sec: number; duration_tolerance_sec: number; dedupe_threshold: number; max_hook_reuse: number; max_ending_reuse: number }
    | undefined;
  if (!batch) return { ok: false, variantCount: 0, errorSummary: "批次不存在" };

  if (options.onlyIfEmpty) {
    const existing = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get(batchId) as { count: number };
    if (existing.count > 0) return { ok: false, errorSummary: `该批次已有 ${existing.count} 条方案；仅空批次工作流已取消` };
  }

  const rows = db.prepare(`SELECT
      c.id AS candidate_id, c.asset_id, c.start_ms, c.end_ms, c.reason,
      c.evidence_status, c.review_status AS candidate_review_status,
      e.id AS event_id, e.episode_order, e.source_start_ms, e.event_order, e.title AS event_title,
      e.review_status AS event_review_status,
      t.id AS thread_id, t.title AS thread_title, t.thread_type, te.order_index AS thread_order,
      l.link_role, l.confidence AS link_confidence
    FROM candidate_story_links l
    JOIN candidates c ON c.id = l.candidate_id
    JOIN story_events e ON e.id = l.event_id
    JOIN story_threads t ON t.id = l.thread_id
    JOIN story_thread_events te ON te.thread_id = t.id AND te.event_id = e.id
    WHERE l.project_id = ?
      AND l.review_status = 'human_confirmed'
      AND c.review_status = 'approved'
      AND e.review_status = 'human_confirmed'
      AND t.review_status = 'human_confirmed'
    ORDER BY t.id, te.order_index, e.episode_order, e.source_start_ms, c.start_ms`).all(batch.project_id) as unknown as StoryCandidate[];

  const eligible = rows.filter((row) => isAutoRenderEligible(row.evidence_status));
  if (eligible.length === 0) {
    return {
      ok: false,
      variantCount: 0,
      errorSummary: "没有同时通过人工确认、审核且具备可追溯证据的剧情关联高光；请先确认人物/事件/剧情线及高光关联",
    };
  }

  const pools = new Map<string, StoryThreadPool>();
  for (const row of eligible) {
    let pool = pools.get(row.thread_id);
    if (!pool) {
      pool = { id: row.thread_id, title: row.thread_title, type: row.thread_type, hooks: [], bodies: [], endings: [] };
      pools.set(row.thread_id, pool);
    }
    const target = row.link_role === "hook" ? pool.hooks : row.link_role === "body" ? pool.bodies : row.link_role === "ending" ? pool.endings : null;
    if (target && !target.some((item) => item.candidate_id === row.candidate_id)) target.push(row);
  }
  const minMs = batch.duration_min_sec * 1000;
  const maxMs = (batch.duration_max_sec + batch.duration_tolerance_sec) * 1000;
  const midpoint = (minMs + maxMs) / 2;
  // SPEC-09：中间内容由连续区间自动补齐，不再需要 body 候选池；只要有开头和结尾即可成片。
  const series = loadProjectSeries(db, batch.project_id);
  const threadPools = [...pools.values()].filter((pool) => pool.hooks.length && pool.endings.length);
  // Batch configuration wins over the planner default; neither is a scattered magic number.
  const hookLimit = options.maxHookReuse ?? batch.max_hook_reuse ?? 3;
  const endingLimit = options.maxEndingReuse ?? batch.max_ending_reuse ?? 3;
  const priorReuse = loadProjectReuseCounts(db, batch.project_id);
  const hookUse = priorReuse.hook;
  const endingUse = priorReuse.ending;
  const threadUse = new Map<string, number>();
  const accepted: PlannedStoryVariant[] = [];
  const signatures = new Set<string>();

  for (let index = 0; index < Math.min(batch.target_count, batch.max_count); index++) {
    const optionsForIndex: PlannedStoryVariant[] = [];
    for (const pool of threadPools) {
      const poolPlans = combinationsForThread(pool, minMs, maxMs, series);
      for (const plan of poolPlans) {
        if ((hookUse.get(plan.hook.candidate_id) ?? 0) >= hookLimit) continue;
        if ((endingUse.get(plan.ending.candidate_id) ?? 0) >= endingLimit) continue;
        const signature = planSignature(plan.segments);
        if (signatures.has(signature)) continue;
        const score = Math.abs(plan.totalMs - midpoint) +
          (hookUse.get(plan.hook.candidate_id) ?? 0) * 5000 +
          (endingUse.get(plan.ending.candidate_id) ?? 0) * 5000 +
          (threadUse.get(pool.id) ?? 0) * 1000;
        optionsForIndex.push({ ...plan, score });
      }
    }
    optionsForIndex.sort((a, b) => a.score - b.score);
    const chosen = optionsForIndex[0];
    if (!chosen) break;
    accepted.push(chosen);
    signatures.add(planSignature(chosen.segments));
    hookUse.set(chosen.hook.candidate_id, (hookUse.get(chosen.hook.candidate_id) ?? 0) + 1);
    endingUse.set(chosen.ending.candidate_id, (endingUse.get(chosen.ending.candidate_id) ?? 0) + 1);
    threadUse.set(chosen.thread.id, (threadUse.get(chosen.thread.id) ?? 0) + 1);
  }

  if (accepted.length < batch.min_count) {
    return {
      ok: false,
      errorSummary: `当前已人工确认的剧情线仅能组成 ${accepted.length} 条完整方案，低于批次最低数量 ${batch.min_count}；不会随机拼接或伪造开头/主体/结尾`,
      variantCount: accepted.length,
      requestedCount: batch.target_count,
    };
  }

  const createdHookUse = new Map<string, number>();
  const createdEndingUse = new Map<string, number>();
  const hookLabels = new Map<string, string>();
  const endingLabels = new Map<string, string>();
  let plansToCreate: PlannedStoryVariant[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    // Re-check only-if-empty workflows under the write lock to close the race.
    // Allocate the round number and run record in the same transaction as its variants.
    const existing = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get(batchId) as { count: number };
    if (options.onlyIfEmpty && existing.count > 0) {
      db.exec("ROLLBACK");
      return { ok: false, errorSummary: `该批次已有 ${existing.count} 条方案；仅空批次工作流已取消` };
    }
    const titleOffset = existing.count;
    const priorSegments = db.prepare(`SELECT vs.variant_id,
             COALESCE(vs.asset_id, c.asset_id) AS asset_id,
             COALESCE(vs.start_ms, c.start_ms) AS start_ms,
             COALESCE(vs.end_ms, c.end_ms) AS end_ms
      FROM variants v
      JOIN variant_segments vs ON vs.variant_id = v.id
      LEFT JOIN candidates c ON c.id = vs.candidate_id
      WHERE v.batch_id = ? ORDER BY vs.variant_id, vs.order_index`).all(batchId) as Array<{
      variant_id: string; asset_id: string | null; start_ms: number | null; end_ms: number | null;
    }>;
    const priorByVariant = new Map<string, string[]>();
    for (const row of priorSegments) {
      const pieces = priorByVariant.get(row.variant_id) ?? [];
      pieces.push(`${row.asset_id}:${row.start_ms ?? 0}-${row.end_ms ?? 0}`);
      priorByVariant.set(row.variant_id, pieces);
    }
    const priorSignatures = new Set([...priorByVariant.values()].map((pieces) => pieces.join("|")));
    plansToCreate = accepted.filter((plan) => !priorSignatures.has(planSignature(plan.segments)));
    if (plansToCreate.length < batch.min_count) throw new Error(`排除与历史策划重复的组合后，只剩 ${plansToCreate.length} 条新方案，低于最低数量 ${batch.min_count}；请补充不同高光或调整剧情关联`);
    // Re-read under the write lock so a concurrent batch in the same project cannot slip past the limit.
    const lockedReuse = loadProjectReuseCounts(db, batch.project_id);
    const nextHookUse = lockedReuse.hook;
    const nextEndingUse = lockedReuse.ending;
    for (const plan of plansToCreate) {
      const hookCount = (nextHookUse.get(plan.hook.candidate_id) ?? 0) + 1;
      const endingCount = (nextEndingUse.get(plan.ending.candidate_id) ?? 0) + 1;
      if (hookCount > hookLimit || endingCount > endingLimit) throw new Error("新一轮策划会使同一开头或结尾的累计复用超过限制；请补充不同候选片段");
      nextHookUse.set(plan.hook.candidate_id, hookCount);
      nextEndingUse.set(plan.ending.candidate_id, endingCount);
      createdHookUse.set(plan.hook.candidate_id, (createdHookUse.get(plan.hook.candidate_id) ?? 0) + 1);
      createdEndingUse.set(plan.ending.candidate_id, (createdEndingUse.get(plan.ending.candidate_id) ?? 0) + 1);
      hookLabels.set(plan.hook.candidate_id, plan.hook.event_title);
      endingLabels.set(plan.ending.candidate_id, plan.ending.event_title);
    }
    const planRunId = randomUUID();
    db.prepare("INSERT INTO variant_plan_runs (id, batch_id, planner_type) VALUES (?, ?, ?)").run(planRunId, batchId, "story-aware");
    const compositions: VariantComposition[] = [];
    const variantIds: string[] = [];
    for (const [index, plan] of plansToCreate.entries()) {
      const variantId = randomUUID();
      variantIds.push(variantId);
      // SPEC-09：首段＝钩子起点、末段（跨集才有）＝结尾、中间整集段为 body。
      // 中间整集段不属于任何高光候选，所以 candidate_id 留空、只记 asset_id + 区间。
      // 同一集内的单段方案既是开头也是结尾，按 hook 记一条。
      const lastIndex = plan.segments.length - 1;
      const segments = plan.segments.map((segment, orderIndex) => ({
        segment,
        orderIndex,
        role: orderIndex === 0 || plan.segments.length === 1 ? "hook" : orderIndex === lastIndex ? "ending" : "body",
        candidateId: orderIndex === 0 || plan.segments.length === 1
          ? plan.hook.candidate_id
          : orderIndex === lastIndex ? plan.ending.candidate_id : null,
      }));
      const synopsis = plan.segments.length === 1
        ? `${plan.hook.event_title}（连续单段）`
        : `${plan.hook.event_title} → 连续 ${plan.segments.length} 段 → ${plan.ending.event_title}`;
      db.prepare(`INSERT INTO variants
        (id, batch_id, plan_run_id, strategy_type, title, hook, synopsis, status, plan_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', 'pending_validation')`).run(
        variantId, batchId, planRunId, "story-aware", `${plan.thread.title} · ${titleOffset + index + 1}`,
        plan.hook.reason, synopsis
      );
      const insertSegment = db.prepare(
        "INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      );
      segments.forEach((entry) => insertSegment.run(
        randomUUID(), variantId, entry.candidateId, entry.segment.assetId, entry.orderIndex, entry.role,
        entry.segment.startMs, entry.segment.endMs
      ));
      compositions.push({
        id: variantId,
        segments: segments.map((entry) => ({
          // 去重比较用"候选或素材"作身份：中间整集段用素材 id，避免两方案共享整集时被判成不重叠。
          candidateId: entry.candidateId ?? `asset:${entry.segment.assetId}`,
          assetId: entry.segment.assetId,
          startMs: entry.segment.startMs,
          endMs: entry.segment.endMs,
          orderIndex: entry.orderIndex,
        })),
      });
    }
    for (let i = 0; i < compositions.length; i++) {
      for (let j = i + 1; j < compositions.length; j++) {
        if (computeVariantSimilarity(compositions[i], compositions[j], batch.dedupe_threshold).duplicate) {
          throw new Error("整组故事策划出现重复度过高的方案；请补充不同剧情线或高光素材后重试");
        }
      }
    }
    const validationResults = variantIds.map((variantId) => validateVariant(variantId, db));
    if (validationResults.some((result) => !result.ok)) throw new Error("故事策划未通过成片时长或素材边界校验，已回滚整组方案");
    const totalVariantCount = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get(batchId) as { count: number };
    db.prepare("UPDATE batches SET status = 'ready_to_render', estimated_capacity_min = ?, estimated_capacity_max = ?, estimated_reason = ?, updated_at = datetime('now') WHERE id = ?")
      .run(totalVariantCount.count, totalVariantCount.count, `基于已确认剧情线新增 ${plansToCreate.length}/${batch.target_count} 条方案；开头/结尾累计最多复用 ${hookLimit} 次`, batchId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return {
    ok: true,
    variantCount: plansToCreate.length,
    requestedCount: batch.target_count,
    warning: plansToCreate.length < batch.target_count ? `仅新增 ${plansToCreate.length}/${batch.target_count} 条；重复组合已排除，素材和已确认剧情线不足时不会随机补齐` : undefined,
    hookReuse: Object.fromEntries(createdHookUse),
    endingReuse: Object.fromEntries(createdEndingUse),
    hookReuseLabels: Object.fromEntries(hookLabels),
    endingReuseLabels: Object.fromEntries(endingLabels),
    hookLimit,
    endingLimit,
  };
}
