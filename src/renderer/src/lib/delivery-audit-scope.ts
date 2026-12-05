import type { DeliveryAuditDto } from "../../../shared/schemas/delivery-ipc";

/** 自检结论总是属于某一个项目——带着项目一起存，才不会串台。 */
export interface ScopedAudit {
  projectId: string;
  audit: DeliveryAuditDto;
}

/**
 * 当前项目能用的自检结论（§26.77）。
 *
 * 面板只有一个 `audit` 状态位，而自检是按项目跑的：切到另一个项目后旧结论必须作废，
 * 否则 A 项目的残留会显示在 B 项目的面板上——用户会照着一份错的清单去删文件。
 */
export function auditFor(scope: ScopedAudit | null, projectId: string): DeliveryAuditDto | null {
  if (!scope) return null;
  return scope.projectId === projectId ? scope.audit : null;
}

/** 换了项目但手上还有上一份结论时，说明它为什么不显示了。 */
export function auditScopeNote(scope: ScopedAudit | null, projectId: string): string | null {
  if (!scope) return null;
  return scope.projectId === projectId ? null : "自检结论属于上一个项目，已隐藏：在新项目上重新自检";
}
