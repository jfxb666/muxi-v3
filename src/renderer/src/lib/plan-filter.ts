/**
 * 计划表的筛选口径。
 *
 * 只按「用户现在能不能对它做事」分组：能交付、还不能交付、已锁内容、已被取代。
 * 按时间或版本号分组对用户没用——20 个变体里他找的是「哪几条卡住了」。
 */
export type PlanFilterId = "all" | "actionable" | "blocked" | "locked" | "superseded";

export const PLAN_FILTERS: Array<{ id: PlanFilterId; label: string; hint: string }> = [
  { id: "all", label: "全部", hint: "不筛选" },
  { id: "actionable", label: "可交付", hint: "已校验或已锁定（锁定只锁内容，不锁交付）" },
  { id: "blocked", label: "待处理", hint: "草稿未校验，或校验被拒——先修片段再交付" },
  { id: "locked", label: "已锁定", hint: "内容定稿，不可再改同一个版本" },
  { id: "superseded", label: "已被取代", hint: "只作历史对照，不可再交付" },
];

export interface PlanFilterable {
  status: string;
}

const ACTIONABLE = new Set(["validated", "locked"]);
const BLOCKED = new Set(["draft", "rejected"]);

export function matchesPlanFilter(status: string, filter: PlanFilterId): boolean {
  if (filter === "all") return true;
  if (filter === "actionable") return ACTIONABLE.has(status);
  if (filter === "blocked") return BLOCKED.has(status);
  if (filter === "locked") return status === "locked";
  if (filter === "superseded") return status === "superseded";
  return true;
}

export function filterPlans<T extends PlanFilterable>(plans: T[], filter: PlanFilterId): T[] {
  return plans.filter((plan) => matchesPlanFilter(plan.status, filter));
}

export function planFilterCounts(plans: PlanFilterable[]): Record<PlanFilterId, number> {
  const counts: Record<PlanFilterId, number> = {
    all: plans.length,
    actionable: 0,
    blocked: 0,
    locked: 0,
    superseded: 0,
  };
  for (const plan of plans) {
    for (const entry of PLAN_FILTERS) {
      if (entry.id === "all") continue;
      if (matchesPlanFilter(plan.status, entry.id)) counts[entry.id] += 1;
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
