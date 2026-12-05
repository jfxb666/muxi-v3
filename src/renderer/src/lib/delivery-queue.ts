import { planViewJobs, type PlanView } from "./delivery-plan-view";
/**
 * 项目交付队列的行内解释。
 *
 * 这里只做「把一行数据翻译成一句话」，不查库、不碰时钟：
 * - 失败件要一眼看出**哪一步**挂了、**还能不能重试**；
 * - 进行中要看出**第几次尝试**，否则「卡住」和「第一次跑」长得一样。
 * 结论全部由后端已给的 code / retryable / attempt 决定，前端不另造规则。
 */

import type {
  DeliveryJobViewDto,
  DeliveryRetryFailedResultDto,
  DeliveryRetrySkipReason,
  DeliveryStatusDto,
} from "../../../shared/schemas/delivery-ipc";
import { planBuckets, type PlanBucket } from "./delivery-plan-view";
import { recreateMark } from "./delivery-reuse-note";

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

/**
 * 同一计划、另一个目标的最近一条任务（SPEC-10 §25.103）。
 *
 * 双交付的两条任务在平铺队列里相隔很远，于是「MP4 成功而剪映失败」看起来
 * 像两条不相干的记录。把兄弟目标的状态挂上来，才能回答那个真问题：是这个版本
 * 有问题，还是只有一个目标出了问题。
 *
 * 只取**最近**一条：同一目标可能有多次重试，旧的那次失败已经不说明现状。
 */
export function siblingJob(jobs: DeliveryJobViewDto[], job: DeliveryJobViewDto): DeliveryJobViewDto | null {
  const other = job.target === "mp4" ? "jianying" : "mp4";
  const candidates = jobs.filter((item) => item.editPlanId === job.editPlanId && item.target === other);
  if (candidates.length === 0) return null;
  return candidates.reduce((latest, item) => (item.createdAt > latest.createdAt ? item : latest));
}

/** 兄弟目标的一句话：`剪映 失败` / `MP4 成功`，带语气。没有兄弟任务时返回 `null`。 */
export interface SiblingNote {
  target: "mp4" | "jianying";
  status: DeliveryStatusDto;
  label: string;
  tone: "mint" | "warning" | "danger" | "neutral";
}

const STATUS_LABEL: Record<DeliveryStatusDto, string> = {
  queued: "排队",
  running: "进行中",
  verifying: "检查中",
  succeeded: "成功",
  failed: "失败",
  cancelled: "已取消",
};

const STATUS_TONE: Record<DeliveryStatusDto, SiblingNote["tone"]> = {
  queued: "neutral",
  running: "warning",
  verifying: "warning",
  succeeded: "mint",
  failed: "danger",
  cancelled: "neutral",
};

export function siblingNote(jobs: DeliveryJobViewDto[], job: DeliveryJobViewDto): SiblingNote | null {
  const sibling = siblingJob(jobs, job);
  if (!sibling) return null;
  return {
    target: sibling.target,
    status: sibling.status,
    label: `${TARGET_LABEL[sibling.target]} ${STATUS_LABEL[sibling.status]}`,
    tone: STATUS_TONE[sibling.status],
  };
}

/** 心跳多久没更新才值得说：「一条任务卡住」的直觉阈值，不是退回阈值（15 分钟）。 */
export const QUIET_HEARTBEAT_MS = 2 * 60_000;

/**
 * 「这条任务多久没动静」的一句话。
 *
 * 为什么需要：队列行的主文案只说状态（rendering），可「rendering 42%」既可能是正常在跑，
 * 也可能是子进程已经死了。心跳是唯一能区分两者的证据，所以把它翻成一句人话。
 *
 * 三条规矩：
 * 1. 只对 running/verifying 说话——终态任务没有心跳可言，说了是噪音；
 * 2. 没有心跳时间戳就返回 null，不写「0 秒前」冒充心跳正常；
 * 3. 阈值内返回 null：每行都挂一句「刚刚有动静」会把真正的问题行淹掉。
 */
