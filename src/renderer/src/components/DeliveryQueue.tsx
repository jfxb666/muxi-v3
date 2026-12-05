import { useEffect, useState } from "react";
import { Filter, FolderOpen, Loader2, RotateCcw } from "lucide-react";
import { Chip } from "./ui";
import { artifactPathOf, heartbeatNote, planQueueGroups, queueLine, queuePlanLine, queueSummary, scopedJobs, siblingNote } from "../lib/delivery-queue";
import { retryButtonLabel, retrySplit } from "../lib/delivery-retry-env";
import { queueHealthLine } from "../lib/delivery-queue-health";
import { retryGate } from "../lib/delivery-retry-gate";
import { PLAN_BUCKET_COPY, planBuckets, planViewJobs, planViewLabel, stalePlanView, toggleBucketView, togglePlanView, type PlanView } from "../lib/delivery-plan-view";
import { untrackedNote, untrackedPlans } from "../lib/delivery-untracked";
import { filterStack } from "../lib/queue-filter-stack";
import { filterMemoryKey, parseFilterMemory, serializeFilterMemory } from "../lib/queue-filter-memory";
import { prioritizeSelected, selectedRowCount, selectionNote } from "../lib/delivery-selection";
import { breakdownLine, failureBreakdown, filterByGroup, toggleGroupFilter } from "../lib/delivery-failure-breakdown";
import type { DeliveryJobViewDto as DeliveryJobRow, EnvironmentHealthDto } from "../../../shared/schemas/delivery-ipc";
import type { EnvEscalation } from "../lib/delivery-env-escalation";

/**
 * 项目级交付队列。
 *
 * 面板原本只显示「选中计划」的两张卡，20 个变体一起交付时看不出哪条挂了。队列行是
 * 唯一同时回答「哪条、什么状态、试了几次、为什么停」的地方，所以从面板里拆出来单测：
 * 这里的三条规则——可重试数量由后端判定、进行中必须显示第几次、没耗时就写没有——
 * 一旦被改坏，用户看到的就是「按钮点了没反应」。
 */
