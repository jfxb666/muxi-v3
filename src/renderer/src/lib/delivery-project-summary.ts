/**
 * 项目级交付摘要（SPEC-10 §25.150）。
 *
 * 用户不必进导出页才知道「这个项目有多少交付在跑 / 挂了几条 / 有几条能重试」。
 * 这里只做读数与措辞，不发请求：数据由调用方给，谁能取到什么是调用方的事。
 */

import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";

export interface ProjectDeliverySummary {
  total: number;
  running: number;
  failed: number;
  retryable: number;
  succeeded: number;
  line: string;
  tone: "danger" | "warning" | "mint" | "neutral";
}

const RUNNING = new Set(["queued", "running", "verifying"]);
// 取消是用户自己的决定，混进「失败」会让人以为系统出了问题。
const FAILED = new Set(["failed"]);

export function summarizeProjectDelivery(jobs: DeliveryJobViewDto[]): ProjectDeliverySummary {
  let running = 0;
  let failed = 0;
  let retryable = 0;
  let succeeded = 0;

  for (const job of jobs) {
    if (RUNNING.has(job.status)) running += 1;
    else if (job.status === "succeeded") succeeded += 1;
    else if (FAILED.has(job.status)) {
      failed += 1;
      // 可重试＝后端说可重试且还有次数；cancelled 也可以重试，但那是用户自己的决定，
      // 不该被算进「系统建议你重试」的数字里。
      if (job.error?.retryable && job.attempt < job.maxAttempts) retryable += 1;
    }
  }

  const total = jobs.length;
  const tone: ProjectDeliverySummary["tone"] =
    failed > 0 && retryable > 0 ? "danger" : failed > 0 ? "warning" : running > 0 ? "neutral" : total > 0 ? "mint" : "neutral";

  return { total, running, failed, retryable, succeeded, tone, line: summaryLine({ total, running, failed, retryable, succeeded }) };
}

/** 点「去处理」时带哪个计划：可重试的失败优先，其次任一失败，都没有则 null。 */
export function firstFailedPlanId(jobs: DeliveryJobViewDto[]): string | null {
  const failed = jobs.filter((job) => job.status === "failed");
  const retryable = failed.find((job) => job.error?.retryable && job.attempt < job.maxAttempts);
  return (retryable ?? failed[0])?.editPlanId ?? null;
}

function summaryLine(input: { total: number; running: number; failed: number; retryable: number; succeeded: number }): string {
  if (input.total === 0) return "还没有交付任务";
  const parts = [`${input.total} 条交付`];
  if (input.running > 0) parts.push(`${input.running} 条在跑`);
  if (input.succeeded > 0) parts.push(`${input.succeeded} 条成功`);
  if (input.failed > 0) parts.push(`${input.failed} 条失败`);
  if (input.retryable > 0) parts.push(`其中 ${input.retryable} 条可重试`);
  return parts.join(" · ");
}
