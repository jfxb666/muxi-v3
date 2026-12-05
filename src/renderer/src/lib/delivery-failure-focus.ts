import type { DeliveryJobViewDto } from "@shared/schemas/delivery-ipc";

/**
 * 从失败任务里取出「是哪一段坏了」。
 *
 * 失败详情有两条路：`delivery_events` 的 `failed.payload.details`（诊断包读）与
 * `checks_json.facts.errorDetails`（列表读）。界面走后者，免得为了一行提示再跑一次诊断。
 *
 * 只认 0 起的整数：`-1`、`1.5`、字符串段号都不算数——宁可不说，也不要说错段。
 */
export function failureSegmentIndex(job: DeliveryJobViewDto | null | undefined): number | null {
  if (!job || job.status !== "failed") return null;
  const facts = job.facts as { errorDetails?: unknown } | null | undefined;
  const details = facts?.errorDetails as { segmentIndex?: unknown } | null | undefined;
  const index = details?.segmentIndex;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return null;
  return index;
}

/** 卡片上的那句话：段号是 0 起的内部下标，给人看要 +1。 */
export function failureFocusText(index: number | null): string | null {
  if (index === null) return null;
  return `坏在第 ${index + 1} 段：改这一段再交付，不用整批重来`;
}
