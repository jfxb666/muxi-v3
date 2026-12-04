import type { DeliveryJobViewDto } from "../../../shared/schemas/delivery-ipc";
import { environmentCheckForCode } from "../../../shared/delivery-environment";

/**
 * 按原因聚合失败件：让「12 个失败，其中 9 个是草稿库」这句话能直接读出来。
 *
 * 队列按时间排，所以同因失败会散落在不同位置；用户要的是「先修哪一个」。
 * 分组键的优先级：环境项（草稿库/磁盘/CLI…）→ 非环境类错误码本身 → `unknown`。
 * 环境项优先，是因为它能被「修一次」；`ffmpeg_exit` 这类只能一条条看。
 */

export interface FailureGroup {
  /** 分组键：`env:draft_library` / `code:ffmpeg_exit` / `code:unknown`。 */
  key: string;
  label: string;
  count: number;
  /** 环境类分组可一键修；非环境类只能逐条排查。 */
  fixable: boolean;
  codes: string[];
}

export function failureBreakdown(jobs: DeliveryJobViewDto[]): FailureGroup[] {
  const groups = new Map<string, { label: string; count: number; fixable: boolean; codes: Set<string> }>();

  for (const job of jobs) {
    if (job.status !== "failed") continue;
    const code = job.error?.code ?? "unknown";
    const env = environmentCheckForCode(job.error?.code ?? null);
    const key = env ? `env:${env.id}` : `code:${code}`;
    const label = env ? env.label : code;
    const group = groups.get(key) ?? { label, count: 0, fixable: env !== null, codes: new Set<string>() };
    group.count += 1;
    group.codes.add(code);
    groups.set(key, group);
  }

  return [...groups.entries()]
    .map(([key, group]) => ({
      key,
      label: group.label,
      count: group.count,
      fixable: group.fixable,
      codes: [...group.codes].sort(),
    }))
    .sort((left, right) => {
      // 数量优先；同数量时「可修的」靠前，再按标签稳定排序。
      if (right.count !== left.count) return right.count - left.count;
      if (left.fixable !== right.fixable) return left.fixable ? -1 : 1;
      // 用分组键而不是本地化标签排序：标签会随语言/ICU 版本变，键不会。
      return left.key.localeCompare(right.key);
    });
}

/** 一句话概括，用于队列头；没有失败时返回 null（不占位置）。 */
export function breakdownLine(groups: FailureGroup[]): string | null {
  if (groups.length === 0) return null;
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  const head = groups[0];
  if (groups.length === 1) return `${total} 个失败，全部是${head.label}`;
  const rest = total - head.count;
  return `${total} 个失败，其中 ${head.count} 个是${head.label}，另有 ${rest} 个其它原因`;
}

/** 点击分组做「只看这一类」；再点同一类则取消筛选。 */
export function toggleGroupFilter(current: string | null, key: string): string | null {
  return current === key ? null : key;
}

/** 按分组键过滤任务；`null` 表示不过滤。 */
export function filterByGroup(jobs: DeliveryJobViewDto[], key: string | null): DeliveryJobViewDto[] {
  if (key === null) return jobs;
  return jobs.filter((job) => {
    if (job.status !== "failed") return false;
    const env = environmentCheckForCode(job.error?.code ?? null);
    const jobKey = env ? `env:${env.id}` : `code:${job.error?.code ?? "unknown"}`;
    return jobKey === key;
  });
}
