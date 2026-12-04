/**
 * 批次时长窗口：编辑器里改段长时，必须能立刻看到「会不会超出这批允许的时长」。
 *
 * 现在的失败方式是：用户挪完出点，保存成新版本，后端 L2 的 `batch_duration_window`
 * 判它超出窗口 → 计划变 `rejected`，交付按钮直接不亮。用户看到的是「保存成功但没法交付」，
 * 而真正的错因（总时长 64.0s 超出窗口 30–60s）藏在 checks 里。
 *
 * 所以窗口要出现在**改之前**，并且把差额说成一个可操作的数（还差 X 秒），而不是只说「超出」。
 */
export interface BatchWindow {
  minMs: number;
  maxMs: number;
}

export type WindowVerdict = "inside" | "below" | "above" | "unknown";

export interface WindowState {
  verdict: WindowVerdict;
  /** 距离合法区间还差多少；`inside` 与 `unknown` 时为 0。 */
  deltaMs: number;
  /** 一句话结论；`unknown` 时说明为什么不知道。 */
  note: string;
}

/** 批次行来自 `batches.list`（snake_case 原样透传）；缺列或非法值一律视为「没有窗口」。 */
export function batchWindow(row: { duration_min_sec?: unknown; duration_max_sec?: unknown } | null | undefined): BatchWindow | null {
  const min = row?.duration_min_sec;
  const max = row?.duration_max_sec;
  if (typeof min !== "number" || typeof max !== "number") return null;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  const minMs = Math.round(min * 1000);
  const maxMs = Math.round(max * 1000);
  if (minMs <= 0 || maxMs <= minMs) return null;
  return { minMs, maxMs };
}

export function windowState(totalMs: number, window: BatchWindow | null): WindowState {
  if (!window) {
    return { verdict: "unknown", deltaMs: 0, note: "这条计划没有关联批次，无法判断时长窗口" };
  }
  if (totalMs > window.maxMs) {
    return {
      verdict: "above",
      deltaMs: totalMs - window.maxMs,
      note: `超出窗口上限 ${formatSeconds(totalMs - window.maxMs)}：保存后会被拒为 rejected（batch_duration_window）`,
    };
  }
  if (totalMs < window.minMs) {
    return {
      verdict: "below",
      deltaMs: window.minMs - totalMs,
      note: `不足窗口下限 ${formatSeconds(window.minMs - totalMs)}：保存后会被拒为 rejected（batch_duration_window）`,
    };
  }
  return { verdict: "inside", deltaMs: 0, note: `在窗口内（${formatSeconds(window.minMs)}–${formatSeconds(window.maxMs)}）` };
}

/** 进度条填充比例：以窗口上限为满刻度，便于看出「接近上限」。 */
export function windowFill(totalMs: number, window: BatchWindow | null): number {
  if (!window) return 0;
  return Math.min(1, Math.max(0, totalMs / window.maxMs));
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} 秒`.replace(".0 秒", " 秒");
}
