import { getDatabase } from "../database/connection";
import type { DatabaseSync } from "node:sqlite";
import { isAutoRenderEligible } from "../ai/evidence-logic";
import { checkContinuousSegments, loadProjectSeries } from "./continuous-range";
import { findDuplicatePairs, type VariantComposition } from "./variant-similarity";

export interface ValidatedSegment {
  candidateId: string;
  assetId: string;
  assetPath: string;
  startMs: number;
  endMs: number;
  orderIndex: number;
  role: string;
  evidenceStatus: string;
  reviewStatus: string;
}

export interface VariantValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  totalDurationMs: number;
  segmentCount: number;
  segments: ValidatedSegment[];
}

export function loadVariantComposition(variantId: string): VariantComposition | null {
  const db = getDatabase();
  const rows = db.prepare(
    `SELECT COALESCE(c.id, '') AS candidate_id, COALESCE(vs.asset_id, c.asset_id) AS asset_id, vs.order_index,
            COALESCE(vs.start_ms, c.start_ms) AS start_ms,
            COALESCE(vs.end_ms, c.end_ms) AS end_ms
     FROM variant_segments vs
     LEFT JOIN candidates c ON c.id = vs.candidate_id
     WHERE vs.variant_id = ?
     ORDER BY vs.order_index ASC`
  ).all(variantId) as unknown as Array<{
    candidate_id: string; asset_id: string; order_index: number; start_ms: number; end_ms: number;
  }>;
  if (rows.length === 0) return null;
  return {
    id: variantId,
    segments: rows.map((row) => ({
      candidateId: row.candidate_id,
      assetId: row.asset_id,
      startMs: row.start_ms,
      endMs: row.end_ms,
      orderIndex: row.order_index,
    })),
  };
}

