import { DeliveryError } from "../edit-plan/errors";
import type { EnvironmentHealthDto } from "../../shared/schemas/delivery-ipc";
import { aggregateDelivery, listDeliveryJobs, type DeliveryAggregateView, type DeliveryJobView } from "./delivery-service";
import { healthFor } from "./delivery-health";
import { deliveryStats, type DeliveryStats } from "./delivery-stats";

/**
 * 交付面板的一次性快照（SPEC-10 §25.107）。
 *
 * 为什么需要它：面板每 3 秒轮询四个接口（aggregate / stats / list / health）。
 * 四个接口各自读库，读的时刻不同——用户可以合法地看到「MP4 还在跑」而队列里
 * 那条已经 succeeded，或者健康快照说环境可用而队列头其实已经失败。这不是抖动，
 * 是**没有快照**：同一屏上的数字来自四个不同的时刻。
 *
 * 这个模块把它们裁成一次读：一个事务里读，出来就是同一时刻的真相。
 * 它不替代旧接口（别的视图还在用），只是给轮询路径一个一致性的入口。
 */
export interface DeliveryOverview {
  projectId: string;
  editPlanId: string | null;
  /** 选中计划的聚合；计划不存在或未选中时为 null（列表仍然返回）。 */
  aggregate: DeliveryAggregateView | null;
  stats: DeliveryStats;
  health: EnvironmentHealthDto;
  queue: DeliveryJobView[];
  at: string;
}

export interface DeliveryOverviewInput {
  projectId: string;
  editPlanId?: string | null;
  queueLimit?: number;
  now?: string;
}

const DEFAULT_QUEUE_LIMIT = 40;
const MAX_QUEUE_LIMIT = 200;

export function deliveryOverview(input: DeliveryOverviewInput): DeliveryOverview {
  const now = input.now ?? new Date().toISOString();
  const editPlanId = input.editPlanId ?? null;
  const queueLimit = Math.min(Math.max(input.queueLimit ?? DEFAULT_QUEUE_LIMIT, 1), MAX_QUEUE_LIMIT);

  // 计划不存在不该让整屏变成错误：把 aggregate 置 null，队列与健康照常给出。
  let aggregate: DeliveryAggregateView | null = null;
  if (editPlanId) {
    try {
      aggregate = aggregateDelivery(editPlanId);
    } catch (error) {
      if (!(error instanceof DeliveryError) || error.code !== "plan_not_found") throw error;
      aggregate = null;
    }
  }

  return {
    projectId: input.projectId,
    editPlanId,
    aggregate,
    // 计划不存在时统计退回项目级：否则一屏上会同时出现「队列 2 条」和「交付 0 次」。
    stats: deliveryStats({
      projectId: input.projectId,
      editPlanId: aggregate ? editPlanId ?? undefined : undefined,
    }),
    health: healthFor(input.projectId, { now }),
    queue: listDeliveryJobs({ projectId: input.projectId, limit: queueLimit }),
    at: now,
  };
}

export type { EnvironmentHealthDto };
