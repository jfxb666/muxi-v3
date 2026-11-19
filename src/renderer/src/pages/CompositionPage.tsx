import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Check, X, FolderOpen } from "lucide-react";

interface RenderJob {
  id: string; clip_id: string; variant_id: string | null; batch_id: string | null;
  output_path: string; status: string; error_message: string | null; progress_percent: number;
}

interface Approval {
  id: string; render_job_id: string; decision: string; reason: string | null; output_path: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

export function CompositionPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const [jobsRes, approvalsRes] = await Promise.all([
      window.muxi.render.list({ projectId }) as Promise<IpcResult>,
      window.muxi.approvals.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (jobsRes.ok) setJobs((jobsRes.data as RenderJob[]) || []);
    if (approvalsRes.ok) setApprovals((approvalsRes.data as Approval[]) || []);
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const batchJobs = jobs.filter((j) => j.variant_id);
  const approvalMap = new Map(approvals.map((a) => [a.render_job_id, a]));

  const handleApprove = async (jobId: string, decision: "approved" | "rejected") => {
    setError(null);
    if (decision === "approved") {
      const job = batchJobs.find((j) => j.id === jobId);
      if (job?.status === "qa_failed") { setError("QA 未通过，不能批准"); return; }
    }
    const reason = decision === "rejected" ? window.prompt("驳回原因（可选）：") || undefined : undefined;
    const res = (await window.muxi.approvals.create({ renderJobId: jobId, decision, reason })) as IpcResult;
    if (!res.ok) setError(res.error || "操作失败");
    load();
  };

  const handleOpen = async (outputPath: string) => {
    await window.muxi.shell.showItemInFolder(outputPath);
  };

  return (
    <div>
      <h1 className="text-xl font-bold mb-2">组合编排与交付审核</h1>
      <p className="text-xs mb-6" style={{ color: "var(--color-text-muted)" }}>
        QA 通过且人工批准的成片才能导出交付。阻断项存在时批准按钮不可用。
      </p>

      {error && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>{error}</div>}

      {batchJobs.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">暂无批量渲染任务</p>
          <p className="text-sm">在「批量生产」中生成方案并渲染后，这里可以逐条审核交付。</p>
        </div>
      ) : (
        <div className="space-y-3">
          {batchJobs.map((job) => {
            const approval = approvalMap.get(job.id);
            const canApprove = ["completed"].includes(job.status) && !approval;
            return (
              <div key={job.id} className="px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-sm font-medium">{job.output_path.split(/[\\/]/).pop()}</div>
                  <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>{job.status}{approval ? ` · ${approval.decision === "approved" ? "已批准" : "已驳回"}` : ""}</div>
                </div>
                {job.error_message && <div className="text-xs mb-2" style={{ color: "var(--color-error)" }}>{job.error_message}</div>}
                <div className="flex gap-2">
                  {canApprove && (
                    <>
                      <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                        onClick={() => handleApprove(job.id, "approved")}>
                        <Check size={12} /> 批准交付
                      </button>
                      <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-error)", border: "1px solid var(--color-error)" }}
                        onClick={() => handleApprove(job.id, "rejected")}>
                        <X size={12} /> 驳回
                      </button>
                    </>
                  )}
                  {job.status === "completed" && (
                    <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }}
                      onClick={() => handleOpen(job.output_path)}>
                      <FolderOpen size={12} /> 打开位置
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
