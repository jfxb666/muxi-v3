import type { ReclaimReportDto, ReclaimRunResultDto } from "../../../shared/schemas/delivery-ipc";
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
      detail: `${preview}${more}\n\n草稿删掉后无法恢复。`,
      armed: true,
    };
  }

  return {
    visible: true,
    label: `清理 ${items.length} 项（${size}）`,
    detail: `${preview}${more}\n\n这些路径没有任何任务或产物引用。点击后还需要再确认一次。`,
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
