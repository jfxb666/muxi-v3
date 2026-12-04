import type { EnvironmentHealthDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 环境健康 chip 的措辞。
 *
 * `unknown` 与 `ready` 必须长得不一样：把「没查过」显示成绿灯，等于用沉默冒充保证。
 * `stale` 也一样——它不是「有问题」，而是「我们不再替这个结论担保」，
 * 所以用 warning 而不是 danger，且必须带上「多久以前」。
 */

export type HealthTone = "mint" | "warning" | "danger" | "neutral";

export interface HealthChip {
  label: string;
  tone: HealthTone;
  detail: string;
}

export function ageText(minutes: number | null): string | null {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return null;
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${Math.round(minutes)} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

export function healthChip(health: EnvironmentHealthDto | null | undefined): HealthChip {
  if (!health || health.state === "unknown") {
    return { label: "环境未检查", tone: "neutral", detail: "点「预检」会同时更新这里" };
  }
  const age = ageText(health.ageMinutes);
  const when = age ? `上次检查 ${age}` : "检查时间未知";

  if (health.state === "blocked") {
    const first = health.fails[0]?.message ?? "有检查未通过";
    const extra = health.fails.length > 1 ? `（等 ${health.fails.length} 项）` : "";
    return { label: "环境有问题" + extra, tone: "danger", detail: `${when} · ${first}` };
  }
  if (health.state === "stale") {
    return { label: "环境结论已过期", tone: "warning", detail: `${when}，重新预检可刷新` };
  }
  const warnNote = health.warns.length > 0 ? ` · ${health.warns.length} 项提醒` : "";
  return { label: "环境可用", tone: "mint", detail: `${when}${warnNote}` };
}
