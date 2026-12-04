import type { PreflightResultDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 预检结果的呈现规则。
 *
 * 预检跑完有 4–6 条结论。把「通过」的铺满面板会掩掉真正需要看的两条，
 * 全部收起来又会让失败藏在折叠里。折中：问题永远展开，通过项默认收起。
 */

export type PreflightStatus = "pass" | "warn" | "fail";

export const PREFLIGHT_STATUS_LABEL: Record<PreflightStatus, string> = {
  pass: "通过",
  warn: "提醒",
  fail: "失败",
};

export interface PreflightCounts {
  pass: number;
  warn: number;
  fail: number;
  total: number;
}

type Check = PreflightResultDto["checks"][number];

export function preflightCounts(checks: Check[]): PreflightCounts {
  const counts: PreflightCounts = { pass: 0, warn: 0, fail: 0, total: checks.length };
  for (const check of checks) {
    if (check.status === "pass") counts.pass += 1;
    else if (check.status === "warn") counts.warn += 1;
    else counts.fail += 1;
  }
  return counts;
}

/**
 * 一句话结论。ready 由后端决定，这里不重新判定，否则界面会和服务层各算各的。
 */
export function preflightVerdict(checks: Check[], ready: boolean): string {
  const counts = preflightCounts(checks);
  if (counts.total === 0) return "预检没有返回任何检查项";
  if (counts.fail > 0) return counts.fail + " 项失败，先按下面的说明修掉再交付";
  if (!ready) return "还有未满足项，当前不能开始交付";
  if (counts.warn > 0) return counts.warn + " 项提醒，确认后可开始交付";
  return "全部通过，可以开始交付";
}

/**
 * 折叠时显示哪些：只显示 warn 与 fail；全部通过时为空，界面据此不渲染列表。
 */
export function preflightProblems(checks: Check[]): Check[] {
  return checks.filter((check) => check.status !== "pass");
}

/**
 * 展开按钮文案；没有通过项时不需要展开（问题已经全在屏幕上）。
 */
export function preflightExpandLabel(counts: PreflightCounts, expanded: boolean): string | null {
  if (counts.pass === 0) return null;
  return expanded ? "收起通过项" : "看全部 " + counts.total + " 项（含 " + counts.pass + " 项通过）";
}

/**
 * 失败项要不要挡住「开始交付」：只看 fail，warn 交给用户确认。
 */
export function preflightBlocksStart(counts: PreflightCounts): boolean {
  return counts.fail > 0;
}
