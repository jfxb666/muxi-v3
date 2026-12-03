/**
 * 耗时的呈现：只回答两个问题——「已经等了多久」和「还差多少」。
 *
 * 刻意不做的事：不估算速度、不算平均吞吐、不预测到秒。渲染耗时与素材码率、
 * 磁盘、CPU 抢占强相关，任何精确预测在第一次遇到 4K 素材时就会失信。宁可给一个
 * 粗区间并在进度过小时干脆不给（「约剩」比「还剩 12 秒」诚实）。
 */

/** 毫秒 → 人话。用于卡片上的耗时，最长到小时。 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes} 分` : `${minutes} 分 ${seconds} 秒`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return `${hours} 时 ${String(restMinutes).padStart(2, "0")} 分`;
}

/** 从 startedAt 到 now 的毫秒数；时间戳不可解析时返回 null（不猜）。 */
export function elapsedSince(startedAt: string | null | undefined, nowMs: number): number | null {
  if (!startedAt) return null;
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return null;
  return Math.max(0, nowMs - started);
}

/**
 * 剩余时间的粗估：`elapsed * (100 - percent) / percent`。
 *
 * 只在进度 ≥ 5% 时给值。低于 5% 时这个公式会把误差放大十几倍（42% → 42s，
 * 2% → 20 分钟），报出来就是误导。进度越靠后越准，正好符合用户的心理预期。
 */
export function estimateRemainingMs(input: { elapsedMs: number | null; percent: number | null }): number | null {
  const { elapsedMs, percent } = input;
  if (elapsedMs == null || percent == null) return null;
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(percent)) return null;
  if (percent < 5 || percent >= 100) return null;
  return Math.round((elapsedMs * (100 - percent)) / percent);
}
