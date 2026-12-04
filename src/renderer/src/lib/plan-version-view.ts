import type { PlanDeliveryCountDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 版本格要回答的那一个问题（§25.129）：**这一版被交付过几次，其中几次跑的是它现在的内容**。
 *
 * 为什么不能只看「交付过 3 次」：计划是可以改的（重生成出新版本，旧版本内容冻结）。
 * 一条 v2 如果交付了 3 次，其中 2 次是在它还叫 v1 的内容上跑的，那「交付过」与
 * 「当前内容是能交付的」就是两回事。判断要不要重做，需要的正是这个拆分。
 */
export function versionDeliveryNote(count: PlanDeliveryCountDto | undefined | null): string | null {
  if (!count || count.total <= 0) return null;
  const total = count.total;
  const current = Math.max(0, Math.min(total, count.currentVersion ?? 0));
  if (current === total) return `交付 ${total} 次（都是当前版本）`;
  if (current === 0) return `交付 ${total} 次（都不是当前版本）`;
  return `交付 ${total} 次（当前版本 ${current} 次）`;
}

/** 「都不是当前版本」是警示色，其余为中性——它意味着这一版一次都没被真正验过。 */
export function versionDeliveryTone(count: PlanDeliveryCountDto | undefined | null): "neutral" | "warning" {
  if (!count || count.total <= 0) return "neutral";
  return (count.currentVersion ?? 0) === 0 ? "warning" : "neutral";
}
