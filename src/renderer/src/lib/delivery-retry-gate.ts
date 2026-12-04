import type { DeliveryJobViewDto, EnvironmentHealthDto } from "../../../shared/schemas/delivery-ipc";
import { environmentCheckForCode, environmentCheckLabel } from "../../../shared/delivery-environment";
import type { EnvEscalation } from "./delivery-env-escalation";
import { retryableFailedJobs } from "./delivery-queue";

/**
 * 「重试」按钮该不该立刻执行（SPEC-10 §25.140）。
 *
 * 环境项没解决时，重试只会把同一个失败再走一遍：用户点三次，得到三次相同结果，
 * 然后开始怀疑按钮坏了。按钮此刻该做的不是重试，而是把那句动作摆到它旁边。
 */

export type RetryGateKind = "ready" | "blocked_by_preflight" | "blocked_by_environment";

export interface RetryGate {
  kind: RetryGateKind;
  /** 按钮文案；`ready` 时带条数。 */
  label: string;
  /** 点击时的说明；`ready` 时为 `null`。 */
  note: string | null;
  /** 卡在同一环境项下的可重试失败条数。 */
  blockedCount: number;
}

/** 可重试失败按环境项分组——只在环境类错误码上有分组。 */
function groupRetryableByCheck(jobs: DeliveryJobViewDto[]): Map<string, number> {
  const grouped = new Map<string, number>();
  for (const job of retryableFailedJobs(jobs)) {
    const ref = environmentCheckForCode(job.error?.code);
    if (!ref) continue;
    grouped.set(ref.id, (grouped.get(ref.id) ?? 0) + 1);
  }
  return grouped;
}

export function retryGate(input: {
  jobs: DeliveryJobViewDto[];
  health?: EnvironmentHealthDto | null;
  escalation?: EnvEscalation | null;
}): RetryGate {
  const retryable = retryableFailedJobs(input.jobs).length;
  const ready: RetryGate = { kind: "ready", label: `重试可重试的失败件（${retryable}）`, note: null, blockedCount: 0 };
  if (retryable === 0) return { ...ready, label: "没有可重试的失败件" };

  const grouped = groupRetryableByCheck(input.jobs);
  const failing = input.health?.state === "blocked" ? input.health.fails : [];

  // 预检已经点名的问题优先：它有 message，能直接说清哪里不对。
  for (const check of failing) {
    const blocked = grouped.get(check.id) ?? 0;
    if (blocked === 0) continue;
    return {
      kind: "blocked_by_preflight",
      label: `先处理「${environmentCheckLabel(check.id)}」（${blocked} 条卡在这里）`,
      note: `预检说「${check.message}」；这一项没解决，重试只会重复同一次失败`,
      blockedCount: blocked,
    };
  }

  // 预检结论可能过期或没跑过；重复失败本身就是证据。
  if (input.escalation) {
    const blocked = grouped.get(input.escalation.checkId) ?? 0;
    if (blocked > 0) {
      return {
        kind: "blocked_by_environment",
        label: `先处理「${input.escalation.label}」（${blocked} 条卡在这里）`,
        note: input.escalation.action,
        blockedCount: blocked,
      };
    }
  }

  return ready;
}
