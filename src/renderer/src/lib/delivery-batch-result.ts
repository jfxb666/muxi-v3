/**
 * 批量交付的「哪几条起来了、哪几条为什么没起来」（SPEC-10 §25.156）。
 *
 * 批量接口按计划逐条返回结果，界面却常常只报「成功/失败」。
 * 局部成功是常态：要把没起来的那几条按原因归组，让用户知道下一步该干什么，
 * 而不是只知道「有 2 条失败了」。
 */

import type { DeliveryStartManyResultDto } from "../../../shared/schemas/delivery-ipc";

export type BatchFailureGroup = {
  code: string;
  count: number;
  /** 该原因的一句话动作，来自交付错误码的既有文案体系。 */
  action: string;
  planIds: string[];
};

export type BatchStartSummary = {
  started: number;
  failed: number;
  line: string;
  tone: "mint" | "warning" | "danger";
  groups: BatchFailureGroup[];
};

const ACTIONS: Record<string, string> = {
  preflight_failed: "先处理预检列出的环境项",
  preflight_needs_ack: "确认预检提醒后再交",
  invalid_state: "计划状态已变，刷新后重试",
  budget_exceeded: "超出批次时长预算，回去调片段",
  spec_invalid: "计划内容不合法，需要重新生成",
  plan_not_found: "计划已不存在",
  disk_full: "清理磁盘后重试",
};

export function summarizeBatchStart(result: Pick<DeliveryStartManyResultDto, "started" | "failed">): BatchStartSummary {
  const byCode = new Map<string, BatchFailureGroup>();
  for (const failure of result.failed) {
    const group = byCode.get(failure.code) ?? {
      code: failure.code,
      count: 0,
      action: ACTIONS[failure.code] ?? "查看错误信息",
      planIds: [],
    };
    group.count += 1;
    group.planIds.push(failure.editPlanId);
    byCode.set(failure.code, group);
  }
  const groups = [...byCode.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));

  const started = result.started.length;
  const failed = result.failed.length;
  const tone: BatchStartSummary["tone"] = failed === 0 ? "mint" : started === 0 ? "danger" : "warning";

  if (failed === 0) {
    return { started, failed, tone, groups, line: `已为 ${started} 条计划排队交付` };
  }
  if (started === 0) {
    return { started, failed, tone, groups, line: `${failed} 条都没起来：${groups[0]!.action}` };
  }
  const detail = groups.map((group) => `${group.count} 条${group.action}`).join("、");
  return { started, failed, tone, groups, line: `${started} 条已排队 · ${failed} 条没起来（${detail}）` };
}
