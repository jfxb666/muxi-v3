import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";
import { environmentCheckForCode } from "../../../shared/delivery-environment";
import { formatDiskBytes } from "./delivery-budget";

/**
 * 同一环境项反复失败时，把它从「错误码」升级成「一个动作」（SPEC-10 §25.139）。
 *
 * 失败卡片各讲各的：三条 disk_space 摆在队列里，看起来仍是三条互不相关的错误。
 * 但它们是同一件事说了三遍——这时该给的不是第三条错误说明，而是一句量化建议：
 * 腾多少、在哪腾。
 */

/** 同一环境项失败到这个次数，就不再一条条说，而是并入一个动作。 */
export const REPEAT_THRESHOLD = 3;

export interface DiskContext {
  /** 选中的计划跑完预计要写的字节数；`null` 表示算不出来。 */
  requiredBytes: number | null;
  /** 当前可用字节数；`null` 表示没测过。 */
  freeBytes: number | null;
  /** 可清理清单合计字节数；`null` 表示没扫过。 */
  reclaimableBytes: number | null;
}

export interface EnvEscalation {
  checkId: string;
  label: string;
  failures: number;
  headline: string;
  action: string;
}

function latestSuccessMs(jobs: DeliveryJobViewDto[]): number {
  let latest = Number.NEGATIVE_INFINITY;
  for (const job of jobs) {
    if (job.status !== "succeeded") continue;
    const at = Date.parse(job.finishedAt ?? job.createdAt);
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return latest;
}

function diskAction(disk: DiskContext | undefined): string | null {
  if (!disk || disk.freeBytes === null) return null;
  const need = disk.requiredBytes;
  const free = disk.freeBytes;
  if (need === null) {
    return `磁盘只剩 ${formatDiskBytes(free)}：先腾出空间再重试`;
  }
  const shortfall = need - free;
  if (shortfall <= 0) {
    return `磁盘还剩 ${formatDiskBytes(free)}，够这次的 ${formatDiskBytes(need)}：失败可能不是空间不足`;
  }
  const reclaim =
    disk.reclaimableBytes !== null && disk.reclaimableBytes > 0
      ? `可清理清单里有 ${formatDiskBytes(disk.reclaimableBytes)}`
      : "可清理清单还没扫";
  return `这次要写 ${formatDiskBytes(need)}，磁盘只剩 ${formatDiskBytes(free)}：至少腾出 ${formatDiskBytes(shortfall)}（${reclaim}）`;
}

/**
 * 只报「还没有被推翻」的重复失败：同一环境项的失败次数达到阈值，且这些失败之后
 * 没有一次成功。成功过就说明环境已经恢复，此时继续喊只会让人忽略提示。
 */
export function escalateEnvironment(
  jobs: DeliveryJobViewDto[],
  options: { disk?: DiskContext } = {},
): EnvEscalation | null {
  const successAt = latestSuccessMs(jobs);
  const byCheck = new Map<string, { label: string; count: number; lastAt: number }>();

  for (const job of jobs) {
    if (job.status !== "failed") continue;
    const code = job.error?.code;
    if (!code) continue;
    const ref = environmentCheckForCode(code);
    if (!ref) continue;
    const at = Date.parse(job.finishedAt ?? job.createdAt);
    if (Number.isFinite(at) && at <= successAt) continue;
    const entry = byCheck.get(ref.id) ?? { label: ref.label, count: 0, lastAt: Number.NEGATIVE_INFINITY };
    entry.count += 1;
    if (Number.isFinite(at) && at > entry.lastAt) entry.lastAt = at;
    byCheck.set(ref.id, entry);
  }

  let best: { id: string; label: string; count: number } | null = null;
  for (const [id, entry] of byCheck) {
    if (entry.count < REPEAT_THRESHOLD) continue;
    if (!best || entry.count > best.count) best = { id, label: entry.label, count: entry.count };
  }
  if (!best) return null;

  const action =
    best.id === "disk_space"
      ? (diskAction(options.disk) ?? "磁盘空间不足：先腾出空间再重试")
      : `先把「${best.label}」处理好再重试；同一个原因重试不会变好`;

  return {
    checkId: best.id,
    label: best.label,
    failures: best.count,
    headline: `「${best.label}」已经让 ${best.count} 次交付失败，这不是偶发`,
    action,
  };
}
