import type { DeliveryJobViewDto } from "@shared/schemas/delivery-ipc";
import { environmentCheckForCode } from "@shared/delivery-environment";
import type { EnvEscalation } from "./delivery-env-escalation";

/**
 * 重试前先认环境（SPEC-10 §26.30）。
 *
 * 「重试可重试的失败件」原本把环境卡住的那几条一起排队：草稿库没有 5.9 模板时，
 * `capcut_lint_failed` 重跑必然还是同一个错，白白多耗三次尝试，还把队列堵住。
 *
 * 这里不重复实现「什么算环境」——判定来自 §25.139 的升级信号（同一个检查项反复失败），
 * 只把落在那个检查项上的错误码挑出来交给服务端跳过。
 */
export function environmentSkipCodes(
  jobs: DeliveryJobViewDto[],
  escalation: EnvEscalation | null
): string[] {
  if (!escalation) return [];
  const codes = new Set<string>();
  for (const job of jobs) {
    const code = job.error?.code;
    if (!code || job.status !== "failed") continue;
    if (environmentCheckForCode(code)?.id === escalation.checkId) codes.add(code);
  }
  return [...codes].sort();
}

export interface RetrySplit {
  /** 真正值得重试的条数（可重试、次数没用尽、环境没挡住）。 */
  retryable: number;
  /** 想重试但被环境挡住的条数。 */
  blocked: number;
  skipCodes: string[];
}

export function retrySplit(jobs: DeliveryJobViewDto[], escalation: EnvEscalation | null): RetrySplit {
  const skipCodes = environmentSkipCodes(jobs, escalation);
  const skip = new Set(skipCodes);
  let retryable = 0;
  let blocked = 0;
  for (const job of jobs) {
    const code = job.error?.code;
    const candidate =
      job.status === "failed" && job.error?.retryable === true && job.attempt < job.maxAttempts && Boolean(code);
    if (!candidate) continue;
    if (code && skip.has(code)) blocked += 1;
    else retryable += 1;
  }
  return { retryable, blocked, skipCodes };
}

/** 按钮文案：被跳过的条数要写在按钮上，否则用户以为只排了这些。 */
export function retryButtonLabel(split: RetrySplit): string {
  if (split.blocked === 0) return split.retryable === 0 ? "重试失败件" : `重试可重试的失败件（${split.retryable}）`;
  if (split.retryable === 0) return `先修环境（${split.blocked} 条被挡住，重试无效）`;
  return `重试 ${split.retryable} 条（跳过 ${split.blocked} 条环境类）`;
}
