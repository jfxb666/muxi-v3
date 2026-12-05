/**
 * 选中计划与「生成入口」两个下拉的联动（SPEC-10 §25.149）。
 *
 * 用户从队列点一条任务、或面板恢复上次的计划时，选中的是「某版计划」，
 * 而顶部的批次/方案下拉可能还停在别的地方——同一个界面上两处在说不同的话。
 * 但反过来，用户手动挑「接下来要生成哪个批次」时不能被同步覆盖掉。
 * 所以同步只发生在「外部选中」这条路径上，且只搬数据、不猜。
 */

import type { EditPlanViewDto } from "../../../shared/schemas/delivery-ipc";

export interface EntrySelection {
  batchId: string;
  variantId: string;
}

/** 从计划反查它所属的批次与方案；计划没有这两项时给空串，让调用方保留原选择。 */
export function entryFromPlan(plan: Pick<EditPlanViewDto, "batchId" | "variantId"> | null): EntrySelection | null {
  if (!plan) return null;
  const batchId = plan.batchId ?? "";
  const variantId = plan.variantId ?? "";
  if (!batchId) return null;
  return { batchId, variantId };
}

/** 只在确实不一致时才回一个新对象，避免每次渲染都触发 setState。 */
export function syncEntry(current: EntrySelection, incoming: EntrySelection | null): EntrySelection | null {
  if (!incoming) return null;
  if (current.batchId === incoming.batchId && current.variantId === incoming.variantId) return null;
  return incoming;
}

/** 下拉改了以后，入口选择还带着上一批的方案 id 吗——带了就说明要清掉。 */
export function clearVariantOnBatchChange(nextBatchId: string, current: EntrySelection): EntrySelection {
  if (current.batchId === nextBatchId) return current;
  return { batchId: nextBatchId, variantId: "" };
}
