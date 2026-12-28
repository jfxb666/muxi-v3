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
import { useEffect, useRef, useState } from "react";
import { ExportQcSummaryBadge } from "./ExportQcSummaryList";
import type {
  BackgroundJobDto,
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
  onBatchExportCompleted: (target: "jianying" | "mp4") => Promise<void>;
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

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}分${String(rem).padStart(2, "0")}秒` : `${rem}s`;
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

  const running = jobs.filter((j) => j.status === "running" || j.status === "queued");
  const done = jobs.filter((j) => j.status === "completed");
  const needsAttention = jobs.filter((j) => j.status === "failed" || j.status === "interrupted");
  const cancelled = jobs.filter((j) => j.status === "cancelled");
  const ordered = [...running, ...needsAttention, ...done, ...cancelled];
  const retryableCount = needsAttention.filter((j) => j.canRetry).length;
  const exportableDone = done.filter(
    (j) => j.sessionId && (j.kind === "generate_plan" || j.kind === "mashup_plan"),
  );
  const completedPlans = done.filter((job) => job.kind === "generate_plan" || job.kind === "mashup_plan");
  const doneText = completedPlans.length === done.length
    ? `${done.length} 部短剧已完成` : `${done.length} 个任务已完成`;
  const primary = running.find((j) => j.status === "running") ?? running[0];
  const percent = primary ? Math.max(0, Math.min(100, Math.round(primary.percent))) : 0;

  return (
    <aside className="job-dock select-none" aria-label="任务状态">
      <div className="dock-summary">
        <Layers size={14} />
        <strong>任务 {jobs.length}</strong>
        {done.length > 0 && <span className="tone-good">完成 {done.length}</span>}
        {needsAttention.length > 0 && <span className="tone-warn">待处理 {needsAttention.length}</span>}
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

          <div className="space-y-2">
            {ordered.map((job) => {
              const isActive = job.status === "running" || job.status === "queued";
              return (
                <div key={job.jobId} data-job-state={job.status} className="job-entry ios-subcard">
                  <div className="job-meta">
                    <strong>{jobNames[job.kind]}</strong>
                    <span>{statusNames[job.status]}{isActive ? ` · ${Math.round(job.percent)}%` : ""}</span>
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
                      <div title={job.error || job.message} className="job-detail" style={{ color: "var(--ios-label-3)" }}>
                        {job.status === "queued"
                          ? `排队中${job.queuePosition ? `（第 ${job.queuePosition} 位）` : ""}`
                          : job.error || job.detail || job.message}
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
                      aria-valuenow={Math.max(0, Math.min(100, Math.round(job.percent)))}
                      className="w-full h-1.5 rounded-full overflow-hidden"
                      style={{ background: "var(--ios-inset)" }}
                    >
                      <div
                        className="h-full rounded-full ios-progress-bar transition-all duration-300"
                        style={{ width: `${Math.max(4, Math.min(100, job.percent))}%` }}
                      />
                    </div>
                  )}

                  {job.mp4Result && <ExportQcSummaryBadge qcSummary={job.mp4Result.qcSummary} />}
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {job.mp4Result && (
                      <button
                        type="button"
                        className="ios-btn-tinted px-2 mr-auto"
                        onClick={() => void onOpenPath(job.mp4Result!.outputDir)}
                      >
                        打开成片目录
                      </button>
                    )}
                    {job.canRetry && (
                      <button
                        type="button"
                        disabled={retryingId !== null}
                        onClick={() => {
                          setRetryingId(job.jobId);
                          void onRetryJob(job.jobId).finally(() => setRetryingId(null));
                        }}
                        className="ios-press px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                        style={{ background: "var(--ios-blue-tint)", color: "var(--ios-blue-text)" }}
                      >
                        {retryingId === job.jobId ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={11} />}
                        <span>{job.status === "interrupted" ? "恢复" : "重试"}{job.stage === "mp4" ? "导出" : "排片"}</span>
                      </button>
                    )}
                    {job.status === "completed" && job.sessionId && (
                      <>
                        <button
                          type="button"
                          onClick={() => onOpenLog(job.sessionId!)}
                          className="ios-press px-2 py-1 rounded-full text-[11px] font-medium flex items-center gap-1"
                          style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
                        >
                          <FileText size={10} />
                          <span>日志</span>
                        </button>
                        <button
                          type="button"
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
                        className="ios-press p-1 rounded-full"
                        style={{ background: "var(--ios-inset)", color: "var(--ios-label-3)" }}
                        aria-label={`移除任务 ${job.dramaTitle}`}
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 批量一键交付条（支持多部已完成剧目一次全写剪映草稿或批量出 MP4 + 汇总表） */}
          {exportableDone.length >= 1 && (
            <div
              className="pt-2.5 border-t space-y-2"
              style={{ borderColor: "var(--ios-separator)" }}
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold" style={{ color: "var(--ios-label-2)" }}>
                  批量一键交付（已完成 {exportableDone.length} 部剧）
                </span>
                {batchExporting && (
                  <span className="flex items-center gap-1" style={{ color: "var(--ios-blue-text)" }}>
                    <Loader2 size={11} className="animate-spin" />
                    <span>批量交付中…</span>
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={batchExporting}
                  onClick={() => void onBatchExportCompleted("jianying")}
                  className="ios-btn-tinted ios-press px-2.5 py-1.5 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1 disabled:opacity-40"
                >
                  <Layers size={11} />
                  <span>一键全写剪映草稿</span>
                </button>
                <button
                  type="button"
                  disabled={batchExporting}
                  onClick={() => void onBatchExportCompleted("mp4")}
                  className="ios-btn-primary ios-press px-2.5 py-1.5 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1 disabled:opacity-40"
                >
                  <Film size={11} />
                  <span>一键批量导 MP4</span>
                </button>
              </div>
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
                      onClick={() => void onOpenPath(batchExportResult.summaryReportPath)}
                      className="ios-btn-glass px-2 py-0.5 rounded-lg text-[10.5px] font-semibold flex items-center gap-1"
                    >
                      <FileText size={10} />
                      <span>打开总汇总表</span>
                    </button>
                    <button
                      type="button"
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
            <strong>{percent}%</strong>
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
