import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../database/connection";
import { computeVariantSimilarity, type VariantComposition } from "./variant-similarity";
import { isAutoRenderEligible } from "../ai/evidence-logic";
import { evaluateQualityGate, normalizeQualityThreshold, type QualityGateResult, type QualityThreshold } from "./planning-quality-gate";

/** SPEC-05：把"好不好看"拆成可量化的四个维度，全部由已有数据推导，不依赖模型打分。 */
export interface QualityMetrics {
  variantId: string;
  /** 开场 3 秒是否落在带证据的候选上（1/0）。 */
  hookEvidence: number;
  /** 结尾是否引用了剧情线标记为 suspense 的候选（1/0）。 */
  endingSuspense: number;
  /** 与同批其他成片的最大相似度（0~1）。 */
  maxSimilarity: number;
  /** 单位分钟内的片段切换次数，作为信息密度代理。 */
  densityPerMinute: number;
  durationMs: number;
}

export interface QualityBaseline {
  generatedAt: string;
  batchId: string;
  variantCount: number;
  metrics: QualityMetrics[];
  averages: {
    hookEvidence: number;
    endingSuspense: number;
    maxSimilarity: number;
    densityPerMinute: number;
  };
}

interface QualityRow {
  variant_id: string;
  start_ms: number;
  end_ms: number;
  role: string;
  candidate_id: string;
  evidence_status: string;
  thread_type: string | null;
  /** 结尾候选（variants.ending_candidate_id，缺省时回退到本行候选）是否属于悬念线程。 */
  ending_thread_type: string | null;
  asset_id: string;
}

const THREE_SECONDS_MS = 3_000;

function compositionFrom(rows: QualityRow[]): VariantComposition {
  return {
    id: "",
    segments: rows.map((row, index) => ({
      candidateId: row.candidate_id,
      assetId: row.asset_id,
      startMs: row.start_ms,
      endMs: row.end_ms,
      orderIndex: index,
    })),
  };
}

/**
 * 逐条计算质量指标。纯数据推导：证据、剧情线与时间码都取自现有表，
 * 不调用模型，不写数据库，因此可以在任何批次上重复运行对比。
 */
export function computeQualityMetrics(
  variantId: string,
  rows: QualityRow[],
  peers: Array<{ id: string; rows: QualityRow[] }>
): QualityMetrics {
  const durationMs = rows.reduce((sum, row) => sum + Math.max(0, row.end_ms - row.start_ms), 0);
  const first = rows[0];
  const last = rows[rows.length - 1];
  // 与渲染门禁同一口径：只有像 `inferred` 这种"模型推断"才不算证据。
  // 早先这里只排除 "none"，导致 inferred 也算 1，门槛里的"证据地板"等于形同虚设。
  const hookEvidence = first && isAutoRenderEligible(first.evidence_status) ? 1 : 0;
  // 单集方案在 variant_segments 里只有一段（按 hook 记），结尾身份只能从 variants.ending_candidate_id 读；
  // 读不到时退回"末段候选"，与旧数据的行为保持一致。
  const endingSuspense = last && last.ending_thread_type === "suspense" ? 1 : 0;

  const self = compositionFrom(rows);
  const maxSimilarity = peers.reduce((max, peer) => {
    if (peer.id === variantId) return max;
    const other = compositionFrom(peer.rows);
    return Math.max(max, computeVariantSimilarity(self, other).score);
  }, 0);

  const densityPerMinute = durationMs > 0
    ? Math.round((rows.length / (durationMs / 60_000)) * 100) / 100
    : 0;

  return {
    variantId,
    hookEvidence,
    endingSuspense,
    maxSimilarity: Math.round(maxSimilarity * 1000) / 1000,
    densityPerMinute,
    durationMs,
  };
}

