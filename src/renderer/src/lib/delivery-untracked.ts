/**
 * 筛选时的提醒：队列里没有任务的计划（SPEC-10 §25.146）。
 *
 * 队列只装「交过的活」，刚生成、还没点「开始交付」的计划不在里面。
 * 一旦按档筛选，这些计划不出现在任何档里，用户会以为它们消失了；
 * 这句话把它们和「被筛掉了」区分开。
 */

import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";
import type { PlanView } from "./delivery-plan-view";

/** 当前筛选中看不到、且从未进过队列的计划数。 */
export function untrackedPlans(
  plans: Array<{ id: string }>,
  jobs: DeliveryJobViewDto[],
  view: PlanView | null,
): number {
  if (!view) return 0;
  const tracked = new Set(jobs.map((job) => job.editPlanId));
  return plans.filter((plan) => !tracked.has(plan.id)).length;
}

/** 一句话提醒；没有这类计划时返回 null，不渲染空提示。 */
export function untrackedNote(count: number): string | null {
  if (count <= 0) return null;
  return `另有 ${count} 个计划还没交过，不在上面任何一档里`;
}
