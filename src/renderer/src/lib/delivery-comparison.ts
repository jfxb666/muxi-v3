import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 「这次失败」与「上次成功」的对照（SPEC-10 §25.138）。
 *
 * 一张失败卡片只能说明这次没跑通，说明不了该往哪修。真正决定方向的是上一跳：
 * 同一份内容上次成功过，那环境/端口更可疑；内容在这之间改过，那先怀疑自己刚改的东西。
 * 这条信息本来就在库里（同一计划的历史任务），只是从来没被摆在一起。
 */

/** 同一计划、同一目标、创建时间更早的最近一次成功。 */
export function previousSuccess(
  jobs: DeliveryJobViewDto[],
  job: DeliveryJobViewDto | null | undefined,
): DeliveryJobViewDto | null {
  if (!job) return null;
  const created = Date.parse(job.createdAt);
  let best: DeliveryJobViewDto | null = null;
  for (const candidate of jobs) {
    if (candidate.id === job.id) continue;
    if (candidate.editPlanId !== job.editPlanId) continue;
    if (candidate.target !== job.target) continue;
    if (candidate.status !== "succeeded") continue;
    const at = Date.parse(candidate.createdAt);
    // 时间不可解析时不参与排序比较，避免把「更晚的成功」当成上一次。
    if (Number.isFinite(created) && Number.isFinite(at) && at >= created) continue;
    const bestAt = best ? Date.parse(best.createdAt) : Number.NaN;
    if (!best || !Number.isFinite(bestAt) || bestAt < at) best = candidate;
  }
  return best;
}

function elapsedSeconds(startedAt: string | null, finishedAt: string | null): number | null {
  if (!startedAt || !finishedAt) return null;
  const started = Date.parse(startedAt);
  const finished = Date.parse(finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) return null;
  return Math.round((finished - started) / 100) / 10;
}

/**
 * 一句话对照。三种结论必须分开说，因为下一步动作不同：
 * - 同一版本成功过 → 环境可疑；
 * - 内容改过 → 先看改动；
 * - 判别不出（缺指纹） → 只说「有上一次成功」，不替用户下结论。
 */
export function comparisonNote(
  jobs: DeliveryJobViewDto[],
  job: DeliveryJobViewDto | null | undefined,
): string | null {
  const previous = previousSuccess(jobs, job);
  if (!previous || !job) return null;
  const seconds = elapsedSeconds(previous.startedAt, previous.finishedAt);
  const version = `v${previous.planVersion ?? "?"}`;
  const when = seconds === null ? "上次成功过" : `上次成功用时 ${seconds}s`;

  if (previous.specSha256 === job.specSha256) {
    return `${version} 同一内容 ${when}：这次失败更像环境或端口问题，不是内容问题`;
  }
  if (previous.specSha256 && job.specSha256) {
    return `${version} 成功过（内容已改）：先确认这次的改动是不是改坏了`;
  }
  return `${version} ${when}，但两次的指纹不全，无法判断内容是否相同`;
}