/** 心跳停顿的时长说法：秒/分钟/小时，取整到用户能感知的量级。 */
function quietDuration(ms: number): string {
  const seconds = Math.max(Math.round(ms / 1000), 1);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分钟`;
}

export function heartbeatNote(
  job: Pick<DeliveryJobViewDto, "status" | "heartbeatAt">,
  nowMs: number,
  quietAfterMs: number = QUIET_HEARTBEAT_MS,
): string | null {
  if (job.status !== "running" && job.status !== "verifying") return null;
  if (!job.heartbeatAt) return null;
  const at = Date.parse(job.heartbeatAt);
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return null;
  const gap = nowMs - at;
  // 时钟回拨时不假装「刚有动静」：负数一律当作阈值内。
  if (gap <= quietAfterMs) return null;
  return `已 ${quietDuration(gap)}没有心跳（执行进程可能已卡住）`;
}

/**
 * 队列按计划分组（§26.136）。
 *
 * 多版本并行时，队列是扁平的：v2 与 v3 的两条任务上下相邻、版本标签各写各的，
 * 看上去像四条互不相干的任务。分组只为把「同一方案同一版本的几次尝试/两个目标」
 * 收在一起，**不改顺序**——顺序是「选中的在前、其余按写入倒序」，改了它用户就找不到
 * 刚点的那条。单行组也返回，组件只在组内多于一行时才画组头。
 */
export interface QueueGroup {
  planId: string;
  rows: DeliveryJobViewDto[];
  /** 组头文字：版本标签（按出现顺序去重）+ 条数。 */
  label: string;
}

/**
 * 当前作用域内的行（§26.142）。
 *
 * 计划档与「只看这一组」是作用域，失败归组是作用域**内**的细分。原来归组计数直接按
 * 全部任务算：筛到某一组之后，旁边那排「环境类 2」还是全队列的数字，看着像这一组有两条，
 * 点进去却是零——计数必须和「点下去会看到什么」同源。
 */
export function scopedJobs(
  rows: readonly DeliveryJobViewDto[],
  scope: { planView: PlanView | null; planOnly: string | null },
): DeliveryJobViewDto[] {
  return filterByPlan(planViewJobs([...rows], scope.planView), scope.planOnly);
}

/**
 * 只看某一组（§26.138）。
 *
 * 队列按计划分组后，"这一组里混着两条失败"仍要在别组之间翻着找；组头一点即筛、
 * 再点取消。只按计划 id 过滤，不动顺序——顺序仍是「选中的在前、其余按写入倒序」。
 */
export function filterByPlan(rows: readonly DeliveryJobViewDto[], planId: string | null): DeliveryJobViewDto[] {
  if (!planId) return [...rows];
  return rows.filter((row) => row.editPlanId === planId);
}

/** 组内状态分布：只列出现过的档，按「最需要看」的顺序排（§26.137）。 */
export function groupStatusCounts(rows: readonly DeliveryJobViewDto[]): string {
  const counts = { active: 0, failed: 0, queued: 0, done: 0, cancelled: 0 };
  for (const row of rows) {
    if (row.status === "running" || row.status === "verifying") counts.active += 1;
    else if (row.status === "failed") counts.failed += 1;
    else if (row.status === "succeeded") counts.done += 1;
    else if (row.status === "cancelled") counts.cancelled += 1;
    else counts.queued += 1;
  }
  const parts: string[] = [];
  if (counts.active > 0) parts.push(counts.active + " 进行中");
  if (counts.failed > 0) parts.push(counts.failed + " 失败");
  if (counts.queued > 0) parts.push(counts.queued + " 排队");
  if (counts.done > 0) parts.push(counts.done + " 成功");
  if (counts.cancelled > 0) parts.push(counts.cancelled + " 已取消");
  return parts.join(" · ");
}

export function planQueueGroups(rows: readonly DeliveryJobViewDto[]): QueueGroup[] {
  const order: string[] = [];
  const byPlan = new Map<string, DeliveryJobViewDto[]>();
  for (const row of rows) {
    const existing = byPlan.get(row.editPlanId);
    if (existing) existing.push(row);
    else {
      order.push(row.editPlanId);
      byPlan.set(row.editPlanId, [row]);
    }
  }
  return order.map((planId) => {
    const groupRows = byPlan.get(planId) ?? [];
    const versions: string[] = [];
    for (const row of groupRows) {
      const label = planVersionLabel(row.planVersion, row.planIsHead);
      if (!versions.includes(label)) versions.push(label);
    }
    const counts = groupRows.length > 1 ? groupStatusCounts(groupRows) : "";
    const suffix = counts ? "（" + counts + "）" : "";
    return { planId, rows: groupRows, label: versions.join(" / ") + " · " + groupRows.length + " 条" + suffix };
  });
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
  const mark = recreateMark(job);
  return {
    ...base,
    headline: `${TARGET_LABEL[job.target]}${mark ? `（${mark}）` : ""} ${stage}${percent == null ? "" : ` ${percent}%`}`,
    detail: mark
      ? "产物已不在磁盘上，正在重做"
      : job.attempt > 0
        ? `第 ${job.attempt}/${job.maxAttempts} 次尝试`
        : "排队中，尚未开始",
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
 * 按计划汇总队列：一个计划的两个目标是「全部成功 / 部分成功 / 失败」，
 * 而任务行是单目标的——计划级的结论只能从任务行推。
 *
 * partial 不并入 failed：一成一败时还有东西可看（成功那侧的产物在），
 * 而失败件的重复失败由升级提示单独说。
 */
export function queuePlanRollup(jobs: DeliveryJobViewDto[]): {
  plans: number;
  allSucceeded: number;
  partial: number;
  failed: number;
  inFlight: number;
} {
  const buckets = planBuckets(jobs);
  const count = (bucket: PlanBucket) => buckets.find((group) => group.bucket === bucket)?.planIds.length ?? 0;
  const plans = new Set(jobs.map((job) => job.editPlanId)).size;
  return {
    plans,
    allSucceeded: count("allSucceeded"),
    partial: count("partial"),
    failed: count("failed"),
    inFlight: count("inFlight"),
  };
}

/** 计划级一行摘要；只有一个计划时不说话（那一行的任务已经全部列在下面）。 */
export function queuePlanLine(jobs: DeliveryJobViewDto[]): string | null {
  const rollup = queuePlanRollup(jobs);
  if (rollup.plans < 2) return null;
  const parts = [rollup.plans + " 个计划"];
  if (rollup.allSucceeded > 0) parts.push(rollup.allSucceeded + " 个全部成功");
  if (rollup.partial > 0) parts.push(rollup.partial + " 个部分成功");
  if (rollup.failed > 0) parts.push(rollup.failed + " 个失败");
  if (rollup.inFlight > 0) parts.push(rollup.inFlight + " 个在跑");
  return parts.join(" · ");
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

const SKIP_COPY: Record<DeliveryRetrySkipReason, { note: string; action: string }> = {
  attempts_exhausted: { note: "次数已用尽", action: "先修根因，或用「重新生成」换一条新任务" },
  not_retryable: { note: "重跑也不会变", action: "按错误码处理环境或输入，再重建任务" },
  plan_changed: { note: "计划内容已改", action: "旧任务对应的是上一版内容，需要重新开始交付" },
  blocked_by_environment: { note: "环境项挡住了", action: "先修预检里的环境项，再一起重试" },
};

/** 批量重试的结果描述：重排了几条、跳过几条、各自为什么跳过、下一步做什么。 */
export function describeRetryOutcome(result: DeliveryRetryFailedResultDto): string {
  const parts: string[] = [];
  if (result.retried.length > 0) parts.push("已重新排队 " + result.retried.length + " 条");

  const byReason = new Map<DeliveryRetrySkipReason, number>();
  for (const item of result.skipped) byReason.set(item.reason, (byReason.get(item.reason) ?? 0) + 1);
  const reasons = [...byReason.keys()].sort();
  for (const reason of reasons) {
    const copy = SKIP_COPY[reason];
    parts.push("跳过 " + byReason.get(reason)! + " 条（" + copy.note + "：" + copy.action + "）");
  }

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

interface RecoveredFromShape {
  attempt: number;
  errorCode: string | null;
  at: string | null;
}

function readRecoveredFrom(facts: Record<string, unknown> | null): RecoveredFromShape | null {
  const value = facts?.recoveredFrom as RecoveredFromShape | undefined;
  if (!value || typeof value !== "object") return null;
  if (typeof value.attempt !== "number" || !Number.isFinite(value.attempt)) return null;
  return value;
}

/**
 * 「这次好了」是怎么好的（SPEC-10 §25.141）。
 *
 * 成功卡片只写「成功」时，重试三次才成的事实就消失了：下次再坏，没人知道
 * 上次是什么原因、失败几次后恢复的。第一次就成功的任务不写这句——没有恢复可言。
 */
export function recoveryNote(job: DeliveryJobViewDto): string | null {
  if (job.status !== "succeeded") return null;
  const recovered = readRecoveredFrom(job.facts);
  if (!recovered) return null;
  const reason = recovered.errorCode ? `上次失败：${recovered.errorCode}` : "上次失败原因未记录";
  return `从第 ${recovered.attempt} 次失败恢复（${reason}）`;
}
