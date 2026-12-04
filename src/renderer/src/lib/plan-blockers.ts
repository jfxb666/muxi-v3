import type { EditPlanViewDto, PlanCheckDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 计划表里那一枚状态 chip 只说「rejected」，不说「为什么」。
 *
 * 用户看到 rejected 之后有两条路：点「校验」重跑一遍（多一次往返，而且对
 * `batch_duration_window` 这种「方案本身就超预算」的失败毫无新信息），或者干脆
 * 换一条方案重来（把本来可以修的片段丢掉）。真正的答案早就存在 `plan.checks`
 * 里——它随计划一起返回，只是没人展示。
 */
export interface PlanBlocker {
  id: string;
  level: string;
  message: string;
}

/** 只有 `fail` 是阻断；`warn` 不拦交付（例如素材尺寸被缩放过）。 */
export function planBlockers(plan: Pick<EditPlanViewDto, "checks">): PlanBlocker[] {
  return plan.checks
    .filter((check: PlanCheckDto) => check.status === "fail")
    .map((check) => ({ id: check.id, level: check.level, message: check.message }));
}

/**
 * 一行话解释「为什么不能交付」；没有阻断项时返回 `null`，让调用点能区分
 * 「没问题」与「有问题但说不出来」。
 */
export function blockerLine(plan: Pick<EditPlanViewDto, "checks">): string | null {
  const blockers = planBlockers(plan);
  if (blockers.length === 0) return null;
  const head = blockers[0]!;
  const suffix = blockers.length > 1 ? `（共 ${blockers.length} 项）` : "";
  return `${head.id}：${head.message}${suffix}`;
}

/**
 * 值得占据表格行高度去提示的计划：`rejected`（一定不能交付）与 `draft`（还没校验，
 * 可能不能交付）。`validated`/`locked` 即使带 warn 也不提示——那是正常可交付状态，
 * 提示只会变成噪音；`superseded` 是历史，提示它没有意义。
 */
export function planNeedsAttention(plan: Pick<EditPlanViewDto, "status">): boolean {
  return plan.status === "rejected" || plan.status === "draft";
}
