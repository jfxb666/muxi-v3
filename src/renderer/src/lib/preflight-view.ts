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

/**
 * 预检的时效。
 *
 * 预检读的是「此刻的磁盘、草稿库与 CLI」，而交付发生在之后。十分钟内基本还
 * 成立；超过就只提示，不阻止——用户可能只是去泡了杯咖啡，不该因此被拦。
 * 内容层的过期（版本/目标不一致）由主进程的闸门拦，不在这里判。
 */
import { PREFLIGHT_STALE_MINUTES as SHARED_PREFLIGHT_STALE_MINUTES } from "../../../shared/preflight-window";

/** 时效阈值只有一份定义，这里只是转出（§26.89）。 */
export const PREFLIGHT_STALE_MINUTES = SHARED_PREFLIGHT_STALE_MINUTES;

export function preflightAgeMinutes(checkedAt: string, nowMs: number): number | null {
  const at = Date.parse(checkedAt);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.round((nowMs - at) / 60000));
}

export function preflightAgeLabel(checkedAt: string, nowMs: number): string {
  const minutes = preflightAgeMinutes(checkedAt, nowMs);
  if (minutes === null) return "结论时间未知";
  if (minutes < 1) return "结论来自刚才";
  return "结论来自 " + minutes + " 分钟前";
}

export function preflightStaleNote(
  checkedAt: string,
  nowMs: number,
  thresholdMinutes: number = PREFLIGHT_STALE_MINUTES,
): string | null {
  const minutes = preflightAgeMinutes(checkedAt, nowMs);
  if (minutes === null || minutes < thresholdMinutes) return null;
  return "磁盘、草稿库与 CLI 都可能已变，建议重跑预检再开始";
}

/**
 * 行尾快捷交付前是否必须先跑一次预检（SPEC-10 §25.155）。
 * 没有结论、结论过期、结论说不能开始——三种都先检查，别让用户点了交付才知道。
 */
export function needsPreflightFirst(
  preflight: { ready: boolean; checkedAt: string } | null,
  nowMs: number,
  thresholdMinutes: number = PREFLIGHT_STALE_MINUTES,
): boolean {
  if (!preflight) return true;
  if (!preflight.ready) return true;
  const minutes = preflightAgeMinutes(preflight.checkedAt, nowMs);
  if (minutes === null) return true;
  return minutes >= thresholdMinutes;
}
