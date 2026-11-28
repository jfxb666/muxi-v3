import type { DatabaseSync } from "node:sqlite";

/**
 * SPEC-09 连续成片模型：一条方案 = 一段连续的源素材区间。
 *
 * 集内不剪、跨集按集序、中间各集整集完整、只有首尾可以落在集中间。这个模块负责三件事：
 * 1. 把项目素材排成"播放顺序"（剧集顺序），供策划与校验共用；
 * 2. 把"开头点 + 结尾点"展开成连续的片段序列；
 * 3. 校验一段片段序列是否真的连续（发现断裂、跳集、倒序、未播完）。
 *
 * 注意：只有当全部素材都有 `story_events.episode_order` 时才按它排序；只要还有素材没有剧情事件，
 * 就整体退回按文件名自然排序。理由：剧情事件通常只覆盖少数集，若按事件排序会把没有事件的集
 * 全部挤到末尾，于是「第 1 集 → 第 3 集」会被误判成相邻，中间整集被当成「跳过」。
 */

export interface SeriesAsset {
  assetId: string;
  index: number;
  path: string;
  durationMs: number;
}

export interface RangeSegment {
  assetId: string;
  startMs: number;
  endMs: number;
}

export interface RangeEnd {
  assetId: string;
  ms: number;
}

/** 允许的边界误差：编码/探测误差不应被判成"没播完"。 */
export const EDGE_TOLERANCE_MS = 150;

function naturalCompare(left: string, right: string): number {
  const leftParts = left.toLowerCase().match(/(\d+|\D+)/g) ?? [];
  const rightParts = right.toLowerCase().match(/(\d+|\D+)/g) ?? [];
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index];
    const b = rightParts[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumber = /^\d+$/.test(a);
    const bNumber = /^\d+$/.test(b);
    if (aNumber && bNumber) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff;
    } else if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

export function loadProjectSeries(db: DatabaseSync, projectId: string): SeriesAsset[] {
  const rows = db.prepare(
    `SELECT a.id AS asset_id, a.source_path AS source_path, a.duration_ms AS duration_ms,
            (SELECT MIN(e.episode_order) FROM story_events e WHERE e.source_asset_id = a.id) AS episode_order
       FROM assets a
      WHERE a.project_id = ? AND a.availability_status = 'available'`
  ).all(projectId) as Array<{ asset_id: string; source_path: string; duration_ms: number | null; episode_order: number | null }>;

  const everyOrderKnown = rows.every((row) => row.episode_order !== null);
  const sorted = [...rows].sort((left, right) => {
    if (everyOrderKnown) {
      const diff = (left.episode_order ?? 0) - (right.episode_order ?? 0);
      if (diff !== 0) return diff;
    }
    const byPath = naturalCompare(left.source_path, right.source_path);
    return byPath !== 0 ? byPath : left.asset_id.localeCompare(right.asset_id);
  });

  return sorted.map((row, index) => ({
    assetId: row.asset_id,
    index,
    path: row.source_path,
    durationMs: row.duration_ms ?? 0,
  }));
}

export function indexSeries(series: SeriesAsset[]): Map<string, SeriesAsset> {
  return new Map(series.map((asset) => [asset.assetId, asset]));
}

export type ExpansionResult =
  | { ok: true; segments: RangeSegment[]; totalMs: number }
  | { ok: false; error: string };

/**
 * 把"从 start 连续播到 end"展开成片段序列。
 * 首段从 start.ms 开始播到该集结尾，中间各集整集，末段从该集 0 秒播到 end.ms。
 * 同一集内时就是单段 [start.ms, end.ms]。
 */
export function expandContinuousRange(
  series: SeriesAsset[],
  start: RangeEnd,
  end: RangeEnd
): ExpansionResult {
  const byId = indexSeries(series);
  const startAsset = byId.get(start.assetId);
  const endAsset = byId.get(end.assetId);
  if (!startAsset) return { ok: false, error: `开头所在素材不在项目中：${start.assetId}` };
  if (!endAsset) return { ok: false, error: `结尾所在素材不在项目中：${end.assetId}` };
  if (endAsset.index < startAsset.index) return { ok: false, error: "结尾所在集早于开头所在集，不能组成连续成片" };
  if (startAsset.durationMs <= 0 || endAsset.durationMs <= 0) return { ok: false, error: "素材时长未知，无法组成连续成片" };

  const startMs = Math.max(0, Math.min(start.ms, startAsset.durationMs));
  const endMs = Math.max(0, Math.min(end.ms, endAsset.durationMs));

  const segments: RangeSegment[] = [];
  if (startAsset.index === endAsset.index) {
    if (endMs <= startMs) return { ok: false, error: "结尾时间不晚于开头时间" };
    segments.push({ assetId: startAsset.assetId, startMs, endMs });
  } else {
    segments.push({ assetId: startAsset.assetId, startMs, endMs: startAsset.durationMs });
    for (let index = startAsset.index + 1; index < endAsset.index; index += 1) {
      const middle = series[index];
      if (!middle || middle.durationMs <= 0) return { ok: false, error: `中间第 ${index + 1} 个素材时长未知，无法整集纳入` };
      segments.push({ assetId: middle.assetId, startMs: 0, endMs: middle.durationMs });
    }
    if (endMs <= 0) return { ok: false, error: "结尾时间落在结尾集的开头，成片没有内容" };
    segments.push({ assetId: endAsset.assetId, startMs: 0, endMs });
  }

  const totalMs = segments.reduce((sum, segment) => sum + (segment.endMs - segment.startMs), 0);
  if (totalMs <= 0) return { ok: false, error: "连续区间时长为 0" };
  return { ok: true, segments, totalMs };
}

