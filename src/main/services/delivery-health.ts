import type { PreflightResult } from "./delivery-preflight";

import { PREFLIGHT_STALE_MINUTES } from "../../shared/preflight-window";

/**
 * 环境健康快照：把「上次预检看到的结论」记住，并标明它有多旧。
 *
 * 为什么缓存而不每次重算：预检要 spawn `capcut` 并逐工程探测，秒级成本，不该在
 * 界面渲染时反复跑。而用户真正要的判断是「这台机器现在还能不能交」——「3 小时前的
 * 结论」和「刚查过」必须可区分，否则缓存就是谎言的来源。
 *
 * 四种状态：
 * - `unknown`：本次会话还没查过（界面必须说「未检查」，不能说「正常」）；
 * - `ready`：查过、没有 fail、未过期；
 * - `blocked`：查过且有 fail（过期也仍然是 blocked——坏消息不会因为时间流逝变好）；
 * - `stale`：查过、没有 fail，但超过 `DEFAULT_STALE_MINUTES`。它不等于 blocked：
 *   环境可能仍然可用，只是我们不再替它担保。
 */

export const DEFAULT_STALE_MINUTES = PREFLIGHT_STALE_MINUTES;

export type EnvironmentHealthState = "unknown" | "ready" | "blocked" | "stale";

export interface HealthItem {
  id: string;
  message: string;
}

export interface EnvironmentHealth {
  state: EnvironmentHealthState;
  /** ISO 时间；`unknown` 时为 null。 */
  checkedAt: string | null;
  ageMinutes: number | null;
  ready: boolean | null;
  fails: HealthItem[];
  warns: HealthItem[];
}

interface Snapshot {
  result: PreflightResult;
  at: string;
}

// 按项目缓存：草稿库、导出目录、磁盘余量都是项目级事实。
const snapshots = new Map<string, Snapshot>();

export function rememberProjectPreflight(projectId: string, result: PreflightResult, at?: string): void {
  snapshots.set(projectId, { result, at: at ?? result.checkedAt });
}

export function forgetEnvironmentHealth(): void {
  snapshots.clear();
}

export function healthFor(
  projectId: string,
  options: { now?: string; staleMinutes?: number } = {},
): EnvironmentHealth {
  const snapshot = snapshots.get(projectId);
  if (!snapshot) {
    return { state: "unknown", checkedAt: null, ageMinutes: null, ready: null, fails: [], warns: [] };
  }

  const staleMinutes = options.staleMinutes ?? DEFAULT_STALE_MINUTES;
  const nowMs = Date.parse(options.now ?? new Date().toISOString());
  const checkedMs = Date.parse(snapshot.at);
  const rawAge = Number.isNaN(nowMs) || Number.isNaN(checkedMs) ? null : (nowMs - checkedMs) / 60_000;

  const fails = snapshot.result.checks
    .filter((check) => check.status === "fail")
    .map((check) => ({ id: check.id, message: check.message }));
  const warns = snapshot.result.checks
    .filter((check) => check.status === "warn")
    .map((check) => ({ id: check.id, message: check.message }));

  const tooOld = rawAge !== null && rawAge > staleMinutes;
  const state: EnvironmentHealthState = fails.length > 0 ? "blocked" : tooOld ? "stale" : "ready";

  return {
    state,
    checkedAt: snapshot.at,
    ageMinutes: rawAge === null ? null : Math.max(0, Math.round(rawAge)),
    ready: snapshot.result.ready,
    fails,
    warns,
  };
}
