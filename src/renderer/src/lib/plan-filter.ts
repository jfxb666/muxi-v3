/**
 * 计划表的筛选口径。
 *
 * 只按「用户现在能不能对它做事」分组：能交付、还不能交付、已锁内容、已被取代。
 * 按时间或版本号分组对用户没用——20 个变体里他找的是「哪几条卡住了」。
 */
export type PlanFilterId = "all" | "actionable" | "blocked" | "locked" | "superseded" | "unverified";

/**
 * 「交付过，但一次都不是当前内容」（§25.131）。
 *
 * 这不是状态维度，而是**版本维度**：计划本身 validated、能交付，但它现在这份内容
 * 从没产出过成片。按状态筛不出来——所以单独给一个筛选口径。
 */
export interface DeliveryFacts {
  total: number;
  currentVersion: number;
}

export const PLAN_FILTERS: Array<{ id: PlanFilterId; label: string; hint: string }> = [
  { id: "all", label: "全部", hint: "不筛选" },
  { id: "actionable", label: "可交付", hint: "已校验或已锁定（锁定只锁内容，不锁交付）" },
  { id: "blocked", label: "待处理", hint: "草稿未校验，或校验被拒——先修片段再交付" },
  { id: "locked", label: "已锁定", hint: "内容定稿，不可再改同一个版本" },
  { id: "superseded", label: "已被取代", hint: "只作历史对照，不可再交付" },
  { id: "unverified", label: "未验当前版", hint: "交付过，但一次都不是现在这份内容——需要重新交付" },
];

export interface PlanFilterable {
  status: string;
}

const ACTIONABLE = new Set(["validated", "locked"]);
const BLOCKED = new Set(["draft", "rejected"]);

/**
 * 一条计划的「当前版本是否被交付过」是否值得单独拎出来。
 *
 * 没有交付记录 → false（从没交付过是正常状态，不该被当成待办）；
 * 交付过且其中至少一次跑的是当前内容 → false；
 * 交付过但一次都不是 → true。
 */
export function needsCurrentVersionDelivery(facts: DeliveryFacts | undefined | null): boolean {
  if (!facts) return false;
  if (facts.total <= 0) return false;
  return (facts.currentVersion ?? 0) <= 0;
}

export function matchesPlanFilter(
  status: string,
  filter: PlanFilterId,
  facts?: DeliveryFacts | null,
): boolean {
  if (filter === "all") return true;
  if (filter === "actionable") return ACTIONABLE.has(status);
  if (filter === "blocked") return BLOCKED.has(status);
  if (filter === "locked") return status === "locked";
  if (filter === "superseded") return status === "superseded";
  if (filter === "unverified") return needsCurrentVersionDelivery(facts);
  return true;
}

export function filterPlans<T extends PlanFilterable>(
  plans: T[],
  filter: PlanFilterId,
  factsOf?: (plan: T) => DeliveryFacts | null | undefined,
): T[] {
  return plans.filter((plan) => matchesPlanFilter(plan.status, filter, factsOf?.(plan)));
}

export function planFilterCounts<T extends PlanFilterable>(
  plans: T[],
  factsOf?: (plan: T) => DeliveryFacts | null | undefined,
): Record<PlanFilterId, number> {
  const counts: Record<PlanFilterId, number> = {
    all: plans.length,
    actionable: 0,
    blocked: 0,
    locked: 0,
    superseded: 0,
    unverified: 0,
  };
  for (const plan of plans) {
    const facts = factsOf?.(plan);
    for (const entry of PLAN_FILTERS) {
      if (entry.id === "all") continue;
      if (matchesPlanFilter(plan.status, entry.id, facts)) counts[entry.id] += 1;
    }
  }
  return counts;
}

/**
 * 当前选中的计划若被筛掉，筛选条上要提示一句，否则用户会以为计划丢了。
 */
export function hiddenSelectionNotice(
  selectedPlanId: string | null,
  visible: Array<{ id: string }>,
  filter: PlanFilterId,
): string | null {
  if (!selectedPlanId || filter === "all") return null;
  if (visible.some((plan) => plan.id === selectedPlanId)) return null;
  return "当前选中的计划不在此筛选结果里（交付卡仍显示它）";
}
