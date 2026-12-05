/**
 * 「一次交付整个批次」的挑选规则（SPEC §26.5）。
 *
 * 旧版是「一批方案 → 一条草稿里的多条时间线」，用户点一次就拿到全部；新版是
 * 「一方案一计划」，所以要给出显式的批次级入口。挑哪些必须写清楚，否则很容易
 * 把同一方案的旧版本一起交出去。
 */

export interface DeliverablePlanLike {
  id: string;
  variantId: string | null;
  planVersion: number;
  status: string;
}

/** 可交付的状态：锁定只锁内容，不代表性不可交付。 */
const DELIVERABLE_STATUSES = new Set(["validated", "locked"]);

/**
 * 每一条方案只留**版本号最大**的那份可交付计划。
 *
 * 为什么按 variant 归并：同一方案的 v1/v2 可能都还是 `validated`（v2 没取代 v1 时），
 * 一起交出去就是两条草稿同一段内容，用户还得自己删一条。
 */
export function batchDeliverablePlans<T extends DeliverablePlanLike>(plans: readonly T[]): T[] {
  const latest = new Map<string, T>();
  for (const plan of plans) {
    if (!DELIVERABLE_STATUSES.has(plan.status)) continue;
    const key = plan.variantId ?? plan.id;
    const current = latest.get(key);
    if (!current || plan.planVersion > current.planVersion) latest.set(key, plan);
  }
  // 输出顺序稳定：按版本号降序、同版本按 id，避免每次渲染顺序不同。
  return [...latest.values()].sort(
    (left, right) => right.planVersion - left.planVersion || left.id.localeCompare(right.id)
  );
}

/** 一句话说明这次会交付几条、为什么少了。 */
export function batchDeliverableNote(all: readonly DeliverablePlanLike[], picked: readonly DeliverablePlanLike[]): string {
  const target = new Set(picked.map((plan) => plan.variantId ?? plan.id)).size;
  const skipped = all.length - picked.length;
  const skippedText = skipped > 0 ? `，跳过 ${skipped} 条（未校验 / 已被取代 / 旧版本）` : "";
  return `本批次可交付 ${picked.length} 条（覆盖 ${target} 条方案）${skippedText}`;
}
