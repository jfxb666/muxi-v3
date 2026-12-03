import { listProjects } from "../services/project-service";
import { readJsonSetting, writeJsonSetting, SETTING_KEYS } from "../services/settings-service";
import type { WorkflowRunSnapshot, WorkflowRunStatus } from "./contracts";
import { dispatchWorkflowRun, listActiveDispatchRunIds } from "./executor-registry";
import {
  STAGE_APPROVAL_REQUIRED_MESSAGE,
  appendWorkflowEvent,
  getWorkflowRun,
  listWorkflowRuns,
} from "./workflow-service";

/**
 * 自动调度驱动器（P3）。
 *
 * 设计约束来自"这项风险最高，必须默认关闭"：
 * 1. 默认 `enabled: false`，只有用户在设置页显式打开才会起定时器；
 * 2. 高风险阶段永不自动批准——驱动器只调用与手动点"继续调度"完全同一条 dispatch 路径，
 *    审批门禁仍然停在原地；
 * 3. 失败即停：某次推进后若出现 failed 阶段，该工作流进入冷却并被跳过，
 *    绝不自动重试；重新排队必须人工点"重试阶段"；
 * 4. 每轮有次数上限（工作流数 / 单次推进阶段数），避免一次定时器把队列跑空；
 * 5. 进程重启后若开关打开，启动时会跑一轮续跑；关闭时保持 paused，由用户手动继续。
 */

export interface AutoDriverConfig {
  enabled: boolean;
  /** 两轮之间的间隔（毫秒）。 */
  intervalMs: number;
  /** 每轮最多推进几个工作流。 */
  maxRunsPerRound: number;
  /** 单个工作流一次 dispatch 最多推进几个阶段。 */
  maxStagesPerRun: number;
  /** 失败后该工作流在这个时长内不再被自动调度。 */
  failureCooldownMs: number;
}

export const AUTO_DRIVER_LIMITS = {
  minIntervalMs: 10_000,
  maxIntervalMs: 30 * 60_000,
  maxRunsPerRound: 5,
  maxStagesPerRun: 32,
  maxFailureCooldownMs: 60 * 60_000,
} as const;

export const DEFAULT_AUTO_DRIVER_CONFIG: AutoDriverConfig = {
  enabled: false,
  intervalMs: 30_000,
  maxRunsPerRound: 1,
  maxStagesPerRun: 8,
  failureCooldownMs: 5 * 60_000,
};

const TERMINAL_STATUSES: WorkflowRunStatus[] = ["completed", "completed_with_errors", "failed", "cancelled"];

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

/** 归一化配置。只认布尔 `true`：库里存了字符串 "true" 之类的脏值一律视为关闭。 */
export function normalizeAutoDriverConfig(raw: unknown): AutoDriverConfig {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    enabled: source.enabled === true,
    intervalMs: clampInt(
      source.intervalMs,
      AUTO_DRIVER_LIMITS.minIntervalMs,
      AUTO_DRIVER_LIMITS.maxIntervalMs,
      DEFAULT_AUTO_DRIVER_CONFIG.intervalMs
    ),
    maxRunsPerRound: clampInt(
      source.maxRunsPerRound,
      1,
      AUTO_DRIVER_LIMITS.maxRunsPerRound,
      DEFAULT_AUTO_DRIVER_CONFIG.maxRunsPerRound
    ),
    maxStagesPerRun: clampInt(
      source.maxStagesPerRun,
      1,
      AUTO_DRIVER_LIMITS.maxStagesPerRun,
      DEFAULT_AUTO_DRIVER_CONFIG.maxStagesPerRun
    ),
    failureCooldownMs: clampInt(
      source.failureCooldownMs,
      0,
      AUTO_DRIVER_LIMITS.maxFailureCooldownMs,
      DEFAULT_AUTO_DRIVER_CONFIG.failureCooldownMs
    ),
  };
}

export function getAutoDriverConfig(): AutoDriverConfig {
  return normalizeAutoDriverConfig(
    readJsonSetting<unknown>(SETTING_KEYS.workflowAutoDriver, DEFAULT_AUTO_DRIVER_CONFIG)
  );
}

