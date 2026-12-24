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
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useState } from "react";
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
  onDismissJob: (jobId: string) => void;
  onBatchExportCompleted: (target: "jianying" | "mp4") => Promise<void>;
  onOpenPath: (targetPath: string) => Promise<void>;
}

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
  onDismissJob,
  onBatchExportCompleted,
  onOpenPath,
}: JobDockProps) {
  const [expanded, setExpanded] = useState(false);

  if (hiddenWhileHudOpen || jobs.length === 0) return null;

  const running = jobs.filter((j) => j.status === "running" || j.status === "queued");
  const done = jobs.filter((j) => j.status === "completed");
  const exportableDone = done.filter(
    (j) => j.sessionId && (j.kind === "generate_plan" || j.kind === "mashup_plan"),
  );
  const primary = running[0] ?? jobs[0];

  return (
    <div className="fixed bottom-4 right-5 z-40 flex flex-col items-end gap-2 select-none">
      {expanded && (
        <div
          role="region"
          aria-label="后台并发任务列表"
          className="ios-sheet-panel w-[356px] max-h-[60vh] overflow-y-auto ios-scroll p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between px-1">
            <div className="text-[12.5px] font-bold flex items-center gap-1.5">
              <Zap size={13} style={{ color: "var(--ios-blue)" }} />
              <span>后台任务队列（{jobs.length}）</span>
            </div>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="w-6 h-6 rounded-full flex items-center justify-center ios-press"
              style={{ background: "var(--ios-inset)", color: "var(--ios-label-2)" }}
              aria-label="收起任务列表"
            >
              <X size={12} />
            </button>
          </div>

          <div className="space-y-2">
            {jobs.map((job) => {
              const isActive = job.status === "running" || job.status === "queued";
              return (
                <div key={job.jobId} className="ios-subcard p-3 space-y-2 text-[11.5px]">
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
                        {(job.status === "failed" || job.status === "cancelled") && (
                          <AlertTriangle size={12} className="shrink-0" style={{ color: "var(--ios-orange)" }} />
                        )}
                        <span className="truncate">《{job.dramaTitle}》</span>
                      </div>
                      <div className="text-[11px] truncate mt-0.5" style={{ color: "var(--ios-label-3)" }}>
                        {job.status === "queued"
                          ? `排队中${job.queuePosition ? `（第 ${job.queuePosition} 位）` : ""}`
                          : job.detail || job.message}
                      </div>
                    </div>
                    <span className="font-mono text-[10.5px] tabular-nums shrink-0" style={{ color: "var(--ios-label-3)" }}>
                      {fmtElapsed(job.elapsedMs)}
                    </span>
                  </div>

                  {isActive && (
                    <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: "var(--ios-inset)" }}>
                      <div
                        className="h-full rounded-full ios-progress-bar transition-all duration-300"
                        style={{ width: `${Math.max(4, Math.min(100, job.percent))}%` }}
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-1.5">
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
                        onClick={() => onDismissJob(job.jobId)}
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
                  style={{ background: "var(--ios-green-tint)", color: "var(--ios-green-text)" }}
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

      {/* 折叠态：苹果毛玻璃悬浮药丸 */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-label="打开后台任务坞"
        className="ios-card ios-press px-4 py-2.5 rounded-full flex items-center gap-2.5 shadow-lg"
        style={{
          borderColor: running.length > 0 ? "var(--ios-blue-border)" : "var(--ios-green-border)",
          backdropFilter: "blur(24px)",
        }}
      >
        {running.length > 0 ? (
          <Loader2 size={14} className="animate-spin shrink-0" style={{ color: "var(--ios-blue)" }} />
        ) : (
          <CheckCircle2 size={14} className="shrink-0" style={{ color: "var(--ios-green)" }} />
        )}
        <span className="text-[12px] font-semibold tabular-nums whitespace-nowrap">
          {running.length > 0
            ? `${running.length} 部短剧后台处理中 · ${Math.round(primary.percent)}%`
            : `${done.length} 部短剧已完成`}
        </span>
        {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
    </div>
  );
}
