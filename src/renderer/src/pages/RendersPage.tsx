import { useEffect, useState, useCallback, useRef } from "react";
import { useParams } from "react-router-dom";
import { Play, XCircle, RotateCcw, FolderOpen, RefreshCw, Pause, PlayCircle } from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";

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

export function RendersPage() {
  const { projectId } = useParams<{ projectId: string }>();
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

  const handleCancel = async (jobId: string) => {
    if (!window.confirm("确定取消该渲染任务吗？已生成的临时文件将被清理。")) return;
    await window.muxi.render.cancel({ jobId });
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
    <div className="mui-page mui-utility-page mui-renders-page">
      <div className="mui-utility-head flex items-center justify-between mb-6">
        <h1 className="text-xl font-bold">渲染任务</h1>
        <button className="flex items-center gap-1.5 px-3 py-1.5 rounded text-sm" style={{ color: "var(--color-text-muted)" }}
          onClick={load}>
          <RefreshCw size={14} /> 刷新
        </button>
      </div>

      {error && (
        <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>
          {error}
        </div>
      )}

      {activeClips.length > 0 && (
        <div className="mui-render-available mb-6">
          <h2 className="text-sm mb-2" style={{ color: "var(--color-text-muted)" }}>可渲染的片段</h2>
          <div className="flex flex-wrap gap-2">
            {activeClips.map((c) => (
              <button
                key={c.id}
                className="flex items-center gap-1.5 px-3 py-2 rounded text-sm"
                style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}
                onClick={() => handleStartRender(c.id)}
              >
                <Play size={13} /> {c.name || "（未命名）"}
              </button>
            ))}
          </div>
        </div>
      )}

      {jobs.length === 0 ? (
        <div className="mui-empty-state text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">暂无渲染任务</p>
          <p className="text-sm">先创建片段，然后从这里启动 FFmpeg 渲染。</p>
        </div>
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => (
            <div key={job.id} className="mui-render-job px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
              <div className="mui-render-job-head flex items-center justify-between mb-2">
                <div className="font-medium text-sm">{getClipName(job.clip_id)}</div>
                <StatusBadge status={job.status} />
              </div>
              <div className="text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
                {job.output_path.split(/[\\/]/).pop()}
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
                  {job.error_code}: {job.error_message}
                </div>
              )}
              <div className="flex gap-2">
                {["queued", "running"].includes(job.status) && (
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                    style={{ color: "var(--color-warning)", border: "1px solid var(--color-warning)" }}
                    onClick={() => handlePause(job.id)}>
                    <Pause size={12} /> 暂停
                  </button>
                )}
                {["queued", "running"].includes(job.status) && (
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                    style={{ color: "var(--color-error)", border: "1px solid var(--color-error)" }}
                    onClick={() => handleCancel(job.id)}>
                    <XCircle size={12} /> 取消
                  </button>
                )}
                {job.status === "paused" && (
                  <>
                    <button className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                      style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                      onClick={() => handleResume(job.id)}>
                      <PlayCircle size={12} /> 继续
                    </button>
                    <button className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                      style={{ color: "var(--color-error)", border: "1px solid var(--color-error)" }}
                      onClick={() => handleCancel(job.id)}>
                      <XCircle size={12} /> 取消
                    </button>
                  </>
                )}
                {["failed", "cancelled", "qa_failed"].includes(job.status) && (
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                    style={{ color: "var(--color-warning)", border: "1px solid var(--color-warning)" }}
                    onClick={() => handleRetry(job.id)}>
                    <RotateCcw size={12} /> 重试
                  </button>
                )}
                {["completed"].includes(job.status) && (
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                    style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                    onClick={() => handleOpenFolder(job.output_path)}>
                    <FolderOpen size={12} /> 打开文件位置
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

