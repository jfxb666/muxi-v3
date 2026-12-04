import type { EditPlanViewDto, PlanDeliveryCountDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 计划表的排序（SPEC-10 §25.112）。
 *
 * 一屏几十行时「哪条最该先看」不靠读，靠排序。三种序各有用途，别混：
 * - `version`：版本号倒序，默认。它在找「最新那版」，不评价好坏。
 * - `failures`：失败次数倒序，**没有交付记录的排最后**——「没交过」不是「零失败」，
 *   把它排在最前会让人以为这些方案最稳。
 * - `recent`：最近一次交付时间倒序，同样把没有记录的排最后。
 *
 * 所有序都用 `planVersion` 倒序做 tie-break：同一失败次数下，新版本更值得先看。
 * 排序必须稳定——同类结果每次点击都换顺序，就没法对比。
 */

export type PlanSort = "version" | "failures" | "recent";

export const PLAN_SORTS: Array<{ value: PlanSort; label: string }> = [
  { value: "version", label: "按版本" },
  { value: "failures", label: "按失败次数" },
  { value: "recent", label: "按最近交付" },
];

export function isPlanSort(value: unknown): value is PlanSort {
  return value === "version" || value === "failures" || value === "recent";
}

export function sortPlans(
  plans: EditPlanViewDto[],
  counts: Map<string, PlanDeliveryCountDto> | null | undefined,
  sort: PlanSort,
): EditPlanViewDto[] {
  const rows = [...plans];
  const versionOf = (plan: EditPlanViewDto): number => (Number.isFinite(plan.planVersion) ? plan.planVersion : -1);
  const byVersion = (left: EditPlanViewDto, right: EditPlanViewDto): number => versionOf(right) - versionOf(left);

  rows.sort((left, right) => {
    if (sort === "failures") {
      const leftFailed = counts?.get(left.id)?.failed ?? null;
      const rightFailed = counts?.get(right.id)?.failed ?? null;
      // null（没交过）恒排在数字之后，无论升序降序。
      if (leftFailed === null && rightFailed !== null) return 1;
      if (rightFailed === null && leftFailed !== null) return -1;
      if (leftFailed !== null && rightFailed !== null && leftFailed !== rightFailed) {
        return rightFailed - leftFailed;
      }
      return byVersion(left, right);
    }
    if (sort === "recent") {
      const leftAt = counts?.get(left.id)?.lastAt ?? null;
      const rightAt = counts?.get(right.id)?.lastAt ?? null;
      if (leftAt === null && rightAt !== null) return 1;
      if (rightAt === null && leftAt !== null) return -1;
      if (leftAt !== null && rightAt !== null && leftAt !== rightAt) {
        return leftAt < rightAt ? 1 : -1;
      }
      return byVersion(left, right);
    }
    return byVersion(left, right);
  });

  return rows;
}

/** 三种序里各自「最该先看」的那一条；空表返回 null。 */
export function topPlanId(
  plans: EditPlanViewDto[],
  counts: Map<string, PlanDeliveryCountDto> | null | undefined,
  sort: PlanSort,
): string | null {
  return sortPlans(plans, counts, sort)[0]?.id ?? null;
}
