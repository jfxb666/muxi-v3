import type { EditPlanViewDto, PlanDeliveryCountDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 跨计划的选择集与影响预检（SPEC-10 §25.113）。
 *
 * 为什么要先做「影响预检」而不是直接做批量按钮：批量操作的危险在于**一条一条看
 * 不出来它会对每条做什么**。三条选中项可能分别是「可交付」「待校验」「被拒」，
 * 同样的按钮在它们身上是三种结果。先把结论摆出来，再做批量，才不是赌博。
 */

export interface PlanImpact {
  /** 选中条数。 */
  total: number;
  /** 状态为 validated/locked，可以直接交付。 */
  deliverable: number;
  /** 状态为 draft：还没跑过完整校验。 */
  needsValidation: number;
  /** 状态为 rejected：校验未通过，交付一定失败。 */
  blocked: number;
  /** 有交付记录且失败次数 > 0。 */
  withFailures: number;
  /** 其中「还可以再试」的条数（失败次数 > 0 且至少同状态里没有成功压制）。 */
  retryableFailures: number;
  /** 一次都没交付过的条数——排进批量时它们大多是第一次真跑。 */
  neverDelivered: number;
}

const DELIVERABLE = new Set(["validated", "locked"]);

export function togglePlan(selected: string[], planId: string): string[] {
  return selected.includes(planId) ? selected.filter((id) => id !== planId) : [...selected, planId];
}

/**
 * 全选/清空**可见**的这批。
 * 只对传入的 id 生效：筛选之后「全选」不能把看不见的行也选上，否则批量操作
 * 的作用范围与用户眼前的东西不一致。
 */
export function toggleAll(selected: string[], visibleIds: string[]): string[] {
  const visible = new Set(visibleIds);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
  if (allSelected) return selected.filter((id) => !visible.has(id));
  const next = new Set(selected);
  for (const id of visibleIds) next.add(id);
  return [...next];
}

/** 选中集合的「大部分」——用于表头复选框的 checked/indeterminate。 */
export function selectionState(selected: string[], visibleIds: string[]): "none" | "some" | "all" {
  if (visibleIds.length === 0) return "none";
  const hits = visibleIds.filter((id) => selected.includes(id)).length;
  if (hits === 0) return "none";
  return hits === visibleIds.length ? "all" : "some";
}

export function selectionImpact(
  selected: EditPlanViewDto[],
  counts: Map<string, PlanDeliveryCountDto> | null | undefined,
): PlanImpact {
  const impact: PlanImpact = {
    total: selected.length,
    deliverable: 0,
    needsValidation: 0,
    blocked: 0,
    withFailures: 0,
    retryableFailures: 0,
    neverDelivered: 0,
  };
  for (const plan of selected) {
    if (DELIVERABLE.has(plan.status)) impact.deliverable += 1;
    else if (plan.status === "draft") impact.needsValidation += 1;
    else if (plan.status === "rejected") impact.blocked += 1;

    const record = counts?.get(plan.id) ?? null;
    if (!record || record.total === 0) {
      impact.neverDelivered += 1;
      continue;
    }
    if (record.failed > 0) {
      impact.withFailures += 1;
      // 「还可再试」= 有失败、且它不是「最后一次也失败到底」——这里用计数近似：
      // 只要该计划最近一次不是成功，就算还有重试空间（真正的闸门在服务端）。
      if (record.lastStatus !== "succeeded") impact.retryableFailures += 1;
    }
  }
  return impact;
}

/** 一句话说明「这批选中项会怎样」，按严重程度排序，不堆术语。 */
export function impactLine(impact: PlanImpact): string | null {
  if (impact.total === 0) return null;
  const parts: string[] = [`已选 ${impact.total} 条`];
  if (impact.deliverable > 0) parts.push(`可交付 ${impact.deliverable}`);
  if (impact.needsValidation > 0) parts.push(`待校验 ${impact.needsValidation}`);
  if (impact.blocked > 0) parts.push(`被拒 ${impact.blocked}（交付必然失败）`);
  if (impact.withFailures > 0) parts.push(`有失败记录 ${impact.withFailures}`);
  if (impact.retryableFailures > 0) parts.push(`其中可重试 ${impact.retryableFailures}`);
  if (impact.neverDelivered > 0) parts.push(`从未交付 ${impact.neverDelivered}`);
  return parts.join(" · ");
}

/** 选中项是否「全都具备交付前提」——批量交付按钮是否该亮。 */
export function allDeliverable(impact: PlanImpact): boolean {
  return impact.total > 0 && impact.deliverable === impact.total;
}
