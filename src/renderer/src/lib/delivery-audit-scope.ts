import type { DeliveryAuditDto } from "../../../shared/schemas/delivery-ipc";

/** 自检结论总是属于某一个项目——带着项目与时刻一起存，才不会串台或撒谎。 */
export interface ScopedAudit {
  projectId: string;
  audit: DeliveryAuditDto;
  /** 这次自检是什么时候跑的（本地时钟 ISO）。 */
  ranAt: string;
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

/**
 * 这份自检有多旧（§26.78）。
 *
 * 自检不会自己刷新：用户删完文件、改完计划，面板上还是旧结论。让他看得见「自检于 12 分钟前」，
 * 比在角落写一句「结果仅供参考」有用。时间不可解析时返回 null（不猜）。
 */
export function auditAgeNote(scope: ScopedAudit | null, projectId: string, nowMs: number): string | null {
  if (!scope || scope.projectId !== projectId) return null;
  const ranAt = Date.parse(scope.ranAt);
  if (Number.isNaN(ranAt)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - ranAt) / 60_000));
  if (minutes < 1) return "自检于刚刚";
  if (minutes < 60) return `自检于 ${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `自检于 ${hours} 小时前`;
  return `自检于 ${Math.floor(hours / 24)} 天前`;
}