/** 从真实数据库读取整批方案，产出可对比的基线分布。 */
export function buildQualityBaseline(batchId: string, db: DatabaseSync = getDatabase()): QualityBaseline {
  const rows = db.prepare(
    `SELECT v.id AS variant_id,
            COALESCE(vs.start_ms, c.start_ms) AS start_ms,
            COALESCE(vs.end_ms, c.end_ms) AS end_ms,
            COALESCE(vs.role, 'body') AS role,
            COALESCE(c.id, '') AS candidate_id,
            COALESCE(c.evidence_status, 'continuous') AS evidence_status,
            (SELECT t.thread_type FROM candidate_story_links csl
             JOIN story_threads t ON t.id = csl.thread_id
             WHERE csl.candidate_id = c.id AND t.thread_type = 'suspense' LIMIT 1) AS thread_type,
            (SELECT t.thread_type FROM candidate_story_links csl
             JOIN story_threads t ON t.id = csl.thread_id
             WHERE csl.candidate_id = COALESCE(v.ending_candidate_id, c.id)
               AND t.thread_type = 'suspense' LIMIT 1) AS ending_thread_type,
            COALESCE(vs.asset_id, c.asset_id) AS asset_id
     FROM variants v
     JOIN variant_segments vs ON vs.variant_id = v.id
     LEFT JOIN candidates c ON c.id = vs.candidate_id
     WHERE v.batch_id = ?
     ORDER BY v.id, vs.order_index`
  ).all(batchId) as unknown as QualityRow[];

  const grouped = new Map<string, QualityRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.variant_id) ?? [];
    list.push(row);
    grouped.set(row.variant_id, list);
  }

  const peers = [...grouped.entries()].map(([id, variantRows]) => ({ id, rows: variantRows }));
  const metrics = peers.map((peer) => computeQualityMetrics(peer.id, peer.rows, peers));
  const count = metrics.length || 1;
  const average = (pick: (metric: QualityMetrics) => number) =>
    Math.round((metrics.reduce((sum, metric) => sum + pick(metric), 0) / count) * 1000) / 1000;

  return {
    generatedAt: new Date().toISOString(),
    batchId,
    variantCount: metrics.length,
    metrics,
    averages: {
      hookEvidence: average((metric) => metric.hookEvidence),
      endingSuspense: average((metric) => metric.endingSuspense),
      maxSimilarity: average((metric) => metric.maxSimilarity),
      densityPerMinute: average((metric) => metric.densityPerMinute),
    },
  };
}

export interface BatchQualityReport {
  baseline: QualityBaseline;
  threshold: QualityThreshold;
  /** 用当前数据重算的门槛结论（可以随时间变化，因为素材会变）。 */
  gate: QualityGateResult;
  /** 策划当时写下的快照；空对象表示这一批还没跑过带门槛的策划。 */
  stored: Record<string, unknown>;
}

/**
 * 一批方案"能表达哪些质量维度"。只有 `endingSuspense` 会缺席，而且有两个各自独立的原因：
 * 1. 项目还没有已确认的悬念剧情线 —— 指标恒为 0，怎么改也满足不了；
 * 2. 这批方案没记录结尾身份（常规策划不产出结尾候选）—— 测出来的 0 是"没测"，不是"不合格"。
 * 两者任一成立，这条规则就跳过而不是判失败，否则用户会看到永远修不掉的红灯。
 */
export function detectQualityCapabilities(
  batchId: string,
  db: DatabaseSync = getDatabase()
): { suspenseTracking: boolean } {
  const row = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM variants v WHERE v.batch_id = ? AND v.ending_candidate_id IS NOT NULL) AS tracked_endings,
       (SELECT COUNT(*) FROM story_threads t JOIN batches b ON b.project_id = t.project_id
         WHERE b.id = ? AND t.thread_type = 'suspense' AND t.review_status = 'human_confirmed') AS suspense_threads`
  ).get(batchId, batchId) as { tracked_endings: number; suspense_threads: number } | undefined;
  return { suspenseTracking: (row?.tracked_endings ?? 0) > 0 && (row?.suspense_threads ?? 0) > 0 };
}

/**
 * "现在怎么样"与"当时判过没有"要分开看：
 * - gate 用当前数据重算，用户改了素材后能立刻看到变化；
 * - stored 是策划落地那一刻的结论，不会被后来的改动覆盖。
 * 两者都给出来，界面才能诚实说明"这条方案当初是达标的，但现在不达了"。
 */
export function buildBatchQualityReport(batchId: string, db: DatabaseSync = getDatabase()): BatchQualityReport {
  const batch = db.prepare("SELECT quality_threshold, quality_report FROM batches WHERE id = ?").get(batchId) as
    | { quality_threshold: string | null; quality_report: string | null }
    | undefined;
  const baseline = buildQualityBaseline(batchId, db);
  const threshold = normalizeQualityThreshold(batch?.quality_threshold);
  let stored: Record<string, unknown> = {};
  if (batch?.quality_report) {
    try {
      const parsed = JSON.parse(batch.quality_report);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>;
    } catch {
      stored = {};
    }
  }
  return { baseline, threshold, gate: evaluateQualityGate(baseline, threshold, detectQualityCapabilities(batchId, db)), stored };
}
