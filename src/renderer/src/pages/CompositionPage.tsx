import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import {
  Check, X, FolderOpen, Plus, Trash2, GripVertical, Save, RotateCcw, Play, AlertTriangle, History,
} from "lucide-react";

interface Batch {
  id: string; name: string; target_count: number; status: string;
  duration_min_sec: number; duration_max_sec: number; dedupe_threshold: number;
}

interface Variant {
  id: string; strategy_type: string; title: string; hook: string; status: string;
  plan_status: string; segment_count: number; total_duration_ms: number;
}

interface EvidenceItem {
  id: string; text: string; start_ms: number; end_ms: number;
}

interface Candidate {
  id: string; asset_id: string; start_ms: number; end_ms: number; reason: string;
  evidence_status: string; evidence: EvidenceItem[];
}

interface SegmentRow {
  id: string; candidate_id: string; order_index: number; role: string;
  effective_start_ms: number; effective_end_ms: number;
  start_ms: number; end_ms: number; asset_id: string; reason: string; evidence_status: string;
}

interface EditableSegment {
  candidateId: string; startMs: number; endMs: number; role: string;
}

interface Validation {
  ok: boolean; errors: string[]; warnings: string[]; totalDurationMs: number; segmentCount: number;
}

interface VersionRow {
  id: string; version: number; label: string; created_at: string;
}

interface RenderJob {
  id: string; variant_id: string | null; output_path: string; status: string;
  error_message: string | null; progress_percent: number;
}

interface Approval {
  id: string; render_job_id: string; decision: string; reason: string | null; output_path: string;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

function timecode(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  return `${Math.floor(totalSec / 60)}:${String(Math.floor(totalSec % 60)).padStart(2, "0")}`;
}

const evidenceLabel: Record<string, string> = {
  verified: "有场景证据",
  inferred: "模型推断",
  manual: "手工片段",
  human_verified: "人工已核实",
};

export function CompositionPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [variants, setVariants] = useState<Variant[]>([]);
  const [variantId, setVariantId] = useState("");
  const [pool, setPool] = useState<Candidate[]>([]);
  const [segments, setSegments] = useState<EditableSegment[]>([]);
  const [savedSegments, setSavedSegments] = useState<EditableSegment[]>([]);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentBatch = batches.find((batch) => batch.id === batchId);
  const currentVariant = variants.find((variant) => variant.id === variantId);

