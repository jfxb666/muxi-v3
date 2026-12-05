import type { DeliveryStatsDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 交付历史统计的呈现。
 *
 * 关键取舍：**样本不足时说「样本不足」，不显示百分比**。`successRate` 为 null 时
 * 若四舍五入成「100%」，用户会把「交过一次成功一次」当成稳定。
 */

export type StatsTone = "mint" | "warning" | "danger" | "neutral";

/**
 * 统计口径说明（§26.116）。
 *
 * 计数在服务端按**全部交付记录**聚合，队列只读最近一批；两者数字对不上是正常的。
 * 不写这句，用户会拿「队列 40 条」去对「交付 52 次」，然后怀疑统计错了。
 */
export function statsScopeNote(): string {
  return "按全部交付记录统计，不受队列读取条数影响";
}

export function statsTone(stats: DeliveryStatsDto | null | undefined): StatsTone {
  if (!stats || stats.decided === 0) return "neutral";
  if (stats.successRate === null) return "neutral";
  if (stats.successRate >= 0.9) return "mint";
  if (stats.successRate >= 0.6) return "warning";
  return "danger";
}

/**
 * 窗口行：「近 7 天 5 次 · 成功 4」。
 *
 * 总量会一直被历史稀释——一条方案早期失败两次、后来稳定交付二十次，总量仍是 91%；
 * 用户真正关心的是「最近还稳不稳」。没请求窗口时返回 null，界面就不显示这一行。
 */
export function windowLine(stats: DeliveryStatsDto | null | undefined): string | null {
  const window = stats?.window ?? null;
  if (!window || window.total === 0) return null;
  const parts: string[] = [`近 ${window.days} 天 ${window.total} 次`];
  if (window.successRate === null) {
    parts.push(`样本不足（${window.decided} 次判定）`);
  } else {
    parts.push(`成功率 ${Math.round(window.successRate * 100)}%`);
  }
  return parts.join(" · ");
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
