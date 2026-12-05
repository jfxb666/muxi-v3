import type { DeliveryJobViewDto, EditPlanViewDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 「重建这一批里失败的」候选计算。
 *
 * 判断依据只看**每条计划最近的那次交付**：同一个计划可以交过很多次（同 `deliveryKey` 复用行，
 * 或 `recreate` 换新行），早先的失败如果后来成功过，再重建就是把已经好的东西推倒重来。
 *
 * 只挑可交付状态（`validated` / `locked`）：`draft` 没校验、`rejected` 有硬伤、`superseded`
 * 已过期，重建它们只是把同一个问题再跑一遍。
 */
export interface RecreateCandidate {
  planId: string;
  planVersion: number;
  /** 最近一次交付的状态与次数，用于向用户解释「为什么挑中它」。 */
  attempt: number;
  maxAttempts: number;
  exhausted: boolean;
}

const DELIVERABLE = new Set(["validated", "locked"]);

export function recreateCandidates(plans: EditPlanViewDto[], jobs: DeliveryJobViewDto[]): RecreateCandidate[] {
  const latest = new Map<string, DeliveryJobViewDto>();
  for (const job of jobs) {
    const current = latest.get(job.editPlanId);
    if (!current || job.createdAt > current.createdAt) latest.set(job.editPlanId, job);
  }

  const candidates: RecreateCandidate[] = [];
  for (const plan of plans) {
    if (!DELIVERABLE.has(plan.status)) continue;
    const job = latest.get(plan.id);
    if (!job || job.status !== "failed") continue;
    candidates.push({
      planId: plan.id,
      planVersion: plan.planVersion,
      attempt: job.attempt,
      maxAttempts: job.maxAttempts,
      exhausted: job.attempt >= job.maxAttempts,
    });
  }
  return candidates;
}

export function recreateNote(candidates: RecreateCandidate[]): string {
  if (candidates.length === 0) return "";
  const exhausted = candidates.filter((item) => item.exhausted).length;
  const tail = exhausted > 0 ? `，其中 ${exhausted} 条次数已用尽` : "";
  return `重建 ${candidates.length} 条失败任务${tail}：换新任务、尝试次数从头计，规格与档位不变。`;
}
