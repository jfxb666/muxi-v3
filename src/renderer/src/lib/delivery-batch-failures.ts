import type { DeliveryStartManyResultDto } from "../../../shared/schemas/delivery-ipc";

/** 这条失败「是环境的事」还是「这一条自己的事」。 */
export type FailureScope = "environment" | "this-plan";

export interface BatchFailureItem {
  editPlanId: string;
  /** 计划版本；计划已不在列表里时（被删/换库）为 null，不猜。 */
  planVersion: number | null;
  code: string;
  message: string;
  action: string;
  /** 同码是否也打中了别的计划：用于区分「环境坏了」与「这一条内容坏了」。 */
  shared: boolean;
  scope: FailureScope;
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
 * 按性质就该归到「环境」的错误码。
 *
 * 这些码一条出事往往条条出事：草稿库没有 5.9.x 模板、磁盘满、CLI 起不来。
 * 反过来 `budget_exceeded` / `spec_invalid` 天生是单条内容问题，即使两条同时超预算，
 * 也是各自超各自的——把它们说成「环境问题」会让用户去修不该修的东西。
 */
const ENVIRONMENT_CODES = new Set(["preflight_failed", "preflight_needs_ack", "disk_full"]);

/**
 * 批量交付失败清单（SPEC-10 §26.28 / §26.29）。
 *
 * 汇总行说「3 条没起来：先处理预检列出的环境项」，用户仍不知道是哪三条；
 * 知道是哪三条之后，还要知道「是环境坏了，还是这三条各自坏了」。
 */
export function batchFailureItems(
  result: Pick<DeliveryStartManyResultDto, "failed">,
  plans: Array<{ id: string; planVersion: number }>
): BatchFailureItem[] {
  const versions = new Map(plans.map((plan) => [plan.id, plan.planVersion]));
  const hitsPerCode = new Map<string, number>();
  for (const failure of result.failed) {
    hitsPerCode.set(failure.code, (hitsPerCode.get(failure.code) ?? 0) + 1);
  }
  return result.failed.map((failure) => {
    const shared = (hitsPerCode.get(failure.code) ?? 1) > 1;
    return {
      editPlanId: failure.editPlanId,
      planVersion: versions.get(failure.editPlanId) ?? null,
      code: failure.code,
      message: failure.message,
      action: ACTIONS[failure.code] ?? "查看错误信息",
      shared,
      // 环境码打中多条 → 环境；环境码只打中一条 → 仍归环境但由文案说明「先看这一条」。
      scope: ENVIRONMENT_CODES.has(failure.code) ? "environment" : "this-plan",
    };
  });
}

/**
 * 清单行末尾那句判断。
 *
 * 只有两条信息同时成立才敢说「多条一起坏，是环境」：错误码本身属环境类，且确实打中多条。
 * 少任何一个条件都退回「先看这一条」——把一条内容问题说成环境问题，用户会去改环境。
 */
export function failureScopeText(item: Pick<BatchFailureItem, "scope" | "shared">): string {
  if (item.scope === "environment") {
    return item.shared ? "多条同时坏：先修环境，不必逐条改内容" : "环境类问题：先看这条的预检，再看要不要改内容";
  }
  return item.shared ? "多条都栽在同一处：逐条看，改动会各不相同" : "这一条自己的问题";
}
