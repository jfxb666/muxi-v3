import type { PlanChainEntryDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 版本链上的对比基线选择。
 *
 * 后端 compareEditPlans 接受任意两个同项目版本，但界面此前只对比「上一版」，
 * 于是核对「v1 → v5 到底改了什么」得逐版点四次。这里负责把链变成可选项、
 * 给出默认基线，并在无法比较时说清原因而不是静默失败。
 */

export interface CompareOption {
  planId: string;
  planVersion: number;
  label: string;
}

const STATUS_HINT: Record<string, string> = {
  draft: "草稿",
  rejected: "被拒",
  superseded: "已取代",
};

export function compareOptions(entries: PlanChainEntryDto[], currentId: string | null): CompareOption[] {
  return entries
    .filter((entry) => entry.planId !== currentId)
    .map((entry) => {
      const hint = STATUS_HINT[entry.status];
      const suffix = hint ? " · " + hint : entry.isHead ? " · 链头" : "";
      return { planId: entry.planId, planVersion: entry.planVersion, label: "v" + entry.planVersion + suffix };
    });
}

/**
 * 默认基线：链里比当前版本小的最大那一版（也就是上一版）；没有更早的就取最小版本。
 * 明确「默认」的含义，用户才知道点「对比」时到底比的是谁。
 */
export function defaultBaselineId(entries: PlanChainEntryDto[], currentId: string | null): string | null {
  const current = entries.find((entry) => entry.planId === currentId);
  const others = entries.filter((entry) => entry.planId !== currentId);
  if (others.length === 0) return null;
  if (!current) return others[others.length - 1]!.planId;
  const earlier = others.filter((entry) => entry.planVersion < current.planVersion);
  if (earlier.length > 0) {
    return earlier.reduce((best, entry) => (entry.planVersion > best.planVersion ? entry : best)).planId;
  }
  return others.reduce((best, entry) => (entry.planVersion < best.planVersion ? entry : best)).planId;
}

export type CompareValidation = { ok: true } | { ok: false; reason: string };

export function compareValidation(leftId: string | null, rightId: string | null): CompareValidation {
  if (!rightId) return { ok: false, reason: "先选一个计划" };
  if (!leftId) return { ok: false, reason: "先选一个对比基线" };
  if (leftId === rightId) return { ok: false, reason: "同一版本无法对比" };
  return { ok: true };
}

/**
 * 方向说明：差异的阅读方向是「基线 → 当前」，写清楚免得把 +2 段看成删了 2 段。
 */
export function compareDirectionNote(leftVersion: number | null, rightVersion: number | null): string | null {
  if (leftVersion === null || rightVersion === null) return null;
  if (leftVersion === rightVersion) return null;
  const arrow = leftVersion < rightVersion ? "较早 → 较新" : "较新 → 较早";
  return "v" + leftVersion + " → v" + rightVersion + "（" + arrow + "）";
}
