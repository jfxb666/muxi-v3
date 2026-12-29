import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Film,
  FolderOpen,
  Layers,
  Loader2,
  RotateCcw,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { RunDiagnostics, safeRunText } from "./RunLogDrawer";
import { ExportQcSummaryBadge, summarizeDeliveryQc } from "./ExportQcSummaryList";
import type {
  BackgroundJobDto,
  BatchExportCompletedInputDto,
  BatchExportCompletedResultDto,
} from "../../../shared/duanju-ipc";

interface JobDockProps {
  jobs: BackgroundJobDto[];
  hiddenWhileHudOpen: boolean;
  batchExporting: boolean;
  batchExportResult: BatchExportCompletedResultDto | null;
  onOpenSession: (sessionId: string, kind: BackgroundJobDto["kind"]) => void;
  onOpenLog: (sessionId: string) => void;
  onCancelJob: (jobId: string) => void;
  onRetryJob: (jobId: string) => Promise<void>;
  onDismissJob: (jobId: string) => void;
  onBatchExportCompleted: (target: "jianying" | "mp4", items: BatchItems) => Promise<void>;
  onOpenPath: (targetPath: string) => Promise<void>;
}

const jobNames: Record<BackgroundJobDto["kind"], string> = {
  generate_plan: "短剧排片", mashup_plan: "混剪排片", export_mp4: "短剧 MP4",
  mashup_mp4: "混剪 MP4", export_draft: "剪映草稿",
};
const statusNames: Record<BackgroundJobDto["status"], string> = {
  running: "处理中", queued: "排队", completed: "已完成",
  interrupted: "已中断", cancelled: "已取消", failed: "失败",
};

function jobDetail(text: string, fallback: string) {
  const message = safeRunText(text).split(/\r?\n/)[0].trim();
  if (!message || /[{}]|<!doctype|<html|^\s*at\s|response body/i.test(message)) return fallback;
  return message.length > 180 ? `${message.slice(0, 180)}…` : message;
}

