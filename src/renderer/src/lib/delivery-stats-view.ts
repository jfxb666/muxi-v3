import type { DeliveryStatsDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 交付历史统计的呈现。
 *
 * 关键取舍：**样本不足时说「样本不足」，不显示百分比**。`successRate` 为 null 时
 * 若四舍五入成「100%」，用户会把「交过一次成功一次」当成稳定。
 */

export type StatsTone = "mint" | "warning" | "danger" | "neutral";

export function statsTone(stats: DeliveryStatsDto | null | undefined): StatsTone {
  if (!stats || stats.decided === 0) return "neutral";
  if (stats.successRate === null) return "neutral";
  if (stats.successRate >= 0.9) return "mint";
  if (stats.successRate >= 0.6) return "warning";
  return "danger";
}

export function statsLine(stats: DeliveryStatsDto | null | undefined): string | null {
  if (!stats || stats.total === 0) return null;
  const parts: string[] = [`交付 ${stats.total} 次`];
  const { succeeded = 0, failed = 0, cancelled = 0 } = stats.byStatus ?? {};
  if (succeeded > 0) parts.push(`成功 ${succeeded}`);
  if (failed > 0) parts.push(`失败 ${failed}`);
  if (cancelled > 0) parts.push(`取消 ${cancelled}`);
  if (stats.successRate === null) {
    parts.push(stats.decided === 0 ? "还没有判定过成败" : `样本不足（${stats.decided} 次判定）`);
  } else {
    parts.push(`成功率 ${Math.round(stats.successRate * 100)}%`);
  }
  return parts.join(" · ");
}