export function saveAutoDriverConfig(patch: Partial<AutoDriverConfig>): AutoDriverConfig {
  const previous = getAutoDriverConfig();
  const next = normalizeAutoDriverConfig({ ...previous, ...patch });
  writeJsonSetting(SETTING_KEYS.workflowAutoDriver, next);
  if (!next.enabled) {
    stopAutoDriver();
    return next;
  }
  // 只有"从关到开"才算一次明确的开启动作，允许立刻补跑一轮（重启续跑也走这条）。
  // 已经在跑时改间隔/上限只是重排定时器：不能因为用户调了个下拉框就偷偷推进生产任务。
  if (!previous.enabled) startAutoDriver();
  else armTimer(next.intervalMs);
  return next;
}

export type AutoDispatchSkipReason =
  | "finished"
  | "already_running"
  | "stage_failed"
  | "awaiting_approval"
  | "stage_blocked"
  | "no_ready_stage"
  | "cooldown"
  | "round_limit";

export interface AutoDispatchPick {
  runId: string;
  projectId: string;
  /** queued = 从未开始；resume = 暂停后继续。 */
  mode: "queued" | "resume";
}

export interface AutoDispatchSkip {
  runId: string;
  projectId: string;
  reason: AutoDispatchSkipReason;
}

export interface AutoDispatchPlan {
  picks: AutoDispatchPick[];
  skipped: AutoDispatchSkip[];
}

/**
 * 单个工作流能不能被自动推进。返回 null 表示可以推进，否则是被跳过的原因。
 * 顺序有意义：失败优先于审批——有 failed 阶段的工作流本来就不该被动。
 */
function classifyRun(
  run: WorkflowRunSnapshot,
  nowMs: number,
  cooldowns: ReadonlyMap<string, number>,
  activeRunIds: ReadonlySet<string>
): AutoDispatchSkipReason | null {
  if (TERMINAL_STATUSES.includes(run.status)) return "finished";
  if (run.status === "running" || activeRunIds.has(run.id)) return "already_running";
  if ((cooldowns.get(run.id) ?? 0) > nowMs) return "cooldown";
  if (run.stages.some((stage) => stage.status === "failed")) return "stage_failed";
  if (run.stages.some((stage) => stage.status === "blocked" && stage.error === STAGE_APPROVAL_REQUIRED_MESSAGE)) {
    return "awaiting_approval";
  }
  if (run.stages.some((stage) => stage.status === "blocked")) return "stage_blocked";
  const done = new Set(
    run.stages.filter((stage) => stage.status === "completed" || stage.status === "skipped").map((stage) => stage.id)
  );
  const ready = run.stages.some(
    (stage) =>
      (stage.status === "pending" || stage.status === "ready") &&
      stage.dependsOn.every((dependency) => done.has(dependency))
  );
  return ready ? null : "no_ready_stage";
}

/**
 * 纯函数：给定当前所有未结束的工作流，决定这一轮推进谁、跳过谁。
 * 不读库、不起定时器，便于单测覆盖"默认关闭""失败即停""上限"等规则。
 */
export function planAutoDispatch(input: {
  runs: WorkflowRunSnapshot[];
  config: AutoDriverConfig;
  nowMs: number;
  cooldowns?: ReadonlyMap<string, number>;
  activeRunIds?: ReadonlySet<string>;
}): AutoDispatchPlan {
  const cooldowns = input.cooldowns ?? new Map<string, number>();
  const activeRunIds = input.activeRunIds ?? new Set<string>();
  const skipped: AutoDispatchSkip[] = [];
  const eligible: WorkflowRunSnapshot[] = [];

  // 最久没被推进的优先，避免某个工作流一直饿着。
  const ordered = [...input.runs].sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
  for (const run of ordered) {
    const reason = classifyRun(run, input.nowMs, cooldowns, activeRunIds);
    if (reason) skipped.push({ runId: run.id, projectId: run.projectId, reason });
    else eligible.push(run);
  }

  const limit = Math.max(1, input.config.maxRunsPerRound);
  const picks = eligible.slice(0, limit).map<AutoDispatchPick>((run) => ({
    runId: run.id,
    projectId: run.projectId,
    mode: run.status === "queued" ? "queued" : "resume",
  }));
  for (const run of eligible.slice(limit)) {
    skipped.push({ runId: run.id, projectId: run.projectId, reason: "round_limit" });
  }
  return { picks, skipped };
}

