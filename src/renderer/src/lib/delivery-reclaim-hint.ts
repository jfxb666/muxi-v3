import type { DeliveryDiagnosticsDto } from "../../../shared/schemas/delivery-ipc";
import { formatDiskBytes } from "./delivery-budget";

/**
 * 「产物不见了」的第一嫌疑人（SPEC-10 §25.137）。
 *
 * 交付失败的报障里，最常见的因果链不是渲染出错，而是**有人刚清理过目录**：
 * 成片被当成孤儿删了、草稿目录被移走，下一次交付才发现文件不存在。诊断包里的
 * 错误码会把人往编码器方向带，所以这里单独说一句「多久之前、谁、删了多少」。
 *
 * 只在时间窗内才说：三个月前的一次清理与今天的失败无关，把它摆在摘要里只会稀释信号。
 */
export const RECLAIM_HINT_WINDOW_MS = 24 * 60 * 60 * 1000;

export function reclaimHint(
  diagnostics: DeliveryDiagnosticsDto | null | undefined,
  nowMs: number,
): string | null {
  const reclaim = diagnostics?.reclaim;
  const latest = reclaim?.records?.[0];
  if (!latest) return null;
  const at = Date.parse(latest.createdAt);
  if (!Number.isFinite(at)) return null;
  const age = nowMs - at;
  // 时钟回拨当成「刚发生」：宁可多提一句，也不要因为时间戳异常而沉默。
  if (age > RECLAIM_HINT_WINDOW_MS) return null;

  const minutesAgo = Math.max(0, Math.round(age / 60_000));
  const when = minutesAgo < 1 ? "刚刚" : minutesAgo < 60 ? `${minutesAgo} 分钟前` : `${Math.floor(minutesAgo / 60)} 小时前`;
  const who = latest.requestedBy && latest.requestedBy !== "unknown" ? `${latest.requestedBy} ` : "";
  return `${when}${who}清理过 ${latest.removedCount} 项（${formatDiskBytes(latest.removedBytes)}）：产物不见了先看这条`;
}
