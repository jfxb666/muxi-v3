import type { ReclaimRecordDto, ReclaimReportDto, ReclaimRunResultDto } from "../../../shared/schemas/delivery-ipc";
import { formatDiskBytes } from "./delivery-budget";

/**
 * 清理是唯一不可回滚的动作，所以界面上只有「两段式」：先点一次看清单摘要，
 * 再点一次才真正删。中间没有任何自动超时——用户看着清单想两分钟是正常的。
 */
export interface ReclaimPrompt {
  visible: boolean;
  /** 按钮文案：第一段说做什么，第二段说不可撤销。 */
  label: string;
  /** 悬停时的清单摘要。 */
  detail: string;
  armed: boolean;
}

const PREVIEW_PATHS = 3;

/**
 * 清理范围只到草稿库目录（服务端 `findReclaimable` 只扫 `draftsRoot`），成片文件不在其中。
 * 这条必须在点下去**之前**说清：用户按「清理能腾出空间」的预期操作，成片会一直留着（§26.112）。
 */
const SCOPE_NOTE = "清理只覆盖草稿库目录；成片文件（含旧版本成片）不在范围内。";

export function reclaimPrompt(report: ReclaimReportDto | null, armed: boolean): ReclaimPrompt {
  const items = report?.items ?? [];
  if (!report || items.length === 0) {
    return { visible: false, label: "", detail: "", armed: false };
  }

  const size = formatDiskBytes(report.totalBytes);
  const preview = items
    .slice(0, PREVIEW_PATHS)
    .map((item) => item.path)
    .join("\n");
  const more = items.length > PREVIEW_PATHS ? `\n…共 ${items.length} 项` : "";

  if (armed) {
    return {
      visible: true,
      label: `确认删除 ${items.length} 项（${size}）`,
      detail: `${preview}${more}\n\n草稿删掉后无法恢复。\n${SCOPE_NOTE}`,
      armed: true,
    };
  }

  return {
    visible: true,
    label: `清理 ${items.length} 项（${size}）`,
    detail: `${preview}${more}\n\n这些路径没有任何任务或产物引用。点击后还需要再确认一次。\n${SCOPE_NOTE}`,
    armed: false,
  };
}

/** 一句话结果：删了几项、多少字节，被拒的单独说清。 */
export function reclaimSummary(result: ReclaimRunResultDto): string {
  if (result.removed.length === 0) {
    return result.refused.length > 0
      ? `没有删除任何项（${result.refused.length} 项被拒绝）`
      : "没有需要删除的项";
  }
  const removed = `已删除 ${result.removed.length} 项（${formatDiskBytes(result.removedBytes)}）`;
  return result.refused.length > 0 ? `${removed}，${result.refused.length} 项被拒绝` : removed;
}
/** 粗粒度相对时间：清理是低频动作，秒级精度没有意义。 */
function agoLabel(createdAt: string, nowMs: number): string {
  const at = Date.parse(createdAt);
  if (Number.isNaN(at)) return "时间未知";
  const minutes = Math.max(0, Math.round((nowMs - at) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + " 分钟前";
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + " 小时前";
  return Math.round(hours / 24) + " 天前";
}

/** 上一次清理的一句话；没有清理过就返回 null（界面不写「从未」以外的东西）。 */
export function lastReclaimLine(records: ReclaimRecordDto[], nowMs: number): string | null {
  const latest = records[0];
  if (!latest) return null;
  const base =
    "上次清理 " + latest.removedCount + " 项 · " + formatDiskBytes(latest.removedBytes) + " · " + agoLabel(latest.createdAt, nowMs);
  const refused = latest.refused.length > 0 ? base + "（" + latest.refused.length + " 项被拒）" : base;
  // 归因是审计的一半：不写「谁」，这条流水只能证明「发生过」，证明不了「谁决定的」。
  // 取不到身份（旧记录/受限环境）时不写「unknown」——那串字只会让人以为系统坏了。
  const who = (latest.requestedBy ?? "").trim();
  return who && who !== "unknown" ? refused + " · " + who : refused;
}
