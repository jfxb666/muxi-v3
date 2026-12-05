/**
 * 交付史的行到底能不能点过去。
 *
 * 历史里出现的版本不一定还在当前计划表里（分页、筛选、别的批次）。能跳就跳，
 * 不能跳就明说「不在当前列表」，而不是给一个点了没反应的按钮。
 */

export interface ChainJumpPlan {
  id: string;
}

export interface ChainJump {
  planId: string;
  /** 该版本的计划行当前是否在表里。 */
  inList: boolean;
}

/** 计划行的定位选择器，与面板里的 data-testid 保持一致。 */
export function planRowSelector(planId: string): string {
  return `[data-testid="plan-row-${planId}"]`;
}

/** 这条历史记录对应的计划是否在当前列表里。 */
export function chainJump(entry: { planId: string }, plans: ChainJumpPlan[]): ChainJump {
  return { planId: entry.planId, inList: plans.some((plan) => plan.id === entry.planId) };
}

/** 跳转入口的文案：能跳说「查看 vN」，不能跳说清为什么点不了。 */
export function chainJumpLabel(version: number, jump: ChainJump): string {
  if (!jump.inList) return `v${version} 不在当前列表`;
  return `查看 v${version}`;
}

export interface ScrollScope {
  querySelector: (selector: string) => { focus?: () => void; scrollIntoView?: (options?: unknown) => void } | null;
}

/**
 * 选中并滚动到计划行，返回是否真的找到了那一行。
 *
 * `scrollIntoView` 在 jsdom 里不存在，`focus` 也不总有，所以两者都要判空：
 * 找不到就返回 false，由调用方决定要不要提示，而不是抛错。
 */
export function scrollPlanIntoView(planId: string, scope: ScrollScope): boolean {
  const target = scope.querySelector(planRowSelector(planId));
  if (!target) return false;
  target.scrollIntoView?.({ block: "center" });
  target.focus?.();
  return true;
}
