/**
 * 合并成一条草稿之后，用户在剪映里要面对几条时间线、总共多长（§26.85）。
 *
 * `draftFootprint` 只说磁盘省多少（§26.11）。但「一草稿多时间线」的真正代价是人：
 * 每条时间线是一条独立的成片，剪的时候要在它们之间来回切。把条数与跨度算出来，
 * A/B/C 的取舍才有时间维度，而不是只有 MB。
 */

export interface TimelinePlan {
  planId: string;
  planVersion: number;
  /** 这条方案的成片时长（主轨 + 片尾，与 `deriveExpectedDurationMs` 同口径）。 */
  programMs: number;
}

export interface TimelineBench {
  /** 合并后草稿里的时间线条数。 */
  timelines: number;
  /** 这些时间线的时长合计。 */
  totalMs: number;
  longestMs: number;
  shortestMs: number;
}

export function mergedTimelines(plans: TimelinePlan[]): TimelineBench {
  const durations = plans.map((plan) => (Number.isFinite(plan.programMs) && plan.programMs > 0 ? plan.programMs : 0));
  const positive = durations.filter((value) => value > 0);
  return {
    timelines: plans.length,
    totalMs: positive.reduce((sum, value) => sum + value, 0),
    longestMs: positive.length > 0 ? Math.max(...positive) : 0,
    shortestMs: positive.length > 0 ? Math.min(...positive) : 0,
  };
}

function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} 秒`;
}

/** 一句话说清合并后的时间线代价；没有方案返回 null。 */
export function timelineCostText(bench: TimelineBench): string | null {
  if (bench.timelines === 0) return null;
  if (bench.timelines === 1) return "合并后只有 1 条时间线，与现在的单草稿没有区别";
  const spread = bench.longestMs === bench.shortestMs ? "" : `（${seconds(bench.shortestMs)}–${seconds(bench.longestMs)}）`;
  return `合并后 1 条草稿会有 ${bench.timelines} 条时间线，合计 ${seconds(bench.totalMs)}${spread}——剪的时候要在它们之间切换`;
}