/**
 * 校验一段片段序列是否连续。返回人类可读的中文错误，空数组表示连续。
 * 这是 SPEC-09 的硬约束：中间不允许出现"剪掉一块"的情况。
 */
export function checkContinuousSegments(
  segments: Array<{ assetId: string; startMs: number; endMs: number }>,
  series: SeriesAsset[]
): string[] {
  const errors: string[] = [];
  if (segments.length === 0) return ["方案没有片段"];
  const byId = indexSeries(series);
  const seen = new Set<string>();

  segments.forEach((segment, index) => {
    const asset = byId.get(segment.assetId);
    if (!asset) {
      errors.push(`片段 ${index + 1} 的素材不在项目中：${segment.assetId}`);
      return;
    }
    if (seen.has(segment.assetId)) errors.push(`素材被重复使用（第 ${index + 1} 段）：${asset.path}`);
    seen.add(segment.assetId);
    if (segment.endMs <= segment.startMs) errors.push(`片段 ${index + 1} 的结束时间不晚于开始时间`);
    if (asset.durationMs > 0 && segment.endMs > asset.durationMs + EDGE_TOLERANCE_MS) {
      errors.push(`片段 ${index + 1} 超出素材时长`);
    }
  });

  for (let index = 1; index < segments.length; index += 1) {
    const previous = segments[index - 1];
    const current = segments[index];
    const previousAsset = byId.get(previous.assetId);
    const currentAsset = byId.get(current.assetId);
    if (!previousAsset || !currentAsset) continue;
    if (currentAsset.index !== previousAsset.index + 1) {
      errors.push(`片段 ${index} 与 ${index + 1} 之间跳过了剧集内容：中间内容被剪掉了`);
      continue;
    }
    if (previousAsset.durationMs > 0 && previous.endMs < previousAsset.durationMs - EDGE_TOLERANCE_MS) {
      errors.push(`片段 ${index} 没有播到该集结尾，中间内容被剪掉了`);
    }
    if (current.startMs > EDGE_TOLERANCE_MS) {
      errors.push(`片段 ${index + 1} 不是从该集开头开始，中间内容被剪掉了`);
    }
  }

  return errors;
}

/**
 * 从 start 起按集序向后连续铺满 targetMs（跨集时中间整集、末段裁剪）。
 * 素材不够时返回实际能铺到的时长，由调用方决定是否落在容差内。
 * 这是 SPEC-09 给"标准生成器"用的版本：只定开头和总时长，中间一律不剪。
 */
export function expandToDuration(
  series: SeriesAsset[],
  start: RangeEnd,
  targetMs: number
): ExpansionResult {
  if (!Number.isFinite(targetMs) || targetMs <= 0) return { ok: false, error: "目标时长必须大于 0" };
  const byId = indexSeries(series);
  const startAsset = byId.get(start.assetId);
  if (!startAsset) return { ok: false, error: `开头所在素材不在项目中：${start.assetId}` };
  if (startAsset.durationMs <= 0) return { ok: false, error: "素材时长未知，无法组成连续成片" };

  const startMs = Math.max(0, Math.min(start.ms, startAsset.durationMs));
  if (startAsset.durationMs - startMs <= 0) return { ok: false, error: "开头时间落在素材结尾，成片没有内容" };

  const segments: RangeSegment[] = [];
  let remaining = targetMs;
  let index = startAsset.index;
  let fromMs = startMs;

  while (remaining > 0 && index < series.length) {
    const asset = series[index];
    if (!asset || asset.durationMs <= 0) {
      return { ok: false, error: `第 ${index + 1} 个素材时长未知，无法继续向后连续铺开` };
    }
    const available = asset.durationMs - fromMs;
    if (available <= 0) {
      index += 1;
      fromMs = 0;
      continue;
    }
    const take = Math.min(available, remaining);
    segments.push({ assetId: asset.assetId, startMs: fromMs, endMs: fromMs + take });
    remaining -= take;
    index += 1;
    fromMs = 0;
  }

  const totalMs = segments.reduce((sum, segment) => sum + (segment.endMs - segment.startMs), 0);
  if (totalMs <= 0) return { ok: false, error: "连续区间时长为 0" };
  return { ok: true, segments, totalMs };
}
