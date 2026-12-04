import type { TimingBaseline } from "../../../main/services/delivery-baseline";

/**
 * 把「31.2 秒」写成「31.2 秒 · 平时的 3.9 倍（偏慢）」。
 *
 * 基准是项目 + 目标维度的，不由单条任务自己算；这里只负责措辞。
 * 没有基准时写「还没有可比的历史」，而不是省略——省略会让人以为这台机器
 * 的耗时本来就该这么长。
 */

export type { TimingBaseline };

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000) return Math.round(ms) + "ms";
  return (Math.round(ms / 100) / 10).toFixed(1) + "s";
}

export function baselineNote(
  valueMs: number | null | undefined,
  baseline: TimingBaseline | null | undefined,
): string | null {
  if (valueMs === null || valueMs === undefined || !Number.isFinite(valueMs) || valueMs < 0) return null;
  if (!baseline || !baseline.sufficient || baseline.medianPortMs === null || baseline.medianPortMs <= 0) {
    return "还没有可比的历史";
  }
  const ratio = Math.round((valueMs / baseline.medianPortMs) * 100) / 100;
  if (ratio >= 1.5) return "平时的 " + ratio.toFixed(2).replace(/0+$/, "").replace(/\.$/, "") + " 倍（偏慢）";
  if (ratio <= 0.5) return "平时的 " + ratio.toFixed(2).replace(/0+$/, "").replace(/\.$/, "") + " 倍（偏快）";
  return "与平时接近";
}

/** 任务卡的耗时行；`null` 表示没有测量值，调用方应显示「（无耗时记录）」。 */
export function timingLine(input: {
  portMs: number | null | undefined;
  qaMs?: number | null;
  baseline?: TimingBaseline | null;
}): string | null {
  const { portMs, qaMs, baseline } = input;
  if (portMs === null || portMs === undefined || !Number.isFinite(portMs) || portMs < 0) return null;
  const parts = ["交付 " + formatMs(portMs)];
  const qa = qaMs;
  if (qa !== null && qa !== undefined && Number.isFinite(qa) && qa >= 0) parts.push("检查 " + formatMs(qa));
  const note = baselineNote(portMs, baseline);
  if (note) parts.push(note);
  return parts.join(" · ");
}