export interface AutoDriverExecution {
  runId: string;
  /**
   * `no_progress` = dispatch 正常返回，但一个阶段都没完成（例如阶段执行器尚未注册、
   * 只把工作流置回 paused）。这种"没推进也没失败"的情况必须和失败一样停手，
   * 否则每轮都会重新选中它并追加审计事件。
   */
  outcome: "advanced" | "stopped_for_approval" | "failed" | "error" | "no_progress";
  status: WorkflowRunStatus | "unknown";
  message: string;
}

export interface AutoDriverRoundResult {
  roundAt: string;
  config: AutoDriverConfig;
  picks: AutoDispatchPick[];
  skipped: AutoDispatchSkip[];
  executed: AutoDriverExecution[];
}

const cooldowns = new Map<string, number>();
let lastRound: AutoDriverRoundResult | null = null;
let roundInFlight = false;
let timer: NodeJS.Timeout | null = null;

/** 已过期（或不存在）的冷却不再回传，避免状态里堆一堆早就失效的 runId。 */
export function getAutoDriverCooldowns(nowMs: number = Date.now()): Array<{ runId: string; untilMs: number }> {
  for (const [runId, untilMs] of cooldowns) {
    if (untilMs <= nowMs) cooldowns.delete(runId);
  }
  return [...cooldowns.entries()].map(([runId, untilMs]) => ({ runId, untilMs }));
}

export function getLastAutoDriverRound(): AutoDriverRoundResult | null {
  return lastRound;
}

/** 测试用：清掉冷却与轮次记忆，避免用例之间互相影响。 */
export function resetAutoDriverState(): void {
  cooldowns.clear();
  lastRound = null;
  roundInFlight = false;
}

function collectOpenRuns(): WorkflowRunSnapshot[] {
  const runs: WorkflowRunSnapshot[] = [];
  for (const project of listProjects()) {
    for (const run of listWorkflowRuns(project.id, 20)) {
      if (run.status === "queued" || run.status === "paused") runs.push(run);
    }
  }
  return runs;
}

function describeExecution(run: WorkflowRunSnapshot | null): AutoDriverExecution["outcome"] {
  if (!run) return "error";
  if (run.stages.some((stage) => stage.status === "failed")) return "failed";
  if (run.status === "paused" && run.stages.some((stage) => stage.status === "blocked")) return "stopped_for_approval";
  return "advanced";
}

/** 已收尾的阶段数，用"这一轮有没有真的推进"来判断进度，而不是只信 dispatch 正常返回。 */
function countFinishedStages(run: WorkflowRunSnapshot | null): number {
  if (!run) return 0;
  return run.stages.filter((stage) => stage.status === "completed" || stage.status === "skipped").length;
}

/** 审计写失败（例如工作流刚被删掉）不能中断整轮调度。 */
function safeAppendEvent(runId: string, type: string, message: string, payload: Record<string, unknown>): void {
  try {
    appendWorkflowEvent(runId, type, null, message, payload);
  } catch {
    // 事件写不进去时静默跳过：调度本身的结论仍由返回值与下一轮状态体现。
  }
}

export type AutoDriverDispatchFn = (input: { runId: string; maxStages?: number }) => Promise<WorkflowRunSnapshot | null>;

/**
 * 跑一轮。`force` 用于"立即推进一轮"按钮：不受开关限制，但仍然受所有安全约束。
 * 返回 null 表示本轮没有执行（开关关闭，或已有一轮在跑）。
 */
