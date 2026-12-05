import type { EditPlanViewDto } from "@shared/schemas/delivery-ipc";

export interface RevisionHandoff {
  planId: string;
  planVersion: number;
  status: EditPlanViewDto["status"];
}

/**
 * 改版成功后该说什么。
 *
 * 之前只弹一句「已保存 v3，可以点开始交付」——用户得自己滚回卡片再点一次。
 * 这里把「下一步」变成条带上的一个按钮：保存 → 交付是同一次意图的两半。
 *
 * 只有 `validated` / `locked` 才给「用新版交付」：`rejected` 的点下去必然被服务端拒，
 * 那种按钮只会教用户不信按钮。
 */
export function revisionHandoffText(handoff: RevisionHandoff | null): string | null {
  if (!handoff) return null;
  if (handoff.status === "validated" || handoff.status === "locked") {
    return `已保存 v${handoff.planVersion}：用这一版交付。旧版本在保存时就已标为已取代，交付它会被服务端拒绝。`;
  }
  if (handoff.status === "rejected") {
    return `已保存 v${handoff.planVersion}，但校验没通过：先按上面的原因改，改完再交付。`;
  }
  return `已保存 v${handoff.planVersion}（${handoff.status}）：确认状态后再交付。`;
}

/** 条带上是否给「用新版交付」按钮。 */
export function revisionCanDeliver(handoff: RevisionHandoff | null): boolean {
  return Boolean(handoff && (handoff.status === "validated" || handoff.status === "locked"));
}