export function describeJob(job: BackgroundJobDto, retryingId: string | null = null) {
  const { status } = job;
  const needsAttention = status === "failed" || status === "interrupted";
  const canCancel = status === "running" || status === "queued";
  const retryDisabledReason = !needsAttention ? undefined
    : !job.canRetry ? "缺少恢复记录，请重新发起任务"
    : retryingId ? "正在提交重试，请稍候" : undefined;
  const action = status === "interrupted" ? "恢复" : "重试";
  const retryLabel = action + (job.kind === "mashup_plan" || job.kind === "generate_plan" ? "排片" : "导出");
  const label = statusNames[status];
  const detail = status === "queued" ? `排队中${job.queuePosition ? `（第 ${job.queuePosition} 位）` : ""}`
    : needsAttention ? jobDetail(job.error || job.message || job.detail || "", `任务${label}，请查看运行日志或重新发起任务`)
    : jobDetail(job.detail || job.message || "", label);
  return {
    label, detail, canCancel, retryLabel, retryDisabledReason, needsAttention,
    canRetry: needsAttention && !retryDisabledReason,
    percent: Number.isFinite(job.percent) ? Math.max(0, Math.min(100, Math.round(job.percent))) : 0,
  };
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}分${String(rem).padStart(2, "0")}秒` : `${rem}s`;
}

const batchLimit = 50;
const batchLimitText = `单批上限 ${batchLimit} 部`;
type BatchItems = BatchExportCompletedInputDto["items"];
type PlanJob = Pick<BackgroundJobDto, "status" | "kind" | "sessionId">;

function completedPlans<T extends PlanJob>(jobs: T[]) {
  const bySession = new Map<string, T>();
  for (const job of jobs) {
    if (job.status === "completed" && job.sessionId && !bySession.has(job.sessionId)
      && (job.kind === "generate_plan" || job.kind === "mashup_plan")) {
      bySession.set(job.sessionId, job);
    }
  }
  const plans: BatchItems = Array.from(bySession, ([sessionId, job]) => ({
    sessionId, workflowKind: job.kind === "mashup_plan" ? "mashup" : "series",
  }));
  return { plans, bySession };
}

export function completedPlanSessions(jobs: PlanJob[]) {
  return completedPlans(jobs).plans;
}

export function batchSelectionIssue(items: BatchItems) {
  if (!items.length) return "请至少选择一部已完成排片的剧目";
  if (items.length > batchLimit) return `${batchLimitText}，请减少勾选或分批交付`;
}

export function selectedPlanSessions(plans: BatchItems, selectedIds: readonly string[] | null) {
  if (selectedIds === null) return plans.slice(0, batchLimit);
  const selected = new Set(selectedIds);
  return plans.filter(plan => selected.has(plan.sessionId));
}

interface BatchDeliveryControlsProps extends Pick<JobDockProps, "jobs" | "batchExporting" | "onBatchExportCompleted"> {
  selectedIds: string[] | null;
  onSelectionChange: (ids: string[]) => void;
}

export function BatchDeliveryControls({
  jobs, selectedIds, onSelectionChange, batchExporting, onBatchExportCompleted,
}: BatchDeliveryControlsProps) {
  const hintId = useId();
  const { plans, bySession } = completedPlans(jobs);
  const items = selectedPlanSessions(plans, selectedIds);
  const selected = new Set(items.map(item => item.sessionId));
  const busyReason = batchExporting ? "正在批量交付，请等待完成" : undefined;
  const batchReason = busyReason ?? batchSelectionIssue(items);
  const limitReason = selected.size >= batchLimit ? `${batchLimitText}，请先取消其他勾选` : undefined;

  return (
    <div className="space-y-1.5 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <strong>批量一键交付</strong>
        <span role="status">已选 {items.length} / {plans.length} 部</span>
        <button type="button" className="ios-btn-glass px-2" disabled={batchExporting} title={busyReason}
          onClick={() => onSelectionChange(plans.slice(0, batchLimit).map(plan => plan.sessionId))}>
          全选前 {batchLimit} 项
        </button>
        <button type="button" className="ios-btn-glass px-2" disabled={batchExporting} title={busyReason}
          onClick={() => onSelectionChange([])}>清空</button>
      </div>
      {plans.length > batchLimit && <p className="tone-warn">{limitReason ?? `${batchLimitText}，可分批交付`}</p>}
      <div role="group" aria-label="选择批量交付剧目" className="max-h-32 overflow-y-auto ios-scroll space-y-1">
        {plans.map(({ sessionId, workflowKind }) => {
          const job = bySession.get(sessionId)!;
          const checked = selected.has(sessionId);
          const reason = busyReason ?? (!checked ? limitReason : undefined);
          return (
            <label key={sessionId} title={reason ?? job.episodesDir}
              className="flex items-center gap-2 px-1 py-0.5">
              <input type="checkbox" checked={checked} disabled={Boolean(reason)} title={reason}
                onChange={() => onSelectionChange(checked
                  ? [...selected].filter(id => id !== sessionId)
                  : [...selected, sessionId])} />
              <span className="min-w-0">
                <span className="block truncate">{workflowKind === "mashup" ? "混剪" : "原片"} · 《{job.dramaTitle}》</span>
                <span className="block break-all" style={{ color: "var(--ios-label-2)" }}>{job.episodesDir}</span>
              </span>
            </label>
          );
        })}
      </div>
      {batchReason && (
        <span id={hintId} className="flex items-center gap-1">
          {batchExporting && <Loader2 size={11} className="animate-spin" />}{batchReason}
        </span>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={Boolean(batchReason)}
          title={batchReason}
          aria-describedby={batchReason ? hintId : undefined}
          aria-label="一键全写剪映草稿"
          onClick={() => void onBatchExportCompleted("jianying", items)}
          className="ios-btn-tinted ios-press px-2.5 py-1.5 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1 disabled:opacity-40"
        >
          <Layers size={11} />
          <span>一键全写剪映草稿</span>
        </button>
        <button
          type="button"
          disabled={Boolean(batchReason)}
          title={batchReason}
          aria-describedby={batchReason ? hintId : undefined}
          aria-label="一键批量导 MP4"
          onClick={() => void onBatchExportCompleted("mp4", items)}
          className="ios-btn-primary ios-press px-2.5 py-1.5 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1 disabled:opacity-40"
        >
          <Film size={11} />
          <span>一键批量导 MP4</span>
        </button>
      </div>
    </div>
  );
}

export function JobDock({
  jobs,
  hiddenWhileHudOpen,
  batchExporting,
  batchExportResult,
  onOpenSession,
  onOpenLog,
  onCancelJob,
  onRetryJob,
  onDismissJob,
  onBatchExportCompleted,
  onOpenPath,
}: JobDockProps) {
  const [expanded, setExpanded] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);

  const hintId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const visible = !hiddenWhileHudOpen && jobs.length > 0;
  useEffect(() => {
    if (!expanded || !visible) return;
    panelRef.current?.focus();
    const collapse = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setExpanded(false);
      toggleRef.current?.focus();
    };
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !toggleRef.current?.contains(target)) setExpanded(false);
    };
    document.addEventListener("keydown", collapse);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      document.removeEventListener("keydown", collapse);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [expanded, visible]);

  if (!visible) return null;

  const running = jobs.filter((j) => j.status === "running");
  const queued = jobs.filter((j) => j.status === "queued");
  const done = jobs.filter((j) => j.status === "completed");
  const needsAttention = jobs.filter((j) => j.status === "failed" || j.status === "interrupted");
  const cancelled = jobs.filter((j) => j.status === "cancelled");
  const ordered = [...running, ...queued, ...needsAttention, ...done, ...cancelled];
  const retryableCount = needsAttention.filter((j) => j.canRetry).length;
  const exportableDone = completedPlanSessions(done);
  const doneText = done.every((job) => job.sessionId && (job.kind === "generate_plan" || job.kind === "mashup_plan"))
    ? `${exportableDone.length} 部短剧已完成` : `${done.length} 个任务已完成`;
  const primary = running[0] ?? queued[0];
  const percent = primary ? describeJob(primary).percent : 0;
  const failedCount = needsAttention.filter((job) => job.status === "failed").length;

  return (
    <aside className="job-dock select-none" aria-label="任务状态">
      <div className="dock-summary" role="status">
        <Layers size={14} />
        <strong>任务 {jobs.length}</strong>
        {running.length > 0 && <span>处理中 {running.length}</span>}
        {queued.length > 0 && <span>排队 {queued.length}</span>}
        {failedCount > 0 && <span className="tone-danger">失败 {failedCount}</span>}
        {needsAttention.length > failedCount && <span className="tone-warn">中断 {needsAttention.length - failedCount}</span>}
        {done.length > 0 && <span className="tone-good">完成 {done.length}</span>}
        {cancelled.length > 0 && <span>取消 {cancelled.length}</span>}
      </div>
      {expanded && (
        <div
          ref={panelRef}
          id="background-jobs"
          tabIndex={-1}
          role="region"
          aria-label="后台并发任务列表"
          className="job-panel ios-sheet-panel overflow-y-auto ios-scroll"
        >
          <div className="job-panel-heading">
            <div className="text-[12.5px] font-bold flex items-center gap-1.5">
              <Zap size={13} style={{ color: "var(--ios-blue)" }} />
              <span>后台任务队列（{jobs.length}）</span>
            </div>
            <button
              type="button"
              onClick={() => { setExpanded(false); toggleRef.current?.focus(); }}
              className="w-6 h-6 rounded-full flex items-center justify-center ios-press"
              style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
              aria-label="收起任务列表"
            >
              <X size={12} />
            </button>
          </div>

          {/* 批量一键交付条（支持多部已完成剧目一次全写剪映草稿或批量出 MP4 + 汇总表） */}
          {exportableDone.length >= 1 && (
            <div
              className="pb-2.5 mb-2.5 border-b space-y-2"
              style={{ borderColor: "var(--ios-separator)" }}
            >
              <BatchDeliveryControls jobs={done} selectedIds={selectedIds} onSelectionChange={setSelectedIds}
                batchExporting={batchExporting} onBatchExportCompleted={onBatchExportCompleted} />
              {batchExportResult && (
                <div
                  className="rounded-xl px-2.5 py-2 text-[11px] space-y-1.5"
                  role="status"
                  style={batchExportResult.failedCount
                    ? { background: "var(--ios-orange-tint)", color: "var(--ios-orange-text)" }
                    : { background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
                >
                  <div className="font-semibold">
                    批量交付完成：成功 {batchExportResult.successCount}/{batchExportResult.totalCount} 部
                    {batchExportResult.failedCount > 0 ? `（失败 ${batchExportResult.failedCount}）` : ""}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-label="打开总汇总表"
                      onClick={() => void onOpenPath(batchExportResult.summaryReportPath)}
                      className="ios-btn-glass px-2 py-0.5 rounded-lg text-[10.5px] font-semibold flex items-center gap-1"
                    >
                      <FileText size={10} />
                      <span>打开总汇总表</span>
                    </button>
                    <button
                      type="button"
                      aria-label="打开批量交付目录"
                      onClick={() => void onOpenPath(batchExportResult.outputRoot)}
                      className="ios-btn-glass px-2 py-0.5 rounded-lg text-[10.5px] font-medium flex items-center gap-1"
                    >
                      <FolderOpen size={10} />
                      <span>打开目录</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            {ordered.map((job, index) => {
              const view = describeJob(job, retryingId);
              const { canCancel: isActive, retryDisabledReason } = view;
              const descriptionId = retryDisabledReason ? `${hintId}-retry-${index}` : undefined;
              const name = `${jobNames[job.kind]}《${job.dramaTitle}》`;
              return (
                <div key={job.jobId} data-job-state={job.status} className="job-entry ios-subcard">
                  <div className="job-meta">
                    <strong>{jobNames[job.kind]}</strong>
                    <span>{view.label}{job.status === "running" ? ` · ${view.percent}%` : ""}</span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-[12.5px] truncate flex items-center gap-1.5">
                        {job.status === "running" && (
                          <Loader2 size={12} className="animate-spin shrink-0" style={{ color: "var(--ios-blue)" }} />
                        )}
                        {job.status === "queued" && (
                          <Clock size={12} className="shrink-0" style={{ color: "var(--ios-label-3)" }} />
                        )}
                        {job.status === "completed" && (
                          <CheckCircle2 size={12} className="shrink-0" style={{ color: "var(--ios-green)" }} />
                        )}
                        {(job.status === "failed" || job.status === "cancelled" || job.status === "interrupted") && (
                          <AlertTriangle size={12} className="shrink-0" style={{ color: "var(--ios-orange)" }} />
                        )}
                        <span className="truncate">《{job.dramaTitle}》</span>
                      </div>
                      <div title={view.detail} className={`job-detail ${view.needsAttention ? "tone-danger" : ""}`}>
                        {view.detail}
                      </div>
                    </div>
                    <span className="font-mono text-[10.5px] tabular-nums shrink-0" style={{ color: "var(--ios-label-3)" }}>
                      {fmtElapsed(job.elapsedMs)}
                    </span>
                  </div>

                  {isActive && (
                    <div
                      role="progressbar"
                      aria-label={`${job.dramaTitle}进度`}
                      aria-valuenow={view.percent}
                      className="w-full h-1.5 rounded-full overflow-hidden"
                      style={{ background: "var(--ios-inset)" }}
                    >
                      <div
                        className="h-full rounded-full ios-progress-bar transition-all duration-300"
                        style={{ width: `${view.percent}%` }}
                      />
                    </div>
                  )}

                  {view.needsAttention && <RunDiagnostics source={job} />}
                  {job.mp4Result && <ExportQcSummaryBadge qcSummary={summarizeDeliveryQc(job.mp4Result).summary} />}
                  {retryDisabledReason && (
                    <p id={descriptionId} className="text-[12px] text-[color:var(--ios-label-2)]">{retryDisabledReason}</p>
                  )}
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {job.mp4Result && (
                      <button
                        type="button"
                        aria-label={`打开成片目录 · ${name}`}
                        className="ios-btn-tinted px-2 mr-auto"
                        onClick={() => void onOpenPath(job.mp4Result!.outputDir)}
                      >
                        打开成片目录
                      </button>
                    )}
                    {view.needsAttention && (
                      <button
                        type="button"
                        disabled={!view.canRetry}
                        aria-label={`${view.retryLabel} · ${name}`}
                        aria-describedby={descriptionId}
                        title={retryDisabledReason}
                        onClick={() => {
                          setRetryingId(job.jobId);
                          void onRetryJob(job.jobId).finally(() => setRetryingId(null));
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                        style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                      >
                        {retryingId === job.jobId ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={11} />}
                        <span>{view.retryLabel}</span>
                      </button>
                    )}
                    {!isActive && job.sessionId && (
                      <>
                        <button
                          type="button"
                          aria-label={`查看运行日志 · ${name}`}
                          onClick={() => onOpenLog(job.sessionId!)}
                          className="ios-press px-2 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
                          style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                        >
                          <FileText size={10} />
                          <span>日志</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`去审片 · ${name}`}
                          onClick={() => {
                            onOpenSession(job.sessionId!, job.kind);
                            setExpanded(false);
                          }}
                          className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold"
                          style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                        >
                          去审片
                        </button>
                      </>
                    )}
                    {isActive ? (
                      <button
                        type="button"
                        aria-label={`取消任务 · ${name}`}
                        onClick={() => onCancelJob(job.jobId)}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-medium"
                        style={{ background: "var(--ios-red-tint)", color: "var(--ios-red-text)" }}
                      >
                        取消
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (jobs.length === 1) setExpanded(false);
                          onDismissJob(job.jobId);
                        }}
                        disabled={retryingId === job.jobId}
                        aria-describedby={retryingId === job.jobId ? descriptionId : undefined}
                        title={retryingId === job.jobId ? retryDisabledReason : undefined}
                        className="ios-press p-1 rounded-full"
                        style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}
                        aria-label={`移除任务 · ${name}`}
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <button
        type="button"
        ref={toggleRef}
        onClick={() => setExpanded((v) => !v)}
        aria-label="打开后台任务坞"
        aria-expanded={expanded}
        aria-controls={expanded ? "background-jobs" : undefined}
        className="dock-toggle ios-press"
      >
        {primary ? (
          <>
            <Loader2 size={14} className="animate-spin shrink-0" />
            <span className="truncate">{primary.dramaTitle} · {jobNames[primary.kind]}</span>
            <strong>{primary.status === "queued" ? "排队中" : `${percent}%`}</strong>
          </>
        ) : needsAttention.length ? (
          <>
            <AlertTriangle size={14} className="tone-warn" />
            <span>{retryableCount ? `${retryableCount} 个任务可重试` : "查看待处理任务"}</span>
          </>
        ) : (
          <span>{done.length ? doneText : "查看已取消任务"}</span>
        )}
        {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
    </aside>
  );
}