export async function runAutoDriverRound(
  deps: { dispatch?: AutoDriverDispatchFn; now?: () => number; force?: boolean } = {}
): Promise<AutoDriverRoundResult | null> {
  if (roundInFlight) return null;
  const config = getAutoDriverConfig();
  if (!config.enabled && deps.force !== true) return null;

  roundInFlight = true;
  const now = deps.now ?? (() => Date.now());
  const dispatch = deps.dispatch ?? dispatchWorkflowRun;
  try {
    const nowMs = now();
    const plan = planAutoDispatch({
      runs: collectOpenRuns(),
      config,
      nowMs,
      cooldowns,
      activeRunIds: new Set(listActiveDispatchRunIds()),
    });
    const result: AutoDriverRoundResult = {
      roundAt: new Date(nowMs).toISOString(),
      config,
      picks: plan.picks,
      skipped: plan.skipped,
      executed: [],
    };

    for (const pick of plan.picks) {
      // 一轮可能串行跑好几个工作流。用户中途关掉开关后，剩下的不该再开始推进。
      if (deps.force !== true && !getAutoDriverConfig().enabled) break;
      const beforeDone = countFinishedStages(getWorkflowRun(pick.runId));
      safeAppendEvent(pick.runId, "auto.dispatch_requested", "自动调度开始推进工作流", {
        mode: pick.mode,
        maxStages: config.maxStagesPerRun,
      });
      try {
        await dispatch({ runId: pick.runId, maxStages: config.maxStagesPerRun });
        const after = getWorkflowRun(pick.runId);
        let outcome = describeExecution(after);
        if (outcome === "advanced" && countFinishedStages(after) <= beforeDone) {
          // dispatch 正常返回，但这一轮没有任何阶段完成：典型是阶段执行器尚未注册，
          // 工作流被置回 paused。继续每轮重试会空转并刷审计事件，按"停手"处理。
          outcome = "no_progress";
        }
        result.executed.push({
          runId: pick.runId,
          outcome,
          status: after?.status ?? "unknown",
          message:
            outcome === "failed"
              ? "推进后出现失败阶段，已停止自动调度并进入冷却"
              : outcome === "stopped_for_approval"
                ? "已停在高风险阶段，等待人工批准"
                : outcome === "no_progress"
                  ? "本轮没有阶段被推进，已暂停该工作流的自动调度并进入冷却"
                  : outcome === "error"
                    ? "推进后工作流消失，已停止自动调度并进入冷却"
                    : "本轮已推进",
        });
        const cooled = outcome === "failed" || outcome === "error" || outcome === "no_progress";
        // 冷却从"出事的那一刻"算起，而不是本轮开始时：一个阶段跑几分钟再失败时，
        // 用轮次起始时间会悄悄少给几分钟冷却。
        if (cooled) cooldowns.set(pick.runId, now() + config.failureCooldownMs);
        safeAppendEvent(pick.runId, `auto.dispatch_${outcome}`, result.executed.at(-1)!.message, {
          status: after?.status ?? "unknown",
          cooldownMs: cooled ? config.failureCooldownMs : 0,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "自动调度推进失败";
        cooldowns.set(pick.runId, now() + config.failureCooldownMs);
        result.executed.push({ runId: pick.runId, outcome: "error", status: "unknown", message });
        safeAppendEvent(pick.runId, "auto.dispatch_error", message.slice(0, 1000), {
          cooldownMs: config.failureCooldownMs,
        });
      }
    }

    lastRound = result;
    return result;
  } finally {
    roundInFlight = false;
  }
}

export function isAutoDriverTimerActive(): boolean {
  return timer !== null;
}

export function stopAutoDriver(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** 只负责按给定间隔重排定时器，不触发任何一轮推进。 */
function armTimer(intervalMs: number): void {
  stopAutoDriver();
  timer = setInterval(() => {
    void runAutoDriverRound().catch(() => undefined);
  }, intervalMs);
  // 定时器不应该单独把进程钉住（测试与退出场景）。
  timer.unref?.();
}

/** 按当前配置起定时器；开关关闭时什么都不做（并把已有定时器停掉）。 */
export function startAutoDriver(): void {
  const config = getAutoDriverConfig();
  if (!config.enabled) {
    stopAutoDriver();
    return;
  }
  armTimer(config.intervalMs);
  // 开启后立刻跑一轮，用户不必等到第一个间隔。
  void runAutoDriverRound().catch(() => undefined);
}

export interface AutoDriverStatus {
  config: AutoDriverConfig;
  timerActive: boolean;
  lastRound: AutoDriverRoundResult | null;
  cooldowns: Array<{ runId: string; untilMs: number }>;
}

export function getAutoDriverStatus(): AutoDriverStatus {
  return {
    config: getAutoDriverConfig(),
    timerActive: isAutoDriverTimerActive(),
    lastRound,
    cooldowns: getAutoDriverCooldowns(),
  };
}
