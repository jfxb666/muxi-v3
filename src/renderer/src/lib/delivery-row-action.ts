/**
 * 计划行尾的快捷交付按钮（SPEC-10 §25.154）。
 *
 * 顶部那个「开始交付」要对准选中的计划，用户先选中再点，两步里第一步是纯搬运。
 * 但快捷按钮不能绕过既有门槛：未校验、被拒、已取代的计划不给按钮，
 * 已有任务在跑的也不给——那不是「再交一次」，是「等它跑完」。
 */

import type { EditPlanViewDto, PlanDeliveryCountDto } from "../../../shared/schemas/delivery-ipc";

export type RowDeliveryActionKind = "start" | "blocked";

export interface RowDeliveryAction {
  kind: RowDeliveryActionKind;
  label: string;
  /** 不可点时说明为什么；可点时是提示语。 */
  reason: string;
}

const RUNNING = new Set(["queued", "running", "verifying"]);

export function rowDeliveryAction(
  plan: Pick<EditPlanViewDto, "status"> | null,
  counts: Pick<PlanDeliveryCountDto, "lastStatus" | "total"> | null | undefined,
): RowDeliveryAction | null {
  if (!plan) return null;
  if (plan.status === "draft") return { kind: "blocked", label: "先校验", reason: "这条计划还没通过校验，交付会被拒绝" };
  if (plan.status === "rejected") return { kind: "blocked", label: "先改", reason: "校验未通过，交付会被拒绝" };
  if (plan.status === "superseded") return { kind: "blocked", label: "已取代", reason: "有更新版本，交付旧版本没有意义" };
  if (counts && counts.lastStatus && RUNNING.has(counts.lastStatus)) {
    return { kind: "blocked", label: "在跑", reason: "这条计划已有任务在跑，等它结束" };
  }
  return {
    kind: "start",
    label: counts && counts.total > 0 ? "再交一次" : "交付",
    reason: counts && counts.total > 0 ? "重新交付这一版（同版本同产物会复用）" : "直接交付这一版计划",
  };
}
