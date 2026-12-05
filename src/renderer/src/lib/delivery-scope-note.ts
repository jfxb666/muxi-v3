import type { ProjectDeliverySummary } from "./delivery-project-summary";

/**
 * 同一页面上两套数字的边界（§26.54）。
 *
 * 任务页顶部「失败 / 取消」数的是**渲染任务**（编码成片），下面的交付摘要数的是
 * **交付任务**（CEP → MP4 / 剪映草稿）。两者互不包含：渲染成功但草稿交付失败是常态，
 * 渲染失败时也可能压根没有交付任务。
 *
 * 两个数字挨着放而不说明范围，用户会当成同一件事的两种说法，进而认为其中一个是坏的。
 */
export function deliveryScopeLabel(summary: ProjectDeliverySummary): string {
  return summary.total === 0 ? "还没有交付任务" : `交付任务 ${summary.total} 条`;
}

export function crossScopeNote(renderFailed: number, deliveryFailed: number): string | null {
  if (renderFailed <= 0 && deliveryFailed <= 0) return null;
  const parts: string[] = [];
  if (renderFailed > 0) parts.push(`渲染失败 ${renderFailed} 条`);
  if (deliveryFailed > 0) parts.push(`交付失败 ${deliveryFailed} 条`);
  if (parts.length === 1) return `${parts[0]}（上面另一项为空是正常的：两类任务互不包含）`;
  return `${parts.join(" · ")}：前者是编码，后者是草稿或成片交付，互不包含`;
}