  const loadBatches = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.batches.list({ projectId })) as IpcResult;
    if (!res.ok) { setError(res.error || "加载批次失败"); return; }
    const list = (res.data as Batch[]) || [];
    setBatches(list);
    if (list.length > 0 && !batchId) setBatchId(list[0].id);
  }, [projectId, batchId]);

  const loadPool = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.candidates.list({ projectId })) as IpcResult;
    if (!res.ok) { setError(res.error || "加载候选失败"); return; }
    const list = ((res.data as Candidate[]) || []).filter(
      (candidate) => candidate.evidence_status !== "inferred"
    );
    setPool(list);
  }, [projectId]);

  const loadJobs = useCallback(async () => {
    if (!projectId) return;
    const [jobsRes, approvalsRes] = await Promise.all([
      window.muxi.render.list({ projectId }) as Promise<IpcResult>,
      window.muxi.approvals.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (jobsRes.ok) setJobs(((jobsRes.data as RenderJob[]) || []).filter((job) => job.variant_id));
    if (approvalsRes.ok) setApprovals((approvalsRes.data as Approval[]) || []);
  }, [projectId]);

  useEffect(() => { loadBatches(); loadPool(); loadJobs(); }, [loadBatches, loadPool, loadJobs]);

  const loadVariants = useCallback(async (id: string) => {
    if (!id) return;
    const res = (await window.muxi.batches.variants({ batchId: id })) as IpcResult;
    if (!res.ok) { setError(res.error || "加载方案失败"); return; }
    const list = (res.data as Variant[]) || [];
    setVariants(list);
    setVariantId((previous) => (list.some((variant) => variant.id === previous) ? previous : (list[0]?.id || "")));
  }, []);

  useEffect(() => { if (batchId) loadVariants(batchId); }, [batchId, loadVariants]);

  const loadVariantDetail = useCallback(async (id: string) => {
    if (!id) { setSegments([]); setValidation(null); setVersions([]); return; }
    const [segmentsRes, validateRes, versionsRes] = await Promise.all([
      window.muxi.batches.segments({ variantId: id }) as Promise<IpcResult>,
      window.muxi.batches.validate({ variantId: id }) as Promise<IpcResult>,
      window.muxi.batches.versions({ variantId: id }) as Promise<IpcResult>,
    ]);
    if (segmentsRes.ok) {
      const rows = (segmentsRes.data as SegmentRow[]) || [];
      const editable = rows.map((row) => ({
        candidateId: row.candidate_id,
        startMs: row.effective_start_ms,
        endMs: row.effective_end_ms,
        role: row.role,
      }));
      setSegments(editable);
      setSavedSegments(editable);
    }
    if (validateRes.ok) setValidation(validateRes.data as Validation);
    if (versionsRes.ok) setVersions((versionsRes.data as VersionRow[]) || []);
  }, []);

  useEffect(() => { if (variantId) loadVariantDetail(variantId); }, [variantId, loadVariantDetail]);

  const poolMap = new Map(pool.map((candidate) => [candidate.id, candidate]));

  const addSegment = (candidate: Candidate) => {
    setSegments((prev) => [
      ...prev,
      { candidateId: candidate.id, startMs: candidate.start_ms, endMs: candidate.end_ms, role: "body" },
    ]);
    setMessage(null);
  };

  const removeSegment = (index: number) => {
    setSegments((prev) => prev.filter((_, i) => i !== index));
  };

  const moveSegment = (from: number, to: number) => {
    setSegments((prev) => {
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  };

  const updateSegmentRange = (index: number, field: "startMs" | "endMs", value: number) => {
    setSegments((prev) =>
      prev.map((segment, i) => (i === index ? { ...segment, [field]: Math.round(value * 1000) } : segment))
    );
  };

  const handleSave = async () => {
    if (!variantId) return;
    setError(null); setMessage(null);
    const res = (await window.muxi.batches.savePlan({
      variantId,
      segments: segments.map((segment) => ({
        candidateId: segment.candidateId,
        startMs: segment.startMs,
        endMs: segment.endMs,
        role: segment.role,
      })),
      label: "手动编排",
    })) as IpcResult;
    const data = res.data as { validation: Validation; version: VersionRow } | undefined;
    if (res.ok && data) {
      setValidation(data.validation);
      setSavedSegments(segments);
      setVersions((prev) => [data.version, ...prev]);
      setMessage(data.validation.ok ? `方案已保存为 v${data.version.version}` : `已保存，但校验未通过：${data.validation.errors.join("；")}`);
      loadVariants(batchId);
    } else {
      setError(res.error || "保存方案失败");
    }
  };

  const handleRestore = async (versionId: string) => {
    if (!variantId) return;
    setError(null); setMessage(null);
    const res = (await window.muxi.batches.restoreVersion({ variantId, versionId })) as IpcResult;
    if (res.ok) {
      setMessage("已恢复历史版本并生成新版本");
      await loadVariantDetail(variantId);
      loadVariants(batchId);
    } else {
      setError(res.error || "恢复版本失败");
    }
  };

  const handleValidate = async () => {
    if (!variantId) return;
    if (dirty) {
      const saveRes = (await window.muxi.batches.savePlan({
        variantId,
        segments,
        label: "校验前保存",
      })) as IpcResult;
      const saveData = saveRes.data as { validation: Validation; version: VersionRow } | undefined;
      if (!saveRes.ok || !saveData) { setError(saveRes.error || "保存失败"); return; }
      setSavedSegments(segments);
      setVersions((prev) => [saveData.version, ...prev]);
    }
    const res = (await window.muxi.batches.validate({ variantId })) as IpcResult;
    if (res.ok) {
      const result = res.data as Validation;
      setValidation(result);
      setMessage(result.ok ? "方案校验通过" : `校验未通过：${result.errors.join("；")}`);
    } else {
      setError(res.error || "校验失败");
    }
  };

  const handleRender = async () => {
    if (!batchId || !variantId) return;
    setError(null); setMessage(null);
    const res = (await window.muxi.batches.startRender({ projectId: projectId!, batchId, variantId })) as IpcResult;
    if (res.ok) {
      const job = res.data as RenderJob;
      setMessage(`渲染任务已排队：${job.id.slice(0, 8)}`);
      loadJobs();
    } else {
      setError(res.error || "启动渲染失败");
    }
  };

  const handleApprove = async (jobId: string, decision: "approved" | "rejected") => {
    setError(null);
    const reason = decision === "rejected" ? window.prompt("驳回原因（可选）：") || undefined : undefined;
    const res = (await window.muxi.approvals.create({ renderJobId: jobId, decision, reason })) as IpcResult;
    if (!res.ok) setError(res.error || "操作失败");
    loadJobs();
  };

  const approvalMap = new Map(approvals.map((approval) => [approval.render_job_id, approval]));
  const dirty = JSON.stringify(segments) !== JSON.stringify(savedSegments);

  return (
    <div>
      <h1 className="text-xl font-bold mb-2">组合编排与交付审核</h1>
      <p className="text-xs mb-6" style={{ color: "var(--color-text-muted)" }}>
        从已通过且带证据的片段池组合方案。拖拽排序、裁剪入出点、保存版本；validator 通过后才能渲染。
      </p>

      {error && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>{error}</div>}
      {message && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-surface-raised)", color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}>{message}</div>}

      <div className="flex gap-3 mb-4">
        <select className="px-3 py-2 rounded text-sm" value={batchId} onChange={(e) => { setBatchId(e.target.value); setVariantId(""); }}
          style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
          {batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.name || batch.id.slice(0, 8)}</option>)}
        </select>
        <select className="px-3 py-2 rounded text-sm flex-1" value={variantId} onChange={(e) => setVariantId(e.target.value)}
          style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
          {variants.length === 0 && <option value="">暂无方案</option>}
          {variants.map((variant) => (
            <option key={variant.id} value={variant.id}>
              {variant.title} · {variant.strategy_type} · {variant.segment_count} 段 · {(variant.total_duration_ms / 1000).toFixed(1)}s
            </option>
          ))}
        </select>
        {currentBatch && (
          <div className="text-xs px-3 py-2 rounded" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
            目标时长 {currentBatch.duration_min_sec}–{currentBatch.duration_max_sec}s
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-4 mb-4">
        <div className="p-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
          <div className="text-sm font-medium mb-2">可用片段池 <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>{pool.length}</span></div>
          <div className="space-y-2 max-h-96 overflow-auto">
            {pool.length === 0 ? (
              <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>没有已通过且带证据的片段。请先在高光审核中通过候选。</div>
            ) : pool.map((candidate) => (
              <div key={candidate.id} className="p-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                <div className="flex items-center justify-between">
                  <div className="text-xs font-medium">{timecode(candidate.start_ms)} → {timecode(candidate.end_ms)}</div>
                  <span className="text-xs" style={{ color: "var(--color-mint)" }}>{evidenceLabel[candidate.evidence_status] || candidate.evidence_status}</span>
                </div>
                <div className="text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>{candidate.reason.slice(0, 60)}</div>
                <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-primary)", border: "1px solid var(--color-primary)" }}
                  onClick={() => addSegment(candidate)}>
                  <Plus size={12} /> 加入时间线
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="col-span-2 p-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-medium">时间线 <span className="text-xs" style={{ color: "var(--color-text-muted)" }}>{segments.length} 段</span></div>
            <div className="flex gap-2">
              <button className="text-xs px-2 py-1 rounded" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                onClick={() => setSegments(savedSegments)} disabled={!dirty}>
                撤销未保存
              </button>
              <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}
                onClick={handleValidate} disabled={!variantId}>
                <RotateCcw size={12} /> 重新校验
              </button>
              <button className="flex items-center gap-1 text-xs px-2 py-1 rounded text-white" style={{ background: "var(--color-primary-strong)" }}
                onClick={handleSave} disabled={!variantId || segments.length === 0}>
                <Save size={12} /> 保存方案
              </button>
            </div>
          </div>

          {segments.length === 0 ? (
            <div className="text-center py-12 text-sm" style={{ color: "var(--color-text-muted)" }}>
              从左侧片段池加入片段，或选择一个已有方案。
            </div>
          ) : (
            <div className="space-y-2">
              {segments.map((segment, index) => {
                const candidate = poolMap.get(segment.candidateId);
                return (
                  <div key={`${segment.candidateId}-${index}`} draggable
                    onDragStart={() => setDragIndex(index)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => { if (dragIndex !== null && dragIndex !== index) moveSegment(dragIndex, index); setDragIndex(null); }}
                    className="p-2 rounded"
                    style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", opacity: dragIndex === index ? 0.5 : 1 }}>
                    <div className="flex items-center gap-2">
                      <GripVertical size={14} style={{ color: "var(--color-text-muted)", cursor: "grab" }} />
                      <span className="text-xs font-medium">#{index + 1} · {segment.role}</span>
                      <span className="text-xs flex-1" style={{ color: "var(--color-text-muted)" }}>
                        {timecode(segment.startMs)} → {timecode(segment.endMs)} · {((segment.endMs - segment.startMs) / 1000).toFixed(1)}s
                        {candidate ? ` · ${evidenceLabel[candidate.evidence_status] || candidate.evidence_status}` : ""}
                      </span>
                      <button className="text-xs" style={{ color: "var(--color-error)" }} onClick={() => removeSegment(index)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <div className="flex gap-2 mt-1 ml-6">
                      <label className="text-xs" style={{ color: "var(--color-text-muted)" }}>入点
                        <input type="number" step="0.1" className="ml-1 w-20 px-1 py-0.5 rounded text-xs"
                          style={{ background: "var(--color-bg)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                          value={(segment.startMs / 1000).toFixed(1)}
                          onChange={(event) => updateSegmentRange(index, "startMs", Number(event.target.value))} />
                      </label>
                      <label className="text-xs" style={{ color: "var(--color-text-muted)" }}>出点
                        <input type="number" step="0.1" className="ml-1 w-20 px-1 py-0.5 rounded text-xs"
                          style={{ background: "var(--color-bg)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                          value={(segment.endMs / 1000).toFixed(1)}
                          onChange={(event) => updateSegmentRange(index, "endMs", Number(event.target.value))} />
                      </label>
                      <select className="text-xs px-1 py-0.5 rounded" value={segment.role}
                        onChange={(event) => setSegments((prev) => prev.map((item, i) => i === index ? { ...item, role: event.target.value } : item))}
                        style={{ background: "var(--color-bg)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
                        <option value="hook">hook</option>
                        <option value="body">body</option>
                        <option value="payoff">payoff</option>
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {validation && (
            <div className="mt-3 p-3 rounded" style={{
              background: "var(--color-surface-raised)",
              border: `1px solid ${validation.ok ? "var(--color-mint)" : "var(--color-error)"}`,
            }}>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="flex items-center gap-1 font-medium" style={{ color: validation.ok ? "var(--color-mint)" : "var(--color-error)" }}>
                  {validation.ok ? <Check size={12} /> : <AlertTriangle size={12} />}
                  {validation.ok ? "validator 通过" : "validator 未通过"}
                </span>
                <span style={{ color: "var(--color-text-muted)" }}>
                  {validation.segmentCount} 段 · {(validation.totalDurationMs / 1000).toFixed(1)}s
                </span>
              </div>
              {validation.errors.map((item) => <div key={item} className="text-xs" style={{ color: "var(--color-error)" }}>· {item}</div>)}
              {validation.warnings.map((item) => <div key={item} className="text-xs" style={{ color: "var(--color-warning)" }}>· {item}</div>)}
              <div className="mt-2">
                <button className="flex items-center gap-1 text-xs px-3 py-1.5 rounded text-white disabled:opacity-40"
                  style={{ background: "var(--color-primary-strong)" }}
                  onClick={handleRender} disabled={!validation.ok || !variantId}>
                  <Play size={12} /> 渲染该方案
                </button>
              </div>
            </div>
          )}

          {versions.length > 0 && (
            <div className="mt-3">
              <div className="flex items-center gap-1 text-xs mb-1" style={{ color: "var(--color-text-muted)" }}><History size={12} /> 方案版本</div>
              <div className="space-y-1 max-h-32 overflow-auto">
                {versions.map((version) => (
                  <div key={version.id} className="flex items-center justify-between text-xs px-2 py-1 rounded" style={{ background: "var(--color-surface-raised)" }}>
                    <span>v{version.version} · {version.label} · {version.created_at.slice(5, 16)}</span>
                    <button className="px-1.5 py-0.5 rounded" style={{ color: "var(--color-primary)", border: "1px solid var(--color-primary)" }}
                      onClick={() => handleRestore(version.id)}>恢复</button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-8">
        <h2 className="text-base font-bold mb-2">交付审核</h2>
        <p className="text-xs mb-3" style={{ color: "var(--color-text-muted)" }}>QA 通过且人工批准的成片才能导出交付。</p>
        {jobs.length === 0 ? (
          <div className="text-sm py-6" style={{ color: "var(--color-text-muted)" }}>暂无批量渲染任务。</div>
        ) : (
          <div className="space-y-2">
            {jobs.map((job) => {
              const approval = approvalMap.get(job.id);
              const canApprove = job.status === "completed" && !approval;
              return (
                <div key={job.id} className="px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                  <div className="flex items-center justify-between mb-1">
                    <div className="text-sm font-medium">{job.output_path.split(/[\\/]/).pop()}</div>
                    <div className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                      {job.status} · {job.progress_percent.toFixed(0)}%{approval ? ` · ${approval.decision === "approved" ? "已批准" : "已驳回"}` : ""}
                    </div>
                  </div>
                  {job.error_message && <div className="text-xs mb-1" style={{ color: "var(--color-error)" }}>{job.error_message}</div>}
                  <div className="flex gap-2">
                    {canApprove && (
                      <>
                        <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                          onClick={() => handleApprove(job.id, "approved")}><Check size={12} /> 批准交付</button>
                        <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-error)", border: "1px solid var(--color-error)" }}
                          onClick={() => handleApprove(job.id, "rejected")}><X size={12} /> 驳回</button>
                      </>
                    )}
                    {job.status === "completed" && (
                      <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }}
                        onClick={() => window.muxi.shell.showItemInFolder(job.output_path)}>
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
    </div>
  );
}
