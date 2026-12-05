import type { DeliveryAuditDto } from "./schemas/delivery-ipc";
import { formatBytes } from "./bytes";

export interface LeftoverPath {
  path: string;
  bytes: number;
}

export interface AuditDelta {
  /** 上次有、这次没有的残留路径——用户清掉的。 */
  cleared: LeftoverPath[];
  /** 上次没有、这次出现的残留路径——新产生的。 */
  appeared: LeftoverPath[];
  clearedBytes: number;
  appearedBytes: number;
}

/** 只有指向磁盘的残留才谈得上「清掉」：状态矛盾类没有路径，消失不代表被清理。 */
function leftovers(audit: DeliveryAuditDto): Map<string, number> {
  const found = new Map<string, number>();
  for (const issue of audit.issues) {
    if (!issue.path) continue;
    found.set(issue.path, typeof issue.bytes === "number" ? issue.bytes : 0);
  }
  return found;
}

/**
 * 两次自检之间残留的变化（§26.76）。
 *
 * 用户删完目录再点「重新自检」，最想知道的是「我刚删的生效了吗」。按路径取差集：
 * 上次有、这次没有 = 已清掉；上次没有、这次有 = 新产生。两边都按路径排序，输出稳定。
 * 两次都没有残留时返回 null——没有变化就没有话说。
 */
export function auditDelta(previous: DeliveryAuditDto | null, current: DeliveryAuditDto): AuditDelta | null {
  if (!previous) return null;
  const before = leftovers(previous);
  const after = leftovers(current);
  const cleared: LeftoverPath[] = [];
  const appeared: LeftoverPath[] = [];
  for (const [path, bytes] of before) {
    if (!after.has(path)) cleared.push({ path, bytes });
  }
  for (const [path, bytes] of after) {
    if (!before.has(path)) appeared.push({ path, bytes });
  }
  if (cleared.length === 0 && appeared.length === 0) return null;
  cleared.sort((left, right) => left.path.localeCompare(right.path));
  appeared.sort((left, right) => left.path.localeCompare(right.path));
  return {
    cleared,
    appeared,
    clearedBytes: cleared.reduce((sum, item) => sum + item.bytes, 0),
    appearedBytes: appeared.reduce((sum, item) => sum + item.bytes, 0),
  };
}

/** 一句话说清这次自检相比上次变了什么；没有变化返回 null。 */
export function auditDeltaText(delta: AuditDelta | null): string | null {
  if (!delta) return null;
  const parts: string[] = [];
  if (delta.cleared.length > 0) {
    parts.push(`清掉 ${delta.cleared.length} 个残留（释放 ${formatBytes(delta.clearedBytes)}）`);
  }
  if (delta.appeared.length > 0) {
    parts.push(`新出现 ${delta.appeared.length} 个（${formatBytes(delta.appearedBytes)}）`);
  }
  return `自上次自检以来：${parts.join("，")}`;
}
