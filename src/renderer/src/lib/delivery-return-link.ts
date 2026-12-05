import type { DeliveryEntry } from "./delivery-deep-link";

/**
 * 交付链路的「回去」入口（§26.53）。
 *
 * 批次页 → 导出页、概览页 → 自检，这两条都是「过去」；但看完之后要回任务或批次继续处理，
 * 现在只能靠浏览器后退——后退会丢掉选中状态，也退不到「另一个页面」。
 *
 * 这里给的是稳定的目标地址，不猜历史：项目流程 / 任务 / 批次，三个用户真会回去的地方。
 */
export interface ReturnLink {
  key: "workflow" | "tasks" | "batches";
  label: string;
  to: string;
}

const LABELS: Record<ReturnLink["key"], string> = {
  workflow: "项目流程",
  tasks: "任务",
  batches: "批次",
};

export function returnLinks(projectId: string): ReturnLink[] {
  if (!projectId) return [];
  const base = `/project/${encodeURIComponent(projectId)}`;
  return (["workflow", "tasks", "batches"] as const).map((key) => ({
    key,
    label: LABELS[key],
    to: `${base}/${key}`,
  }));
}

/**
 * 说明「你是从哪儿过来的、回去看什么」。
 *
 * 自检入口尤其需要：用户是被概览卡送过来的，看完问题后该回任务页处理，而不是留在导出页。
 */
export function returnNote(entry: DeliveryEntry): string {
  if (entry.audit) return "这是自检结果：问题清单在上方，处理完回任务或批次继续。";
  if (entry.variantId) return "从批次页过来：这一版的计划没生成时可以在这里生成。";
  if (entry.planId) return "从计划列表过来：可以直接对这一版发起交付。";
  return "";
}
