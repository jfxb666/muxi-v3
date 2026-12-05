import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 计划级分档（SPEC-10 §25.144/§25.145）。
 *
 * 任务行是单目标的，计划级结论只能从任务行推：这是唯一的分类口径，
 * 队列汇总的数字与「点进去只看这一档」的筛选都从它来，避免两处各判一次。
 */

export type PlanBucket = "allSucceeded" | "partial" | "failed" | "inFlight";

export const PLAN_BUCKET_COPY: Record<PlanBucket, string> = {
  allSucceeded: "全部成功",
  partial: "部分成功",
  failed: "失败",
  inFlight: "在跑",
};

export interface PlanBucketView {
  bucket: PlanBucket;
  planIds: string[];
}

function bucketOf(statuses: string[]): PlanBucket | null {
  if (statuses.some((status) => status === "queued" || status === "running" || status === "verifying")) {
    return "inFlight";
  }
  if (statuses.every((status) => status === "succeeded")) return "allSucceeded";
  if (statuses.includes("succeeded") && statuses.includes("failed")) return "partial";
  if (statuses.includes("failed")) return "failed";
  return null;
}

/** 按计划分组后分档；空档不返回，顺序固定（成功 → 部分 → 失败 → 在跑）。 */
export function planBuckets(jobs: DeliveryJobViewDto[]): PlanBucketView[] {
  const byPlan = new Map<string, string[]>();
  for (const job of jobs) {
    const statuses = byPlan.get(job.editPlanId) ?? [];
    statuses.push(job.status);
    byPlan.set(job.editPlanId, statuses);
  }
  const groups: Record<PlanBucket, string[]> = { allSucceeded: [], partial: [], failed: [], inFlight: [] };
  for (const [planId, statuses] of byPlan) {
    const bucket = bucketOf(statuses);
    if (bucket) groups[bucket].push(planId);
  }
  return (["allSucceeded", "partial", "failed", "inFlight"] as const)
    .filter((bucket) => groups[bucket].length > 0)
    .map((bucket) => ({ bucket, planIds: groups[bucket] }));
}

/** 只看某一档，或只看某一个计划。 */
export type PlanView = { kind: "bucket"; bucket: PlanBucket } | { kind: "plan"; planId: string };

export function planViewJobs(jobs: DeliveryJobViewDto[], view: PlanView | null): DeliveryJobViewDto[] {
  if (!view) return jobs;
  if (view.kind === "plan") return jobs.filter((job) => job.editPlanId === view.planId);
  const ids = new Set(
    planBuckets(jobs)
      .filter((group) => group.bucket === view.bucket)
      .flatMap((group) => group.planIds),
  );
  return jobs.filter((job) => ids.has(job.editPlanId));
}

/** 筛选中/清除条的文案：说清现在只看什么、涉及几个计划。 */
/**
 * 点计划档按钮后的视图（§26.143）。
 *
 * 档比「只看这一组」宽：档能一次命中好几份计划，组只命中一份。两个同时开着时，
 * 点档得到的是交集——常常是空的，而按钮上的数字是全队列算的（`planBuckets(jobs)`），
 * 于是「点了显示 0 条」被读成「这一档坏了」。所以选档即收起更窄的那一层（组），
 * 单点同一档仍是取消。
 */
/**
 * 点组头后的视图（§26.144）。
 *
 * 「只看某一组」与「只看某个计划」是同一件事：原来用两个字段（`planOnly` 与
 * `planView.kind:"plan"`）表达，界面上只产出一个，另一个只能靠记忆文件里残存——
 * 现在统一成 `planView`，点同一组再点取消。
 */
/**
 * 「只看某一组」指向的计划已经不在队列里时返回它，否则 null（§26.145）。
 *
 * 队列是快照数据：重试/重建会换行，切换项目会整批换掉。此时筛选还在、
 * 列表却是空的——用户看到「只看 …a4xb6t」和一片空白，以为队列坏了。
 * 这里只负责**判断**，清不清由界面决定（自动清掉会让人不知道发生了什么）。
 */
export function stalePlanView(view: PlanView | null, jobs: readonly { editPlanId: string }[]): PlanView | null {
  if (!view || view.kind !== "plan") return null;
  return jobs.some((job) => job.editPlanId === view.planId) ? null : view;
}

export function togglePlanView(current: PlanView | null, planId: string): PlanView | null {
  if (current?.kind === "plan" && current.planId === planId) return null;
  return { kind: "plan", planId };
}

export function toggleBucketView(current: PlanView | null, bucket: PlanBucket): PlanView | null {
  if (current?.kind === "bucket" && current.bucket === bucket) return null;
  return { kind: "bucket", bucket };
}

export function planViewLabel(view: PlanView, jobs: DeliveryJobViewDto[]): string {
  if (view.kind === "plan") return "只看 …" + view.planId.slice(-6);
  const group = planBuckets(jobs).find((item) => item.bucket === view.bucket);
  const count = group?.planIds.length ?? 0;
  return `只看${PLAN_BUCKET_COPY[view.bucket]}（${count} 个计划）`;
}

/** 从交付足迹推它该落到哪一档（§25.153）：点徽标直接筛，不必先看再切。 */
export function bucketForCounts(count: { total: number; succeeded: number; failed: number } | null | undefined): PlanBucket | null {
  if (!count || count.total <= 0) return null;
  if (count.failed > 0) return "failed";
  if (count.succeeded >= count.total) return "allSucceeded";
  return "partial";
}

/**
 * 版本单元格的 title（§26.19）：把「这一版取代了谁」和「锁没锁」写进悬浮说明。
 *
 * 这两条一直躺在 DTO 里没被用过（`supersedesPlanId` / `lockedAt`）——它们不是没用，
 * 是行里放不下。悬浮说明正好是放「一句话来龙去脉」的地方。
 */
export function planVersionTitle(row: {
  planVersion: number;
  status: string;
  isHead: boolean;
  supersedesPlanId: string | null;
  lockedAt: string | null;
}): string {
  const parts = [`v${row.planVersion}`, row.status, row.isHead ? "当前版本" : "历史"];
  if (row.supersedesPlanId) parts.push(`取代 ${row.supersedesPlanId.slice(0, 13)}…`);
  if (row.lockedAt) parts.push(`锁定于 ${row.lockedAt.slice(0, 16).replace("T", " ")}`);
  return parts.join(" · ");
}

/** 行内「锁」标记：锁定的版本内容不再变，这一点值得在列表里一眼看见。 */
export function planLockBadge(lockedAt: string | null): { label: string; title: string } | null {
  if (!lockedAt) return null;
  return { label: "锁", title: `内容已锁定于 ${lockedAt.slice(0, 16).replace("T", " ")}，只能通过新版本改` };
}
