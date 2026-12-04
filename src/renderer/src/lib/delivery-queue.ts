/**
 * 项目交付队列的行内解释。
 *
 * 这里只做「把一行数据翻译成一句话」，不查库、不碰时钟：
 * - 失败件要一眼看出**哪一步**挂了、**还能不能重试**；
 * - 进行中要看出**第几次尝试**，否则「卡住」和「第一次跑」长得一样。
 * 结论全部由后端已给的 code / retryable / attempt 决定，前端不另造规则。
 */

import type { DeliveryJobViewDto, DeliveryStatusDto } from "../../../shared/schemas/delivery-ipc";

export interface QueueLine {
  jobId: string;
  planId: string;
  planShort: string;
  /** 计划版本号（`null` = 计划行已不在，不能猜）。 */
  planVersion: number | null;
  /** 该版本是否仍是链头；`false` 表示这是一条「历史版本的任务」。 */
  planIsHead: boolean | null;
  /** 可直接渲染的版本标签（`v3` / `v3（历史）` / `版本未知`）。 */
  versionLabel: string;
  target: "mp4" | "jianying";
  status: DeliveryStatusDto;
  attempt: number;
  maxAttempts: number;
  headline: string;
  detail: string;
  tone: "mint" | "warning" | "danger" | "neutral";
}

const TARGET_LABEL: Record<"mp4" | "jianying", string> = {
  mp4: "MP4",
  jianying: "剪映",
};

/**
 * 版本标签：`v3` / `v3（历史）` / `版本未知`。
 *
 * 交付是按版本做的，队列却是平铺的：不标版本，用户会把「v1 失败」和「v3 成功」
 * 读成同一条计划时好时坏。计划行已不在时写「版本未知」——不猜。
 */
export function planVersionLabel(planVersion: number | null, planIsHead: boolean | null): string {
  if (planVersion === null) return "版本未知";
  if (planIsHead === false) return `v${planVersion}（历史）`;
  return `v${planVersion}`;
}

/**
 * 任务成功后产物的路径，取自任务自己的 `facts`（SPEC-10 §25.102）。
 *
 * 队列里的历史任务常常不属于当前选中的那一版；用「当前选中计划的产物」去开文件，
 * 打开的就是另一个版本的东西。所以只认这条任务自己记录的路径。
 *
 * 成功以外不返回路径：失败件即使 facts 里残留了路径，那个文件也没有经过一致性校验。
 */
export function artifactPathOf(job: DeliveryJobViewDto): string | null {
  if (job.status !== "succeeded") return null;
  const facts = job.facts;
  if (!facts || typeof facts !== "object") return null;
  const key = job.target === "mp4" ? "outputPath" : "draftPath";
  const value = (facts as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function queueLine(job: DeliveryJobViewDto): QueueLine {
  // 计划 id 是 plan_<26 base32>：尾 6 位足够在面板里区分相邻版本。
  const planShort = job.editPlanId.slice(-6);
  const base = {
    jobId: job.id,
    planId: job.editPlanId,
    planShort,
    planVersion: job.planVersion,
    planIsHead: job.planIsHead,
    versionLabel: planVersionLabel(job.planVersion, job.planIsHead),
    target: job.target,
    status: job.status,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
  };

  if (job.status === "succeeded") {
    return {
      ...base,
      headline: `${TARGET_LABEL[job.target]} 已交付`,
      detail: job.timings ? `用时 ${formatMs(job.timings.portMs + job.timings.qaMs)}` : "（无耗时记录）",
      tone: "mint",
    };
  }

  if (job.status === "failed") {
    const retryable = job.error?.retryable === true && job.attempt < job.maxAttempts;
    const reason = `${job.error?.code ?? "unknown"}：${job.error?.message ?? ""}`;
    return {
      ...base,
      headline: `${TARGET_LABEL[job.target]} 失败（第 ${job.attempt}/${job.maxAttempts} 次）`,
      detail: retryable ? `${reason}——可以重试` : `${reason}——需要先处理`,
      tone: "danger",
    };
  }

  if (job.status === "cancelled") {
    return {
      ...base,
      headline: `${TARGET_LABEL[job.target]} 已取消`,
      detail: "取消不是失败，可以重新开始",
      tone: "neutral",
    };
  }

  const percent = job.progress?.percent ?? null;
  const stage = job.progress?.stage ?? job.status;
  return {
    ...base,
    headline: `${TARGET_LABEL[job.target]} ${stage}${percent == null ? "" : ` ${percent}%`}`,
    detail: job.attempt > 0 ? `第 ${job.attempt}/${job.maxAttempts} 次尝试` : "排队中，尚未开始",
    tone: "warning",
  };
}

/** 队列摘要：给面板顶部的「进行中 N · 失败 N · 成功 N」一行。 */
export function queueSummary(jobs: DeliveryJobViewDto[]): {
  total: number;
  active: number;
  failed: number;
  succeeded: number;
  cancelled: number;
} {
  let active = 0;
  let failed = 0;
  let succeeded = 0;
  let cancelled = 0;
  for (const job of jobs) {
    if (job.status === "queued" || job.status === "running" || job.status === "verifying") active += 1;
    else if (job.status === "failed") failed += 1;
    else if (job.status === "succeeded") succeeded += 1;
    else if (job.status === "cancelled") cancelled += 1;
  }
  return { total: jobs.length, active, failed, succeeded, cancelled };
}

/**
 * 还能重试的失败件：判定与后端 `retryDelivery` 完全一致（retryable + 次数未用尽）。
 *
 * 前端不另立规则的理由很实际：这里多放行一条，用户点下去就会收到
 * `attempts_exhausted` 的报错；少放行一条，那条任务就永远没人处理。
 */
export function retryableFailedJobs(jobs: DeliveryJobViewDto[]): DeliveryJobViewDto[] {
  return jobs.filter(
    (job) => job.status === "failed" && job.error?.retryable === true && job.attempt < job.maxAttempts,
  );
}

/** 批量重试的结果描述：重排了几条、跳过了几条、为什么跳过。 */
export function describeRetryOutcome(result: {
  retried: string[];
  skipped: Array<{ jobId: string; reason: "attempts_exhausted" | "not_retryable" }>;
}): string {
  const exhausted = result.skipped.filter((item) => item.reason === "attempts_exhausted").length;
  const notRetryable = result.skipped.filter((item) => item.reason === "not_retryable").length;
  const parts: string[] = [];
  if (result.retried.length > 0) parts.push("已重新排队 " + result.retried.length + " 条");
  if (exhausted > 0) parts.push("跳过 " + exhausted + " 条（次数已用尽）");
  if (notRetryable > 0) parts.push("跳过 " + notRetryable + " 条（错误重跑也不会变）");
  if (parts.length === 0) return "没有可重试的失败任务";
  return parts.join("；");
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m${Math.round(seconds % 60)}s`;
}
