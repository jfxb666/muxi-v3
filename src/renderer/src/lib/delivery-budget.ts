import type { EditPlanViewDto, PreflightResultDto } from "../../../shared/schemas/delivery-ipc";

/**
 * 批量交付前的并发预算（SPEC-10 §25.114）。
 *
 * 交付是**串行**的：调度器一次只认领一个任务（`claimNextDeliveryJob` + 单进程
 * 端口），所以「N 条一起点」的真实代价是 N 条的串行时长之和，不是 N 条并行。
 * 磁盘才是会互相挤压的那份资源——MP4 成品与剪映草稿的媒体拷贝都落在同一台机器
 * 的同一块盘上。
 *
 * 这里的字节数是**粗估**：CEP 的 MP4 档位是 CRF 而不是码率，同一 CRF 下码率随
 * 画面复杂度浮动；所以只用来判断「会不会明显超」，不作为承诺值（真值只有渲染完
 * 的产物大小）。注释与文案都必须带着这个前提。
 */

/** 1080p、CRF 20 附近的经验码率（约 3.2 Mbps）——只作量级参考。 */
export const NOMINAL_BYTES_PER_SECOND = 400 * 1024;
/** 每个任务的固定开销：起进程、解复用、QA、落库。 */
export const JOB_OVERHEAD_MS = 5_000;
/** 占用超过剩余空间的这个比例就算「紧张」。 */
export const TIGHT_RATIO = 0.5;

export interface BudgetEstimate {
  jobs: number;
  totalDurationMs: number;
  estimatedBytes: number;
  /** 串行总时长（含每任务固定开销）。 */
  serialMs: number;
  freeBytes: number | null;
  verdict: "ok" | "tight" | "over" | "unknown";
}

/** 从预检结果里取磁盘余量；没有该证据（平台不支持 statfs、或还没跑预检）返回 null。 */
export function diskFreeFromPreflight(preflight: PreflightResultDto | null | undefined): number | null {
  if (!preflight) return null;
  const check = preflight.checks.find((item) => item.id === "disk_space");
  const free = check?.evidence?.free;
  return typeof free === "number" && Number.isFinite(free) && free >= 0 ? free : null;
}

/**
 * 重做一次要花的代价（§25.135）。
 *
 * 漂移提示只说"这条是旧版本"，用户的下一个问题必然是"那现在重做要多久、占多少盘"。
 * 两个数都来自已有的估算口径（`NOMINAL_BYTES_PER_SECOND` / `formatSpan`），
 * 不另立一套经验值——同一个东西用两套数字解释，早晚会互相矛盾。
 */
export function redoCostLine(durationMs: number | null | undefined): string | null {
  const ms = Number(durationMs);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const bytes = Math.round((ms / 1000) * NOMINAL_BYTES_PER_SECOND);
  return "重做会重新渲染 " + formatSpan(ms) + " · 粗估 " + formatDiskBytes(bytes);
}

export function estimateBudget(
  plans: EditPlanViewDto[],
  options: { freeBytes?: number | null } = {},
): BudgetEstimate {
  const jobs = plans.length;
  let totalDurationMs = 0;
  for (const plan of plans) {
    const duration = Number(plan.expectedDurationMs);
    if (Number.isFinite(duration) && duration > 0) totalDurationMs += duration;
  }
  const estimatedBytes = Math.round((totalDurationMs / 1000) * NOMINAL_BYTES_PER_SECOND);
  const serialMs = totalDurationMs + jobs * JOB_OVERHEAD_MS;
  const freeBytes = options.freeBytes ?? null;

  let verdict: BudgetEstimate["verdict"] = "unknown";
  if (freeBytes !== null) {
    if (estimatedBytes > freeBytes) verdict = "over";
    else if (estimatedBytes > freeBytes * TIGHT_RATIO) verdict = "tight";
    else verdict = "ok";
  }

  return { jobs, totalDurationMs, estimatedBytes, serialMs, freeBytes, verdict };
}

export function formatDiskBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "未知";
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / 1024 ** 2;
  if (mb >= 1) return `${mb.toFixed(0)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 秒";
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return `${seconds} 秒`;
  return seconds === 0 ? `${minutes} 分` : `${minutes} 分 ${seconds} 秒`;
}

/**
 * 一句话预算结论。`unknown` 时**不猜**：只报串行时长与粗估字节，并指出要先跑预检。
 */
export function budgetLine(estimate: BudgetEstimate): string | null {
  if (estimate.jobs === 0) return null;
  const head = `串行约 ${formatSpan(estimate.serialMs)} · 粗估 ${formatDiskBytes(estimate.estimatedBytes)}`;
  if (estimate.verdict === "unknown") {
    return `${head}（磁盘余量未知：先对其中一条跑预检）`;
  }
  const free = `当前空闲 ${formatDiskBytes(estimate.freeBytes ?? 0)}`;
  if (estimate.verdict === "over") return `${head}，超过${free}——分批交付`;
  if (estimate.verdict === "tight") return `${head}，占${free}的一半以上——会挤占其它任务`;
  return `${head}，${free}，余量充足`;
}
