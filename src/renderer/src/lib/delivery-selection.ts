/**
 * 选中计划与队列对齐（SPEC-10 §25.147）。
 *
 * 点计划表的一行，上方卡片变了，但队列里那几行可能已经滚出视野——
 * 两处视线对不上，用户会以为「这个计划没有任务」。
 * 做法是把选中的计划稳定置顶（不改变各自组内顺序），而不是排序整个队列。
 */

import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";

export function prioritizeSelected(jobs: DeliveryJobViewDto[], selectedPlanId: string): DeliveryJobViewDto[] {
  if (!selectedPlanId) return jobs;
  const picked = jobs.filter((job) => job.editPlanId === selectedPlanId);
  if (picked.length === 0) return jobs;
  const rest = jobs.filter((job) => job.editPlanId !== selectedPlanId);
  return [...picked, ...rest];
}

/** 选中的计划在队列里有多少条任务；0 表示这个计划还没开始交付。 */
export function selectedRowCount(jobs: DeliveryJobViewDto[], selectedPlanId: string): number {
  if (!selectedPlanId) return 0;
  return jobs.filter((job) => job.editPlanId === selectedPlanId).length;
}

/** 置顶这件事要说出来，否则用户以为队列顺序本来如此。 */
export function selectionNote(count: number): string | null {
  if (count <= 0) return null;
  return `选中的计划有 ${count} 条任务，已置顶`;
}
