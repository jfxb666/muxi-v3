import { useEffect, useState, useCallback, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Film, ListChecks, Pause, Play, PlayCircle, RefreshCw, RotateCcw, FolderOpen, XCircle } from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Panel, PanelHead, fileNameOf } from "../components/ui";

interface RenderJob {
  id: string;
  clip_id: string;
  output_path: string;
  status: string;
  progress_stage: string;
  progress_percent: number;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface Clip {
  id: string;
  name: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

function formatTime(value: string): string {
  return value.slice(0, 19).replace("T", " ");
}

export function RendersPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  const [error, setError] = useState<string | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const [jobsRes, clipsRes] = await Promise.all([
      window.muxi.render.list({ projectId }) as Promise<IpcResult>,
      window.muxi.clips.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (jobsRes.ok) setJobs((jobsRes.data as RenderJob[]) || []);
    if (clipsRes.ok) setClips((clipsRes.data as Clip[]) || []);
  }, [projectId]);

  useEffect(() => {
    load();
    intervalRef.current = setInterval(load, 2000);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, [load]);

  const handleStartRender = async (clipId: string) => {
    setError(null);
    const res = (await window.muxi.render.start({ clipId })) as IpcResult;
    if (!res.ok) setError(res.error || "启动渲染失败");
    load();
  };

  // C-01：取消渲染改用共享 ConfirmDialog（原 window.confirm）。取消无副作用。
  const [cancelConfirm, setCancelConfirm] = useState<{ jobId: string } | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);

  const requestCancel = (jobId: string) => {
    setError(null);
    setCancelConfirm({ jobId });
    setCancelBusy(false);
  };

  const handleCancel = async (jobId: string) => {
    if (cancelBusy) return;
    setCancelBusy(true);
    await window.muxi.render.cancel({ jobId });
    setCancelBusy(false);
    setCancelConfirm(null);
    load();
  };

  const handleRetry = async (jobId: string) => {
    setError(null);
    const res = (await window.muxi.render.retry({ jobId })) as IpcResult;
    if (!res.ok) setError(res.error || "重试失败");
    load();
  };

  const handlePause = async (jobId: string) => {
    setError(null);
    const res = (await window.muxi.render.pause({ jobId })) as IpcResult;
    if (!res.ok) setError(res.error || "暂停失败");
    load();
  };

  const handleResume = async (jobId: string) => {
    setError(null);
    const res = (await window.muxi.render.resume({ jobId })) as IpcResult;
    if (!res.ok) setError(res.error || "继续失败");
    load();
  };

  const handleOpenFolder = async (outputPath: string) => {
    await window.muxi.shell.showItemInFolder(outputPath);
  };

  const getClipName = (clipId: string) => {
    const c = clips.find((x) => x.id === clipId);
    return c ? c.name || "（未命名）" : clipId.slice(0, 8);
  };

  const activeClips = clips.filter((c) => {
    const hasActiveJob = jobs.some((j) => j.clip_id === c.id && ["queued", "running", "qa_checking", "paused"].includes(j.status));
    return !hasActiveJob;
  });

  return (
    <div className="mui-page mui-page-tight">
      <PageHeader
        helpArticleId="render-qa-approval"
        eyebrow="渲染产物"
        icon={Film}
        title="渲染任务"
        subtitle="这里查看单片段渲染的记录、进度与产物文件；批量成片任务与暂停/继续/取消/重试等执行控制请到「任务中心」。"
        actions={(
          <>
            <button className="mui-btn" onClick={load}>
              <RefreshCw size={13} /> 刷新
            </button>
            <button className="mui-btn" onClick={() => navigate(`/project/${projectId}/tasks`)}>
              <ListChecks size={13} /> 前往任务中心
            </button>
          </>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="troubleshooting-render-failed">{error}</ErrorBanner>}

      {activeClips.length > 0 && (
        <Panel className="mb-4">
          <PanelHead title="可渲染的片段" icon={Play} meta={`${activeClips.length} 个`} />
          <div className="p-3 flex flex-wrap gap-2">
            {activeClips.map((c) => (
              <button
                key={c.id}
                className="mui-btn"
                onClick={() => handleStartRender(c.id)}
                title={`启动 FFmpeg 渲染「${c.name || "未命名"}」`}
              >
                <Play size={12} /> {c.name || "（未命名）"}
              </button>
            ))}
          </div>
        </Panel>
      )}

      {jobs.length === 0 ? (
        <EmptyState
          icon={Film}
          title="暂无渲染任务"
          hint="先在「剪辑片段」创建片段，然后从上方「可渲染的片段」启动 FFmpeg 渲染；渲染进度会实时更新。"
        />
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => (
            <div key={job.id} className="mui-render-job">
              <div className="mui-render-job-head flex items-center justify-between mb-2">
                <div className="font-medium text-sm min-w-0 truncate">{getClipName(job.clip_id)}</div>
                <StatusBadge status={job.status} />
              </div>
              <div className="text-xs mb-2 flex flex-wrap items-center gap-x-3 gap-y-0.5" style={{ color: "var(--color-text-muted)" }}>
                <span className="truncate min-w-0" title={job.output_path}>{fileNameOf(job.output_path)}</span>
                <span className="text-[10px] flex-shrink-0">更新于 {formatTime(job.updated_at)}</span>
              </div>
              {["running", "qa_checking", "paused"].includes(job.status) && (
                <div className="mb-2">
                  <div className="mui-render-progress h-1.5 rounded-full overflow-hidden" style={{ background: "var(--color-border)" }}>
                    <div
                      className="mui-render-progress-fill h-full rounded-full transition-all"
                      style={{ width: `${job.progress_percent}%`, background: "var(--color-primary)" }}
                    />
                  </div>
                  <div className="text-xs mt-1" style={{ color: "var(--color-text-muted)" }}>
                    {job.progress_stage} · {job.progress_percent.toFixed(0)}%
                  </div>
                </div>
              )}
              {job.error_message && (
                <div className="text-xs mb-2 px-2 py-1.5 rounded" style={{ background: "var(--color-surface-raised)", color: "var(--color-error)" }}>
                  <div className="break-words">{job.error_message}</div>
                  {job.error_code && <div className="text-[10px] mt-0.5 opacity-75">错误码：{job.error_code}</div>}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {["queued", "running"].includes(job.status) && (
                  <button className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-warning)" }}
                    onClick={() => handlePause(job.id)}>
                    <Pause size={12} /> 暂停
                  </button>
                )}
                {["queued", "running"].includes(job.status) && (
                  <button className="mui-btn mui-btn-danger !py-1 !text-[11px]"
                    onClick={() => requestCancel(job.id)}>
                    <XCircle size={12} /> 取消
                  </button>
                )}
                {job.status === "paused" && (
                  <>
                    <button className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-mint)" }}
                      onClick={() => handleResume(job.id)}>
                      <PlayCircle size={12} /> 继续
                    </button>
                    <button className="mui-btn mui-btn-danger !py-1 !text-[11px]"
                      onClick={() => requestCancel(job.id)}>
                      <XCircle size={12} /> 取消
                    </button>
                  </>
                )}
                {["failed", "cancelled", "qa_failed"].includes(job.status) && (
                  <>
                    <button className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-warning)" }}
                      onClick={() => handleRetry(job.id)}>
                      <RotateCcw size={12} /> 重试
                    </button>
                    <button className="mui-btn !py-1 !text-[11px]" title="在任务中心查看该任务的 QA 结果与事件日志"
                      onClick={() => navigate(`/project/${projectId}/tasks?task=${job.id}`)}>
                      <ListChecks size={12} /> 查看任务详情
                    </button>
                  </>
                )}
                {["completed"].includes(job.status) && (
                  <button className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-mint)" }}
                    onClick={() => handleOpenFolder(job.output_path)}>
                    <FolderOpen size={12} /> 打开文件位置
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {cancelConfirm && (
        <ConfirmDialog
          open
          onCancel={() => { if (!cancelBusy) setCancelConfirm(null); }}
          onConfirm={() => void handleCancel(cancelConfirm.jobId)}
          busy={cancelBusy}
          title="取消渲染任务"
          confirmLabel="取消任务"
          busyLabel="取消中…"
          description="确定取消该渲染任务吗？渲染会停止，已生成的临时文件将被清理；任务可重新发起。已完成的渲染不受影响。"
        />
      )}
    </div>
  );
}