/** 读不到 / 存坏了都当「没有筛选」；筛选只是视图状态，不该因为存储问题报错（§26.141）。 */
function readMemory(key: string | null) {
  if (!key) return null;
  try {
    return parseFilterMemory(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

export function DeliveryQueue({
  jobs,
  busy,
  selectedPlanId,
  onRetryAll,
  onRetryBlocked,
  onSelectPlan,
  health,
  escalation,
  filter,
  onFilter,
  onOpenArtifact,
  plans = [],
  nowMs = Date.now(),
  readLimit,
  projectId,
}: {
  jobs: DeliveryJobRow[];
  busy: string;
  selectedPlanId: string;
  onRetryAll: () => void;
  /** 环境项没解决时，按钮把动作交回面板去说明，而不是再失败一次。 */
  onRetryBlocked?: (note: string) => void;
  onSelectPlan: (planId: string) => void;
  health?: EnvironmentHealthDto | null;
  /** 重复失败证据；预检过期时仍能拦住无意义重试。 */
  escalation?: EnvEscalation | null;
  filter: string | null;
  onFilter: (next: string | null) => void;
  /** 打开这条任务自己的产物；参数是任务 facts 里的绝对路径。 */
  onOpenArtifact?: (path: string) => void;
  /** 只在筛选时用来数「还没交过」的计划；不传就不提示。 */
  plans?: Array<{ id: string }>;
  /** 计算「多久没心跳」的参照时刻；默认取渲染时刻，测试注入固定值。 */
  nowMs?: number;
  /** 读取时的条数上限：读满就可能还有更早的记录没读，头部要说明（§26.115）。 */
  readLimit?: number;
  /** 有值时按项目记住三层筛选（§26.141）；不传就不记，行为与之前一致。 */
  projectId?: string;
}) {
  if (jobs.length === 0) return null;
  const storageKey = projectId ? filterMemoryKey(projectId) : null;
  // 惰性初始化：首帧就是上次的样子，不闪一下「全部」再跳回筛选态。
  const [planView, setPlanView] = useState<PlanView | null>(() => readMemory(storageKey)?.planView ?? null);
  const stats = queueSummary(jobs);
  const buckets = planBuckets(jobs);
  const planLine = queuePlanLine(jobs);
  const gate = retryGate({ jobs, health, escalation });
  const healthLine = queueHealthLine({ health, jobs });
  // 归组计数与列表同源：筛到某一组后，旁边那排数字必须是「点下去会看到什么」（§26.142）。
  const scoped = scopedJobs(jobs, planView);
  const groups = failureBreakdown(scoped);
  const breakdown = breakdownLine(groups);
  const visible = prioritizeSelected(filterByGroup(scoped, filter), selectedPlanId);
  const untracked = untrackedNote(untrackedPlans(plans, jobs, planView));
  const selection = selectionNote(selectedRowCount(jobs, selectedPlanId));
  // 失败归组由父组件持有，只能回写一次；只回写「没在筛但存了筛」的情况，避免覆盖用户刚点的选择。
  useEffect(() => {
    if (!storageKey || filter !== null) return;
    const stored = readMemory(storageKey)?.filter ?? null;
    if (stored !== null) onFilter(stored);
    // 只在挂载时对齐一次：之后 filter 的变化都来自用户。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  // 三层任一变化就记一份；三层都空则删键（不留空对象）。
  useEffect(() => {
    if (!storageKey) return;
    const raw = serializeFilterMemory({ planView, filter });
    try {
      if (raw === null) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, raw);
    } catch {
      // 记不住不是错误：隐私模式或配额满时，筛选状态退回本次会话有效。
    }
  }, [storageKey, planView, filter]);

  const activeGroup = filter ? groups.find((group) => group.key === filter) : undefined;
  // 筛选指向的组已经消失（重试换了行、切了项目）：说清楚，别只留一片空白（§26.145）。
  const stale = stalePlanView(planView, jobs);
  // 三种筛选收成一句话 + 一次清除（§26.139）：同时开着时，各自一个清除按钮会让人不知道还剩几层。
  const stack = filterStack(
    {
      plan: planView ? planViewLabel(planView, jobs) : null,
      group: activeGroup ? activeGroup.label + " " + activeGroup.count : null,
      },
    // 筛选之后最常被问「我是不是漏看了」，所以带上「显示几条 / 共几条」（§26.140）。
    { shown: visible.length, total: jobs.length },
  );

  return (
    <div className="px-3 pt-2.5" data-testid="delivery-queue">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>项目交付队列</span>
        {typeof readLimit === "number" && readLimit > 0 && jobs.length >= readLimit && (
          <span
            className="text-[10px]"
            data-testid="queue-truncated"
            style={{ color: "var(--color-text-dim)" }}
            title="队列只读最近一批任务，更早的记录不在这里"
          >
            {"只读最近 " + readLimit + " 条，更早的没读"}
          </span>
        )}
        {buckets.length > 1 &&
          buckets.map((group) => (
            <button
              key={group.bucket}
              type="button"
              className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
              data-testid={"plan-bucket-" + group.bucket}
              style={planView?.kind === "bucket" && planView.bucket === group.bucket ? { borderColor: "var(--color-primary)" } : undefined}
              title="只看这一档的计划"
              onClick={() => {
                setPlanView((current) => toggleBucketView(current, group.bucket));
                // 选档即收起更窄的「只看某一组」：两层叠加常得到空集（§26.143）。
              }}
            >
              {PLAN_BUCKET_COPY[group.bucket]} {group.planIds.length}
            </button>
          ))}
          {stale && (
            <span className="flex items-center gap-1" data-testid="stale-plan-view">
              <span className="text-xs" style={{ color: "var(--color-text-dim)" }}>
                「{planViewLabel(stale, jobs)}」的方案已不在队列（重试换了行或换了项目）——这一条筛选已经空了
              </span>
              <button type="button" className="text-xs underline" onClick={() => setPlanView(null)}>
                清除这一条
              </button>
            </span>
          )}
        {stack.count > 0 && (
          <span className="flex items-center gap-1" data-testid="filter-stack">
            <Filter size={9} style={{ color: "var(--color-text-dim)" }} />
            <span className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }} title="按「计划维度 → 失败归组」的顺序叠加；计划维度里「只看某一组」比档更窄">
              {stack.text}
            </span>
            <button
              type="button"
              className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]"
              data-testid="filter-clear-all"
              onClick={() => {
                setPlanView(null);
                onFilter(null);
              }}
            >
              全部清除
            </button>
          </span>
        )}
        {selection && (
          <span className="text-[9.5px]" data-testid="plan-selection" style={{ color: "var(--color-text-dim)" }}>
            {selection}
          </span>
        )}
        {untracked && (
          <span className="text-[9.5px]" data-testid="plan-untracked" style={{ color: "var(--color-text-dim)" }}>
            {untracked}
          </span>
        )}
        {planLine && (
          <span className="text-[9.5px]" data-testid="queue-plan-rollup" style={{ color: "var(--color-text-dim)" }}>
            {planLine}
          </span>
        )}
        {(() => {
          const split = retrySplit(jobs, escalation ?? null);
          return split.retryable + split.blocked > 0 ? (
          <button
            className="mui-btn !px-2 !py-0.5 !text-[9.5px]"
            disabled={busy !== ""}
            title={gate.note ?? "只重排后端判定可重试、且次数未用尽的失败件；其余会被跳过并说明原因"}
            onClick={() => (gate.kind === "ready" ? onRetryAll() : onRetryBlocked?.(gate.note ?? ""))}
          >
            {busy === "retryAll" ? <Loader2 size={10} className="animate-spin" /> : <RotateCcw size={10} />}
            {split.blocked > 0 ? retryButtonLabel(split) : gate.label}
          </button>
          ) : null;
        })()}
        <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
          {["进行中 " + stats.active, "失败 " + stats.failed, "成功 " + stats.succeeded, "共 " + stats.total].join(" · ")}
        </span>
      </div>
      {healthLine && (
        <div className="mt-1 flex flex-wrap items-baseline gap-1.5" data-testid="queue-health">
          <Chip tone={healthLine.tone}>{healthLine.headline}</Chip>
          <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }} title={healthLine.detail}>{healthLine.detail}</span>
        </div>
      )}
      {breakdown && (
        <div className="mt-1 flex flex-wrap items-center gap-1" data-testid="failure-breakdown">
          <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }} title="按原因聚合：点一下只看这一类，再点取消">
            {breakdown}
          </span>
          {groups.map((group) => (
            <button
              key={group.key}
              type="button"
              title={group.fixable ? "这一类通常修一次就全好" : "这一类只能逐条排查"}
              onClick={() => onFilter(toggleGroupFilter(filter, group.key))}
              style={{ opacity: filter && filter !== group.key ? 0.55 : 1 }}
            >
              <Chip tone={group.fixable ? "warning" : "danger"}>
                {group.label} {group.count}
              </Chip>
            </button>
          ))}
          {filter && (
            <button className="mui-btn !px-1.5 !py-0.5 !text-[8.5px]" onClick={() => onFilter(null)}>
              显示全部（{jobs.length}）
            </button>
          )}
        </div>
      )}
      <div className="mt-1 max-h-44 overflow-auto rounded" style={{ border: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
        {planQueueGroups(visible).map((group) => (
          <div key={"queue-group-" + group.planId}>
            {group.rows.length > 1 && (
              <button
                type="button"
                className="w-full px-2 py-0.5 text-left text-[9px]"
                data-testid="queue-group"
                title="同一方案的这几次尝试/两个目标收在一起；点一下只看这一组，再点取消"
                onClick={() => setPlanView((current) => togglePlanView(current, group.planId))}
                style={{
                  color: planView?.kind === "plan" && planView.planId === group.planId ? "var(--color-primary)" : "var(--color-text-dim)",
                  borderTop: "1px solid var(--color-border, rgba(255,255,255,0.06))",
                }}
              >
                {"方案 …" + group.planId.slice(-6) + " · " + group.label}
                {planView?.kind === "plan" && planView.planId === group.planId ? " · 只看这一组" : ""}
              </button>
            )}
            {group.rows.map((job) => {
          const line = queueLine(job);
          const active = line.planId === selectedPlanId;
          // 产物路径来自这条任务自己的 facts：历史任务不属于当前选中的版本。
          const artifact = artifactPathOf(job);
          // 兄弟目标的状态：让「一个成功一个失败」在行内就能看见。
          const sibling = siblingNote(jobs, job);
          // 心跳停顿：状态是 running 不代表还活着，只有心跳能证明。
          const quiet = heartbeatNote(job, nowMs);
          return (
            <div
              key={line.jobId}
              className="flex items-center gap-1 border-b last:border-b-0"
              style={{
                borderColor: "var(--color-border, rgba(255,255,255,0.06))",
                background: active ? "var(--color-surface-2, rgba(255,255,255,0.04))" : undefined,
              }}
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-left px-2 py-1"
                title={line.detail}
                onClick={() => onSelectPlan(line.planId)}
              >
                <span className="flex items-center gap-1.5">
                  <span className="font-mono text-[9px]" style={{ color: "var(--color-text-dim)" }}>…{line.planShort}</span>
                  <Chip tone={line.tone}>{line.target === "mp4" ? "MP4" : "剪映"}</Chip>
                  <span
                    className="font-mono text-[9px]"
                    title={line.planIsHead === false ? "这条任务属于已被取代的版本" : undefined}
                    style={{ color: line.planIsHead === false ? "var(--color-text-dim)" : "var(--color-text-muted)" }}
                  >
                    {line.versionLabel}
                  </span>
                  <span className="text-[9.5px] truncate" style={{ color: "var(--color-text-muted)" }}>{line.headline}</span>
                {sibling && <Chip tone={sibling.tone}>{sibling.label}</Chip>}
                </span>
                <span className="block text-[9px] truncate" style={{ color: "var(--color-text-dim)" }}>{line.detail}</span>
                {quiet && (
                  <span className="block text-[9px] truncate" data-testid="queue-quiet" style={{ color: "var(--color-warning, #e6b450)" }}>
                    {quiet}
                  </span>
                )}
              </button>
              {artifact && onOpenArtifact && (
                <button
                  type="button"
                  className="shrink-0 px-1.5 py-1"
                  title={`打开产物：${artifact}`}
                  aria-label="打开产物"
                  onClick={() => onOpenArtifact(artifact)}
                >
                  <FolderOpen size={11} style={{ color: "var(--color-text-dim)" }} />
                </button>
              )}
            </div>
            );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
