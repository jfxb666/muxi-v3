import { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Check, X, Clock, Trash2, Pencil, Play, ShieldCheck } from "lucide-react";
import { VideoPreviewModal } from "../components/VideoPreviewModal";

interface EvidenceItem {
  id: string; kind: string; start_ms: number; end_ms: number; text: string; frame_path: string | null;
}

interface Candidate {
  id: string; asset_id: string; start_ms: number; end_ms: number; reason: string;
  confidence: string; source: string; review_status: string; risk_flags: string;
  evidence_status: string; evidence: EvidenceItem[];
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

function msToTimecode(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}

const reviewConfig: Record<string, { label: string; color: string }> = {
  pending: { label: "待审核", color: "var(--color-warning)" },
  approved: { label: "已通过", color: "var(--color-mint)" },
  rejected: { label: "已驳回", color: "var(--color-error)" },
};

const evidenceConfig: Record<string, { label: string; color: string }> = {
  verified: { label: "场景证据", color: "var(--color-mint)" },
  inferred: { label: "模型推断 · 待核实", color: "var(--color-warning)" },
  manual: { label: "手工创建", color: "var(--color-primary)" },
  human_verified: { label: "人工已核实", color: "var(--color-mint)" },
};

export function CandidatesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [filter, setFilter] = useState<string>("all");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Candidate | null>(null);
  const [startSec, setStartSec] = useState("");
  const [endSec, setEndSec] = useState("");
  const [previewCandidate, setPreviewCandidate] = useState<Candidate | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.candidates.list({ projectId })) as IpcResult;
    if (res.ok) setCandidates((res.data as Candidate[]) || []);
    else setError(res.error || "加载失败");
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const handleReview = async (candidateId: string, decision: string) => {
    setError(null);
    const res = (await window.muxi.candidates.review({ candidateId, decision })) as IpcResult;
    if (!res.ok) setError(res.error || "操作失败");
    load();
  };

  const handleDelete = async (candidateId: string) => {
    if (!window.confirm("确定删除该候选吗？")) return;
    const res = (await window.muxi.candidates.delete({ clipId: candidateId })) as IpcResult;
    if (!res.ok) setError(res.error || "删除失败");
    load();
  };

  const handleSaveRange = async () => {
    if (!editing) return;
    setError(null);
    const startMs = Math.round(Number(startSec) * 1000);
    const endMs = Math.round(Number(endSec) * 1000);
    const res = (await window.muxi.candidates.updateRange({ clipId: editing.id, startMs, endMs })) as IpcResult;
    if (res.ok) { setEditing(null); load(); } else setError(res.error || "更新失败");
  };

  const handleConfirmEvidence = async (candidateId: string) => {
    if (!window.confirm("确认已人工核对该候选的时间码与内容？确认后可进入自动批量生产。")) return;
    setError(null);
    const res = (await window.muxi.candidates.confirmEvidence({
      candidateId,
      note: "人工核实：已确认时间码与内容",
    })) as IpcResult;
    if (!res.ok) setError(res.error || "操作失败");
    load();
  };

  const filtered = filter === "all" ? candidates : candidates.filter((c) => c.review_status === filter);
  const approvedCount = candidates.filter((c) => c.review_status === "approved").length;

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-bold">高光审核</h1>
        <div className="flex gap-2 text-xs">
          {["all", "pending", "approved", "rejected"].map((f) => (
            <button key={f} className="px-3 py-1.5 rounded" onClick={() => setFilter(f)}
              style={{
                background: filter === f ? "var(--color-primary-strong)" : "var(--color-surface-raised)",
                color: filter === f ? "white" : "var(--color-text-muted)",
              }}>
              {f === "all" ? `全部 ${candidates.length}` : f === "pending" ? `待审 ${candidates.filter((c) => c.review_status === "pending").length}` : f === "approved" ? `通过 ${approvedCount}` : `驳回 ${candidates.filter((c) => c.review_status === "rejected").length}`}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>{error}</div>}

      {editing && (
        <div className="mb-6 p-4 rounded-lg space-y-3" style={{ background: "var(--color-surface-raised)" }}>
          <div className="text-sm font-medium">修改时间范围</div>
          <div className="flex gap-3">
            <div className="flex-1">
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>起始（秒）</label>
              <input type="number" min="0" step="0.1" className="w-full px-3 py-2 rounded text-sm"
                style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={startSec} onChange={(e) => setStartSec(e.target.value)} />
            </div>
            <div className="flex-1">
              <label className="block text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>结束（秒）</label>
              <input type="number" min="0" step="0.1" className="w-full px-3 py-2 rounded text-sm"
                style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                value={endSec} onChange={(e) => setEndSec(e.target.value)} />
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button className="px-4 py-2 rounded text-sm" style={{ color: "var(--color-text-muted)" }} onClick={() => setEditing(null)}>取消</button>
            <button className="px-4 py-2 rounded text-sm text-white" style={{ background: "var(--color-primary-strong)" }} onClick={handleSaveRange}>保存</button>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">{filter === "all" ? "暂无候选" : "该状态下没有候选"}</p>
          <p className="text-sm">先在「AI 识别」生成候选，或在「剪辑片段」手工创建。</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((c) => {
            const review = reviewConfig[c.review_status] || reviewConfig.pending;
            const evidenceState = evidenceConfig[c.evidence_status] || evidenceConfig.inferred;
            const risks = JSON.parse(c.risk_flags || "[]") as string[];
            const evidence = c.evidence || [];
            return (
              <div key={c.id} className="px-4 py-3 rounded-lg" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                <div className="flex items-start justify-between mb-2">
                  <div>
                    <span className="text-sm font-medium">{msToTimecode(c.start_ms)} → {msToTimecode(c.end_ms)}</span>
                    <span className="text-xs ml-2" style={{ color: "var(--color-text-muted)" }}>
                      {((c.end_ms - c.start_ms) / 1000).toFixed(1)}s · {c.source === "ai" ? "AI" : "手工"} · 置信度 {c.confidence}
                    </span>
                    <span className="text-xs ml-2 px-1.5 py-0.5 rounded" style={{ color: evidenceState.color, border: `1px solid ${evidenceState.color}` }}>
                      {evidenceState.label}{evidence.length > 0 ? ` · ${evidence.length}` : ""}
                    </span>
                  </div>
                  <span className="text-xs px-2 py-0.5 rounded" style={{ color: review.color, border: `1px solid ${review.color}` }}>{review.label}</span>
                </div>
                <div className="text-sm mb-2">{c.reason}</div>
                {risks.length > 0 && (
                  <div className="text-xs mb-2" style={{ color: "var(--color-warning)" }}>风险: {risks.join(", ")}</div>
                )}
                {evidence.length > 0 && (
                  <div className="mb-2">
                    <button className="text-xs px-2 py-1 rounded" style={{ color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }}
                      onClick={() => setExpandedId(expandedId === c.id ? null : c.id)}>
                      {expandedId === c.id ? "收起证据" : `查看证据 ${evidence.length} 条`}
                    </button>
                    {expandedId === c.id && (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {evidence.map((item) => (
                          <div key={item.id} className="flex gap-2 p-2 rounded" style={{ background: "var(--color-surface-raised)" }}>
                            <img
                              src={`muxi-media://evidence/${item.id}`}
                              alt={item.text}
                              className="rounded object-cover"
                              style={{ width: 96, height: 54, background: "var(--color-bg)" }}
                              onError={(event) => { (event.currentTarget as HTMLImageElement).style.display = "none"; }}
                            />
                            <div className="text-xs">
                              <div>{item.text}</div>
                              <div style={{ color: "var(--color-text-muted)" }}>{msToTimecode(item.start_ms)} → {msToTimecode(item.end_ms)}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {c.evidence_status === "inferred" && (
                  <div className="text-xs mb-2" style={{ color: "var(--color-warning)" }}>
                    无自动场景证据：该候选不会进入批量自动渲染，需人工核实或重新分析。
                  </div>
                )}
                <div className="flex gap-2">
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-primary)", border: "1px solid var(--color-primary)" }}
                    onClick={() => setPreviewCandidate(c)}>
                    <Play size={12} /> 预览
                  </button>
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                    onClick={() => handleReview(c.id, "approved")} disabled={c.review_status === "approved"}>
                    <Check size={12} /> 通过
                  </button>
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-error)", border: "1px solid var(--color-error)" }}
                    onClick={() => handleReview(c.id, "rejected")} disabled={c.review_status === "rejected"}>
                    <X size={12} /> 驳回
                  </button>
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-warning)", border: "1px solid var(--color-warning)" }}
                    onClick={() => handleReview(c.id, "pending")} disabled={c.review_status === "pending"}>
                    <Clock size={12} /> 稍后
                  </button>
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }}
                    onClick={() => { setEditing(c); setStartSec((c.start_ms / 1000).toString()); setEndSec((c.end_ms / 1000).toString()); }}>
                    <Pencil size={12} /> 修改时间
                  </button>
                  {c.evidence_status === "inferred" && (
                    <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                      onClick={() => handleConfirmEvidence(c.id)}>
                      <ShieldCheck size={12} /> 人工核实
                    </button>
                  )}
                  <button className="flex items-center gap-1 text-xs px-2 py-1 rounded" style={{ color: "var(--color-text-muted)", border: "1px solid var(--color-border)" }}
                    onClick={() => handleDelete(c.id)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {previewCandidate && (
        <VideoPreviewModal
          assetId={previewCandidate.asset_id}
          title={`候选片段 · ${previewCandidate.source === "ai" ? "AI" : "手工"} · 置信度 ${previewCandidate.confidence}`}
          startMs={previewCandidate.start_ms}
          endMs={previewCandidate.end_ms}
          onClose={() => setPreviewCandidate(null)}
        />
      )}
    </div>
  );
}
