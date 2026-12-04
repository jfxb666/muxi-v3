import type { PlanDeliveryCountDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 计划行的交付足迹徽标（SPEC-10 §25.111）。
 *
 * 面板原来只知道「这条计划存在」，不知道「交过几次」。选版本时这恰恰是最该看的：
 * 校验通过但交过三次全失败，和一次没交过，风险完全不同——前者该先看错误码。
 *
 * 三条规则：
 * - 一次都没交过时不出徽标：满屏「未交付」是噪音，用户知道那是默认状态；
 * - 最后一次的结局比总数重要，所以两个都写；
 * - 结局未知（`lastStatus` 不在词表里）时只报次数，不猜结局。
 */

export type BadgeTone = "mint" | "warning" | "danger" | "neutral";

export interface PlanDeliveryBadge {
  label: string;
  tone: BadgeTone;
}

const LAST_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  succeeded: { label: "上次成功", tone: "mint" },
  failed: { label: "上次失败", tone: "danger" },
  cancelled: { label: "上次取消", tone: "neutral" },
  running: { label: "正在交付", tone: "warning" },
  queued: { label: "排队中", tone: "warning" },
  verifying: { label: "校验中", tone: "warning" },
};

export function planDeliveryBadge(
  count: PlanDeliveryCountDto | null | undefined,
): PlanDeliveryBadge | null {
  if (!count || count.total <= 0) return null;
  const last = count.lastStatus ? LAST_STATUS[count.lastStatus] : undefined;
  const label = last ? `交过 ${count.total} 次 · ${last.label}` : `交过 ${count.total} 次`;
  return { label, tone: last?.tone ?? "neutral" };
}

/** 计划列表 → `planId → 足迹`，供表格逐行取。 */
export function indexDeliveryCounts(
  counts: PlanDeliveryCountDto[] | null | undefined,
): Map<string, PlanDeliveryCountDto> {
  const index = new Map<string, PlanDeliveryCountDto>();
  for (const count of counts ?? []) {
    if (typeof count?.planId === "string" && count.planId.length > 0) index.set(count.planId, count);
  }
  return index;
}
