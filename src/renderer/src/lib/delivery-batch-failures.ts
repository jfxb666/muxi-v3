import type { DeliveryStartManyResultDto } from "../../../shared/schemas/delivery-ipc";

export interface BatchFailureItem {
  editPlanId: string;
  /** 计划版本；计划已不在列表里时（被删/换库）为 null，不猜。 */
  planVersion: number | null;
  code: string;
  message: string;
  action: string;
}

const ACTIONS: Record<string, string> = {
  preflight_failed: "先处理预检列出的环境项",
  preflight_needs_ack: "确认预检提醒后再交",
  invalid_state: "计划状态已变，刷新后重试",
  budget_exceeded: "超出批次时长预算，回去调片段",
  spec_invalid: "计划内容不合法，需要重新生成",
  plan_not_found: "计划已不存在",
};

/**
 * 批量交付失败清单（SPEC-10 §26.28）。
 *
 * 汇总行说「3 条没起来：先处理预检列出的环境项」，用户仍不知道是哪三条。
 * 这里逐条给出：第几版、错误码、原始消息、下一步动作。消息是**服务端原文**，
 * 便于贴进对话；动作是我们给的判断，两者分开不混。
 */
export function batchFailureItems(
  result: Pick<DeliveryStartManyResultDto, "failed">,
  plans: Array<{ id: string; planVersion: number }>
): BatchFailureItem[] {
  const versions = new Map(plans.map((plan) => [plan.id, plan.planVersion]));
  return result.failed.map((failure) => ({
    editPlanId: failure.editPlanId,
    planVersion: versions.get(failure.editPlanId) ?? null,
    code: failure.code,
    message: failure.message,
    action: ACTIONS[failure.code] ?? "查看错误信息",
  }));
}