export function validateVariant(variantId: string, db: DatabaseSync = getDatabase()): VariantValidation {
  const variant = db.prepare(
    "SELECT v.id, v.batch_id, b.duration_min_sec, b.duration_max_sec, b.duration_tolerance_sec, b.project_id FROM variants v JOIN batches b ON b.id = v.batch_id WHERE v.id = ?"
  ).get(variantId) as
    | { id: string; batch_id: string; duration_min_sec: number; duration_max_sec: number; duration_tolerance_sec: number; project_id: string }
    | undefined;

  const errors: string[] = [];
  const warnings: string[] = [];
  if (!variant) {
    return { ok: false, errors: ["方案不存在"], warnings: [], totalDurationMs: 0, segmentCount: 0, segments: [] };
  }

  const rows = db.prepare(
    `SELECT vs.order_index, vs.role,
            COALESCE(vs.start_ms, c.start_ms) AS start_ms,
            COALESCE(vs.end_ms, c.end_ms) AS end_ms,
            COALESCE(c.id, '') AS candidate_id, COALESCE(vs.asset_id, c.asset_id) AS asset_id,
            c.evidence_status, c.review_status,
            a.source_path, a.duration_ms, a.availability_status
     FROM variant_segments vs
     LEFT JOIN candidates c ON c.id = vs.candidate_id
     JOIN assets a ON a.id = COALESCE(vs.asset_id, c.asset_id)
     WHERE vs.variant_id = ?
     ORDER BY vs.order_index ASC`
  ).all(variantId) as unknown as Array<{
    order_index: number; role: string; start_ms: number; end_ms: number;
    candidate_id: string; asset_id: string; evidence_status: string; review_status: string;
    source_path: string; duration_ms: number | null; availability_status: string;
  }>;

  if (rows.length === 0) errors.push("方案没有片段");
  // SPEC-09：连续模型下片段数 = 跨的集数，长成片出现十几段是正常的；只在超过规划上限时提示。
  if (rows.length > 40) warnings.push(`片段数 ${rows.length} 超过单方案上限 40，请拆短成片`);

  const seenCandidates = new Set<string>();
  let totalDurationMs = 0;
  const segments: ValidatedSegment[] = rows.map((row) => {
    totalDurationMs += Math.max(0, row.end_ms - row.start_ms);
    if (row.candidate_id) {
      if (seenCandidates.has(row.candidate_id)) errors.push(`候选 ${row.candidate_id.slice(0, 8)} 被重复使用`);
      seenCandidates.add(row.candidate_id);
      if (row.review_status !== "approved") {
        errors.push(
          `候选 ${row.candidate_id.slice(0, 8)} 尚未通过人工审核（${row.review_status}），不能进入方案`
        );
      }
      if (!isAutoRenderEligible(row.evidence_status)) {
        errors.push(`候选 ${row.candidate_id.slice(0, 8)} 缺少可追溯证据（${row.evidence_status}）`);
      }
    }
    if (row.end_ms <= row.start_ms) errors.push(`片段 ${row.order_index + 1} 的结束时间早于开始时间`);
    if (row.start_ms < 0) errors.push(`片段 ${row.order_index + 1} 的起始时间为负数`);
    if (row.duration_ms !== null && row.end_ms > row.duration_ms) errors.push(`片段 ${row.order_index + 1} 超出素材时长`);
    if (row.availability_status !== "available") errors.push(`素材不可用：${row.source_path}`);
    return {
      candidateId: row.candidate_id,
      assetId: row.asset_id,
      assetPath: row.source_path,
      startMs: row.start_ms,
      endMs: row.end_ms,
      orderIndex: row.order_index,
      role: row.role,
      evidenceStatus: row.evidence_status,
      reviewStatus: row.review_status,
    };
  });

  const minMs = variant.duration_min_sec * 1000;
  const maxMs = variant.duration_max_sec * 1000;
  const toleratedMaxMs = (variant.duration_max_sec + variant.duration_tolerance_sec) * 1000;
  if (totalDurationMs < minMs) errors.push(`总时长 ${(totalDurationMs / 1000).toFixed(1)}s 低于下限 ${variant.duration_min_sec}s`);
  if (totalDurationMs > maxMs && totalDurationMs <= toleratedMaxMs) {
    warnings.push(`总时长 ${(totalDurationMs / 1000).toFixed(1)}s 超出目标上限 ${variant.duration_max_sec}s，但在容忍范围内（+${variant.duration_tolerance_sec}s）`);
  }
  if (totalDurationMs > toleratedMaxMs) errors.push(`总时长 ${(totalDurationMs / 1000).toFixed(1)}s 超过上限及容忍值 ${(variant.duration_max_sec + variant.duration_tolerance_sec)}s`);

  // SPEC-09 硬约束：成片必须是原片的一段连续区间，中间不允许剪掉内容。
  const series = loadProjectSeries(db, variant.project_id);
  if (series.length > 0) {
    const continuityErrors = checkContinuousSegments(
      segments.map((segment) => ({ assetId: segment.assetId, startMs: segment.startMs, endMs: segment.endMs })),
      series
    );
    errors.push(...continuityErrors);
  }

  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      if (segments[i].assetId !== segments[j].assetId) continue;
      const overlap = Math.min(segments[i].endMs, segments[j].endMs) - Math.max(segments[i].startMs, segments[j].startMs);
      if (overlap > 500) {
        errors.push(`片段 ${segments[i].orderIndex + 1} 与 ${segments[j].orderIndex + 1} 在同一素材上时间重叠`);
      }
    }
  }

  const result: VariantValidation = {
    ok: errors.length === 0,
    errors,
    warnings,
    totalDurationMs,
    segmentCount: segments.length,
    segments,
  };

  db.prepare("UPDATE variants SET plan_status = ?, updated_at = datetime('now') WHERE id = ?").run(
    result.ok ? "valid" : "invalid",
    variantId
  );
  return result;
}

export function listVariantSimilarities(batchId: string, threshold: number): Array<{ aId: string; bId: string; score: number; reasons: string[] }> {
  const db = getDatabase();
  const rows = db.prepare("SELECT id FROM variants WHERE batch_id = ? ORDER BY created_at ASC").all(batchId) as unknown as Array<{ id: string }>;
  const compositions = rows
    .map((row) => loadVariantComposition(row.id))
    .filter((item): item is VariantComposition => !!item);
  return findDuplicatePairs(compositions, threshold);
}
