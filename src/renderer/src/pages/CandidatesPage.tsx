import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle, Check, ChevronLeft, ChevronRight, Clock, Film, Loader2, Pencil, Play,
  RefreshCw, ShieldCheck, Star, ThumbsDown, ThumbsUp, Trash2, X,
} from "lucide-react";
import {
  Chip, ConfirmDialog, EmptyState, ErrorBanner, InlineNote, NoticeBanner, PageHeader, Panel, PanelHead,
  ProgressBar, StatCard, timecode, fileNameOf, cx,
} from "../components/ui";
import { resolveCandidateShortcut } from "../lib/candidate-shortcuts";

import { WorkflowStageFrame } from "../components/WorkflowStageFrame";
import { WorkflowModeDetail } from "../components/WorkflowModeDetail";
interface EvidenceItem {
  id: string;
  kind: string;
  start_ms: number;
  end_ms: number;
  text: string;
  frame_path: string | null;
}

interface Candidate {
  id: string;
  asset_id: string;
  start_ms: number;
  end_ms: number;
  reason: string;
  confidence: string;
  source: string;
  review_status: string;
  risk_flags: string;
  evidence_status: string;
  evidence: EvidenceItem[];
}

interface AssetRow {
  id: string;
  source_path: string;
  duration_ms: number | null;
  thumbnail_path: string | null;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

const reviewConfig: Record<string, { label: string; tone: "mint" | "danger" | "warning" }> = {
  pending: { label: "待审核", tone: "warning" },
  approved: { label: "已保留", tone: "mint" },
  rejected: { label: "已驳回", tone: "danger" },
};

const evidenceConfig: Record<string, { label: string; tone: "mint" | "warning" | "primary" }> = {
  verified: { label: "场景证据", tone: "mint" },
  scene_supported: { label: "场景证据", tone: "mint" },
  transcript_supported: { label: "对白证据", tone: "mint" },
  visual_supported: { label: "视觉证据", tone: "mint" },
  inferred: { label: "模型推断 · 待核实", tone: "warning" },
  manual: { label: "手工创建 · 无自动证据", tone: "primary" },
  human_verified: { label: "人工已核实", tone: "mint" },
};

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

function confidenceLabel(value: string): string {
  if (value === "high") return "高";
  if (value === "low") return "低";
  return "中";
}

function ClipPlayer({
  assetId,
  startMs,
  endMs,
  poster,
  onTime,
  externalVideoRef,
}: {
  assetId: string;
  startMs: number;
  endMs: number;
  poster?: string;
  onTime: (ms: number) => void;
  externalVideoRef?: React.MutableRefObject<HTMLVideoElement | null>;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const attachVideo = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    if (externalVideoRef) externalVideoRef.current = node;
  }, [externalVideoRef]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const seek = () => {
      const next = Math.max(0, startMs / 1000);
      if (Math.abs(video.currentTime - next) > 0.2) video.currentTime = next;
      onTime(startMs);
    };
    if (video.readyState >= 1) seek();
    else video.addEventListener("loadedmetadata", seek, { once: true });
    video.pause();
    return () => video.removeEventListener("loadedmetadata", seek);
  }, [assetId, startMs, endMs]);

  return (
    <div className="mui-player" style={{ aspectRatio: "16 / 9", maxHeight: 430 }}>
      <video
        key={assetId}
        ref={attachVideo}
        src={`muxi-media://${assetId}`}
        poster={poster}
        controls
        preload="metadata"
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          if (video.currentTime * 1000 > endMs) video.currentTime = startMs / 1000;
          onTime(Math.round(video.currentTime * 1000));
        }}
      />
      <div className="mui-player-shade" />
      <div className="absolute left-3 top-3 rounded-lg px-2.5 py-1 text-[10px]"
        style={{ background: "rgba(16,14,10,0.66)", border: "1px solid rgba(169,182,196,0.3)", color: "#B4C0CC" }}>
        {timecode(startMs)} → {timecode(endMs)} · {((endMs - startMs) / 1000).toFixed(1)}s
      </div>
    </div>
  );
}

export function CandidatesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [assets, setAssets] = useState<Record<string, AssetRow>>({});
  const [filter, setFilter] = useState("all");
  const [selectedId, setSelectedId] = useState("");
  const [bulkIds, setBulkIds] = useState<Set<string>>(new Set());
  const [currentMs, setCurrentMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [startSec, setStartSec] = useState("");
  const [endSec, setEndSec] = useState("");

  const loadRequestRef = useRef(0);

  const load = useCallback(async () => {
    if (!projectId) return;
    const requestId = ++loadRequestRef.current;
    const [candidatesResult, assetsResult] = await Promise.all([
      window.muxi.candidates.list({ projectId }) as Promise<IpcResult>,
      window.muxi.assets.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (requestId !== loadRequestRef.current) return;
    if (candidatesResult.ok) {
      const rows = (candidatesResult.data as Candidate[]) || [];
      setCandidates(rows);
      setSelectedId((current) => rows.some((row) => row.id === current) ? current : (rows[0]?.id || ""));
    } else {
      setError(candidatesResult.error || "加载候选失败");
    }
    if (assetsResult.ok) {
      const map = Object.fromEntries(((assetsResult.data as AssetRow[]) || []).map((asset) => [asset.id, asset]));
      setAssets(map);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => { loadRequestRef.current += 1; };
  }, [load]);

  const selected = candidates.find((candidate) => candidate.id === selectedId) || null;
  const selectedAsset = selected ? assets[selected.asset_id] : null;
  const filtered = filter === "all" ? candidates : candidates.filter((candidate) => candidate.review_status === filter);
  // 上一条/下一条按当前筛选列表导航；切换只改选中项，不触发审核提交。
  const filteredIndex = filtered.findIndex((candidate) => candidate.id === selectedId);
  const prevCandidate = filteredIndex > 0 ? filtered[filteredIndex - 1] : null;
  const nextCandidate = filteredIndex >= 0 && filteredIndex < filtered.length - 1 ? filtered[filteredIndex + 1] : null;
  const activeAssetCandidates = selected
    ? candidates.filter((candidate) => candidate.asset_id === selected.asset_id)
    : [];
  const activeDuration = selectedAsset?.duration_ms || Math.max(...activeAssetCandidates.map((candidate) => candidate.end_ms), 1);

  const stats = useMemo(() => ({
    total: candidates.length,
    pending: candidates.filter((candidate) => candidate.review_status === "pending").length,
    approved: candidates.filter((candidate) => candidate.review_status === "approved").length,
    rejected: candidates.filter((candidate) => candidate.review_status === "rejected").length,
    evidenced: candidates.filter((candidate) => candidate.evidence.length > 0).length,
  }), [candidates]);

  useEffect(() => {
    if (selected) {
      setCurrentMs(selected.start_ms);
      setEditing(false);
    }
  }, [selectedId]);

  // 高光审核页快捷键：← / → 切换上一条/下一条候选，Space 播放/暂停。
  // 拦截策略见 lib/candidate-shortcuts.ts：输入控件、原生播放器、按钮激活与弹层场景不拦截。
  const pageVideoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const action = resolveCandidateShortcut(event.key, document.activeElement, {
        dialogOpen: !!document.querySelector('[role="dialog"]'),
      });
      if (!action) return;
      if (action === "toggle-play") {
        const video = pageVideoRef.current;
        if (!video || event.repeat) return;
        event.preventDefault();
        if (video.paused) void video.play().catch(() => undefined);
        else video.pause();
        return;
      }
      const target = action === "prev" ? prevCandidate : nextCandidate;
      if (!target) return;
      event.preventDefault();
      setSelectedId(target.id);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [prevCandidate, nextCandidate]);

  const handleReview = async (candidateId: string, decision: string, silent = false) => {
    if (!silent) setError(null);
    const result = (await window.muxi.candidates.review({ candidateId, decision })) as IpcResult;
    if (!result.ok) {
      setError(result.error || "操作失败");
      return false;
    }
    return true;
  };

  const reviewOne = async (candidateId: string, decision: string) => {
    const ok = await handleReview(candidateId, decision);
    if (ok) {
      setNotice(
        decision === "approved" ? "候选已保留，可进入组合编排。"
          : decision === "rejected" ? "候选已驳回。"
          : "候选已标记为稍后处理。"
      );
      await load();
    }
  };

  const reviewBulk = async (decision: "approved" | "rejected" | "pending") => {
    if (bulkIds.size === 0) return;
    setBusy(true);
    let failed = 0;
    for (const id of bulkIds) {
      const ok = await handleReview(id, decision, true);
      if (!ok) failed += 1;
    }
    setBusy(false);
    setNotice(failed > 0 ? `批量操作完成，${failed} 条失败。` : `已批量处理 ${bulkIds.size} 条候选。`);
    setBulkIds(new Set());
    await load();
  };

  // C-01：删除候选改用共享 ConfirmDialog（原 window.confirm）。取消无副作用。
  const [confirm, setConfirm] = useState<
    { kind: "delete-candidate"; candidateId: string }
    | { kind: "verify-candidate"; candidateId: string }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const closeConfirm = () => {
    if (confirmBusy) return;
    setConfirm(null);
  };

  const requestDeleteCandidate = (candidateId: string) => {
    setError(null);
    setConfirm({ kind: "delete-candidate", candidateId });
    setConfirmBusy(false);
  };

  const confirmDeleteCandidate = async (candidateId: string) => {
    if (confirmBusy) return;
    setConfirmBusy(true);
    const result = (await window.muxi.candidates.delete({ clipId: candidateId })) as IpcResult;
    setConfirmBusy(false);
    setConfirm(null);
    if (!result.ok) setError(result.error || "删除失败");
    await load();
  };

  const requestConfirmEvidence = (candidateId: string) => {
    setError(null);
    setConfirm({ kind: "verify-candidate", candidateId });
    setConfirmBusy(false);
  };

  const confirmEvidenceAction = async (candidateId: string) => {
    if (confirmBusy) return;
    setConfirmBusy(true);
    const result = (await window.muxi.candidates.confirmEvidence({
      candidateId,
      note: "人工核实：已确认时间码与内容",
    })) as IpcResult;
    setConfirmBusy(false);
    setConfirm(null);
    if (!result.ok) setError(result.error || "操作失败");
    else setNotice("已记录人工核实。底层证据仍保持原样。");
    await load();
  };

  const handleSaveRange = async () => {
    if (!selected) return;
    const startMs = Math.round(Number(startSec) * 1000);
    const endMs = Math.round(Number(endSec) * 1000);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      setError("出点必须大于入点");
      return;
    }
    const result = (await window.muxi.candidates.updateRange({ clipId: selected.id, startMs, endMs })) as IpcResult;
    if (result.ok) {
      setEditing(false);
      setNotice("候选时间范围已更新。");
      await load();
    } else {
      setError(result.error || "更新失败");
    }
  };



  const toggleBulk = (id: string) => {
    setBulkIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllFiltered = () => {
    if (filtered.every((candidate) => bulkIds.has(candidate.id))) {
      setBulkIds(new Set());
    } else {
      setBulkIds(new Set(filtered.map((candidate) => candidate.id)));
    }
  };

  return (
    <WorkflowStageFrame stageKey="review">
    <div className="mui-page mui-page-tight">
      <PageHeader
        helpArticleId="review-evidence-detail"
        eyebrow="人工审核"
        icon={Star}
        title="高光审核"
        subtitle="逐条确认 AI 识别出的高光片段。模型推断必须与真实场景/对白证据分开看待。"
        actions={(
          <>
            <button className="mui-btn" onClick={() => void load()}>
              <RefreshCw size={13} /> 刷新结果
            </button>
            <button
              className="mui-btn mui-btn-primary"
              disabled={stats.approved === 0}
              onClick={() => {
                const handoffCandidate = selected?.review_status === "approved"
                  ? selected
                  : candidates.find((candidate) => candidate.review_status === "approved");
                const handoff = handoffCandidate ? `?candidateId=${encodeURIComponent(handoffCandidate.id)}` : "";
                navigate(`/project/${projectId}/composition${handoff}`);
              }}
            >
              确认审核并进入组合编排 <ChevronRight size={13} />
            </button>
          </>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="review-evidence-detail">{error}</ErrorBanner>}
      {notice && <NoticeBanner>{notice}</NoticeBanner>}

      <div className="grid grid-cols-2 xl:grid-cols-5 gap-2.5 mb-3">
        <StatCard label="全部候选" value={stats.total} icon={Star} tone="neutral" />
        <StatCard label="待审核" value={stats.pending} icon={Clock} tone="warning" />
        <StatCard label="已保留" value={stats.approved} icon={ThumbsUp} tone="mint" />
        <StatCard label="已驳回" value={stats.rejected} icon={ThumbsDown} tone="danger" />
        <StatCard label="有自动证据" value={stats.evidenced} icon={ShieldCheck} tone="primary" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_332px] gap-3 items-start">
        <div className="space-y-3 min-w-0">
          <Panel>
            <PanelHead
              title={selected ? `当前片段 · ${fileNameOf(selectedAsset?.source_path)}` : "当前片段"}
              icon={Play}
              meta={selected ? `${confidenceLabel(selected.confidence)}置信度` : undefined}
              actions={selected && (
                <div className="flex items-center gap-1">
                  <button className="mui-icon-btn !w-6 !h-6" title="上一条候选" aria-label="上一条候选"
                    disabled={!prevCandidate}
                    style={{ color: prevCandidate ? "var(--color-text)" : "var(--color-text-dim)", opacity: prevCandidate ? 1 : 0.4 }}
                    onClick={() => prevCandidate && setSelectedId(prevCandidate.id)}>
                    <ChevronLeft size={13} />
                  </button>
                  <span className="text-[9.5px] tabular-nums" style={{ color: "var(--color-text-dim)" }}>
                    {filtered.length > 0 ? filteredIndex + 1 : 0}/{filtered.length}
                  </span>
                  <button className="mui-icon-btn !w-6 !h-6" title="下一条候选" aria-label="下一条候选"
                    disabled={!nextCandidate}
                    style={{ color: nextCandidate ? "var(--color-text)" : "var(--color-text-dim)", opacity: nextCandidate ? 1 : 0.4 }}
                    onClick={() => nextCandidate && setSelectedId(nextCandidate.id)}>
                    <ChevronRight size={13} />
                  </button>
                  <Chip tone={reviewConfig[selected.review_status]?.tone || "warning"}>
                    {reviewConfig[selected.review_status]?.label || selected.review_status}
                  </Chip>
                  <Chip tone={evidenceConfig[selected.evidence_status]?.tone || "warning"}>
                    {evidenceConfig[selected.evidence_status]?.label || selected.evidence_status}
                  </Chip>
                </div>
              )}
            />
            <div className="p-2.5">
              {selected && selectedAsset ? (
                <ClipPlayer
                  assetId={selected.asset_id}
                  startMs={selected.start_ms}
                  endMs={selected.end_ms}
                  poster={selectedAsset.thumbnail_path ? `muxi-media://thumbnail/${selected.asset_id}` : undefined}
                  onTime={setCurrentMs}
                  externalVideoRef={pageVideoRef}
                />
              ) : (
                <EmptyState icon={Play} title="选择一个候选片段" hint="点击下方候选列表，预览会定位到真实起止时间。" />
              )}

              {selected && selectedAsset && (
                <div className="mt-1.5 text-[9.5px] flex items-center gap-2 flex-wrap" data-testid="candidate-shortcut-hint"
                  style={{ color: "var(--color-text-dim)" }}>
                  <span style={{ color: "var(--color-text-muted)" }}>快捷键</span>
                  <span>← / → 上一条 / 下一条</span>
                  <span>·</span>
                  <span>Space 播放 / 暂停</span>
                  <span>·</span>
                  <span>输入框与播放器内不生效</span>
                </div>
              )}

              {selected && selectedAsset && (
                <div className="mt-2">
                  <div className="flex items-center justify-between text-[9.5px] mb-1" style={{ color: "var(--color-text-dim)" }}>
                    <span>{timecode(currentMs)}</span>
                    <span>{fileNameOf(selectedAsset.source_path)} · {timecode(selectedAsset.duration_ms)}</span>
                  </div>
                  <div className="relative h-[44px] rounded-lg overflow-hidden"
                    style={{ background: "rgba(20,17,12,0.72)", border: "1px solid rgba(72,78,92,0.65)" }}>
                    {activeAssetCandidates.map((candidate) => {
                      const left = (candidate.start_ms / activeDuration) * 100;
                      const width = Math.max(2.2, ((candidate.end_ms - candidate.start_ms) / activeDuration) * 100);
                      const active = candidate.id === selectedId;
                      return (
                        <button
                          key={candidate.id}
                          className="absolute top-1.5 bottom-1.5 rounded-md overflow-hidden text-left"
                          style={{
                            left: `${left}%`,
                            width: `${Math.min(100 - left, width)}%`,
                            border: `1px solid ${active ? "var(--color-primary)" : "rgba(142,152,168,0.45)"}`,
                            background: active ? "rgba(169,182,196,0.35)" : "rgba(142,152,168,0.18)",
                            boxShadow: active ? "0 0 14px rgba(169,182,196,0.25)" : undefined,
                          }}
                          title={`${timecode(candidate.start_ms)} → ${timecode(candidate.end_ms)}`}
                          onClick={() => setSelectedId(candidate.id)}
                        >
                          <span className="absolute inset-0 flex items-center px-1 text-[8.5px] truncate" style={{ color: "#E2E6EA" }}>
                            {timecode(candidate.start_ms)}
                          </span>
                        </button>
                      );
                    })}
                    <span
                      className="mui-playhead"
                      style={{ left: `${Math.min(99.5, Math.max(0, (currentMs / activeDuration) * 100))}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          </Panel>

          <Panel>
            <PanelHead
              title="候选片段列表"
              icon={Star}
              meta={`共 ${filtered.length} 个`}
              actions={(
                <div className="flex items-center gap-1">
                  {[
                    ["all", "全部"],
                    ["pending", "待审"],
                    ["approved", "已保留"],
                    ["rejected", "已驳回"],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      className={cx("mui-tab", filter === value && "is-active")}
                      onClick={() => setFilter(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            />
            {filtered.length === 0 ? (
              <div className="p-3">
                <EmptyState
                  icon={Star}
                  title={candidates.length === 0 ? "暂无候选" : "该状态下没有候选"}
                  hint={candidates.length === 0 ? "先在 AI 识别生成候选，或在剪辑片段手工创建。" : "切换筛选条件查看其他候选。"}
                />
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 px-3 py-2 border-b text-[10px]"
                  style={{ borderColor: "var(--color-border)", color: "var(--color-text-muted)" }}>
                  <input
                    type="checkbox"
                    checked={filtered.every((candidate) => bulkIds.has(candidate.id))}
                    onChange={toggleAllFiltered}
                  />
                  <span>全选（{bulkIds.size}/{filtered.length}）</span>
                  <div className="ml-auto flex items-center gap-1.5">
                    <button className="mui-btn !px-2 !py-1 !text-[10px]" onClick={() => reviewBulk("approved")} disabled={bulkIds.size === 0 || busy}>
                      <Check size={11} /> 批量保留
                    </button>
                    <button className="mui-btn mui-btn-danger !px-2 !py-1 !text-[10px]" onClick={() => reviewBulk("rejected")} disabled={bulkIds.size === 0 || busy}>
                      <X size={11} /> 批量驳回
                    </button>
                  </div>
                </div>
                <div className="max-h-[320px] overflow-auto mui-scroll">
                  {filtered.map((candidate) => {
                    const asset = assets[candidate.asset_id];
                    const review = reviewConfig[candidate.review_status] || reviewConfig.pending;
                    const evidence = evidenceConfig[candidate.evidence_status] || evidenceConfig.inferred;
                    const risks = safeJson<string[]>(candidate.risk_flags, []);
                    const active = candidate.id === selectedId;
                    return (
                      <div
                        key={candidate.id}
                        className="flex items-center gap-2.5 px-3 py-2 border-b cursor-pointer"
                        style={{
                          borderColor: "var(--color-border)",
                          background: active ? "rgba(169,182,196,0.1)" : "transparent",
                        }}
                        onClick={() => setSelectedId(candidate.id)}
                      >
                        <input
                          type="checkbox"
                          checked={bulkIds.has(candidate.id)}
                          onChange={() => toggleBulk(candidate.id)}
                          onClick={(event) => event.stopPropagation()}
                          aria-label={`选择候选 ${timecode(candidate.start_ms)}`}
                        />
                        <span className="w-[72px] h-[40px] rounded-md overflow-hidden flex-shrink-0" style={{ background: "var(--color-surface-raised)" }}>
                          {asset?.thumbnail_path
                            ? <img src={`muxi-media://thumbnail/${asset.id}`} alt="" className="w-full h-full object-cover" />
                            : <Film size={14} className="m-auto" style={{ color: "var(--color-text-dim)" }} />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-[10.5px] font-semibold">{timecode(candidate.start_ms)} → {timecode(candidate.end_ms)}</span>
                            <span className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>
                              {((candidate.end_ms - candidate.start_ms) / 1000).toFixed(1)}s · {confidenceLabel(candidate.confidence)}
                            </span>
                            <Chip tone={evidence.tone}>{evidence.label}</Chip>
                            {risks.length > 0 && <Chip tone="warning">{risks.length} 风险</Chip>}
                          </div>
                          <div className="text-[10px] truncate mt-0.5" style={{ color: "var(--color-text-muted)" }} title={candidate.reason}>
                            {candidate.reason || "无推荐说明"}
                          </div>
                        </div>
                        <Chip tone={review.tone}>{review.label}</Chip>
                        <button
                          className="mui-icon-btn !w-7 !h-7"
                          title="保留片段"
                          aria-label="保留片段"
                          style={{ color: "var(--color-mint)" }}
                          onClick={(event) => { event.stopPropagation(); void reviewOne(candidate.id, "approved"); }}
                        >
                          <Check size={13} />
                        </button>
                        <button
                          className="mui-icon-btn !w-7 !h-7"
                          title="驳回片段"
                          aria-label="驳回片段"
                          style={{ color: "var(--color-error)" }}
                          onClick={(event) => { event.stopPropagation(); void reviewOne(candidate.id, "rejected"); }}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Panel>
        </div>

        <Panel className="xl:sticky xl:top-3">
          <PanelHead
            title="片段详情"
            icon={Star}
            meta={selected ? `候选 ${selected.id.slice(0, 6)}` : undefined}
          />
          {!selected ? (
            <div className="p-3">
              <EmptyState icon={Star} title="选择一个候选" hint="右侧会显示时间范围、证据、推荐理由与风险。" />
            </div>
          ) : (
            <div className="p-3 space-y-3">
              <div className="relative aspect-video rounded-lg overflow-hidden"
                style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
                {selectedAsset?.thumbnail_path
                  ? <img src={`muxi-media://thumbnail/${selected.asset_id}`} alt="" className="w-full h-full object-cover" />
                  : <Film size={22} className="absolute inset-0 m-auto" style={{ color: "var(--color-text-dim)" }} />}
                <div className="absolute inset-x-0 bottom-0 p-2 flex items-end justify-between"
                  style={{ background: "linear-gradient(0deg,rgba(14,12,9,0.9),transparent)" }}>
                  <span className="text-[10px] font-semibold">{fileNameOf(selectedAsset?.source_path)}</span>
                  <Chip tone={reviewConfig[selected.review_status]?.tone || "warning"}>
                    {reviewConfig[selected.review_status]?.label}
                  </Chip>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-[10.5px]">
                {[
                  ["时间范围", `${timecode(selected.start_ms)} – ${timecode(selected.end_ms)}`],
                  ["时长", `${((selected.end_ms - selected.start_ms) / 1000).toFixed(1)}s`],
                  ["来源", selected.source === "ai" ? "AI 识别" : "手工创建"],
                  ["置信度", confidenceLabel(selected.confidence)],
                  ["证据状态", evidenceConfig[selected.evidence_status]?.label || selected.evidence_status],
                  ["证据条数", String(selected.evidence?.length || 0)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div style={{ color: "var(--color-text-dim)" }}>{label}</div>
                    <div className="mt-0.5" style={{ color: "var(--color-text)" }}>{value}</div>
                  </div>
                ))}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <div className="mui-eyebrow">证据</div>
                  {selected.evidence_status === "inferred" && (
                    <button className="text-[9.5px]" style={{ color: "var(--color-mint)" }}
                      onClick={() => requestConfirmEvidence(selected.id)}>
                      <ShieldCheck size={10} className="inline mr-0.5" /> 人工核实
                    </button>
                  )}
                </div>
                {selected.evidence?.length ? (
                  <WorkflowModeDetail testId="candidate-evidence-detail">
                  <div className="space-y-1.5 max-h-[190px] overflow-auto mui-scroll">
                    {selected.evidence.map((item) => (
                      <div key={item.id} className="flex gap-2 p-1.5 rounded-lg"
                        style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                        <img
                          src={`muxi-media://evidence/${item.id}`}
                          alt=""
                          className="w-[64px] h-[36px] rounded-md object-cover flex-shrink-0"
                          style={{ background: "var(--color-surface-raised)" }}
                          onError={(event) => { (event.currentTarget as HTMLImageElement).style.visibility = "hidden"; }}
                        />
                        <div className="min-w-0">
                          <div className="text-[9.5px] leading-relaxed line-clamp-2">{item.text || item.kind}</div>
                          <div className="text-[8.5px] mt-0.5" style={{ color: "var(--color-text-dim)" }}>
                            {item.kind} · {timecode(item.start_ms)} → {timecode(item.end_ms)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  </WorkflowModeDetail>
                ) : (
                  <div className="text-[10px] rounded-lg px-2.5 py-2"
                    style={{ background: "rgba(217,178,94,0.07)", border: "1px solid rgba(217,178,94,0.24)", color: "#E8C97A" }}>
                    {selected.evidence_status === "human_verified"
                      ? "没有自动证据；已记录人工核实，可进入组合，但不会被显示为场景证据。"
                      : selected.evidence_status === "manual"
                        ? "手工创建，没有自动场景证据；仍需人工保留审核后才能进入组合。"
                        : "没有自动证据。未核实前不会进入组合或自动渲染；可人工核实或重新分析。"}
                  </div>
                )}
              </div>

              <div>
                <div className="mui-eyebrow mb-1">推荐理由（模型生成，非客观证据）</div>
                <div className="text-[10.5px] leading-relaxed rounded-lg px-2.5 py-2"
                  style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
                  {selected.reason || "没有记录推荐理由。"}
                </div>
              </div>

              {safeJson<string[]>(selected.risk_flags, []).length > 0 && (
                <div className="rounded-lg px-2.5 py-2 text-[10px]"
                  style={{ background: "var(--notice-bg-warning)", border: "1px solid var(--notice-border-warning)", color: "#E8C97A" }}>
                  <div className="flex items-center gap-1 font-medium mb-1"><AlertTriangle size={11} /> 风险提示</div>
                  {safeJson<string[]>(selected.risk_flags, []).map((risk) => <div key={risk}>· {risk}</div>)}
                </div>
              )}

              {!editing ? (
                <button className="mui-btn w-full !py-1.5 !text-[10.5px]" onClick={() => {
                  setEditing(true);
                  setStartSec((selected.start_ms / 1000).toString());
                  setEndSec((selected.end_ms / 1000).toString());
                }}>
                  <Pencil size={12} /> 修改入点 / 出点
                </button>
              ) : (
                <div className="rounded-lg p-2.5 space-y-2"
                  style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mui-label">入点（秒）</label>
                      <input className="mui-input !py-1 !text-[11px]" type="number" step="0.1" value={startSec} onChange={(event) => setStartSec(event.target.value)} />
                    </div>
                    <div>
                      <label className="mui-label">出点（秒）</label>
                      <input className="mui-input !py-1 !text-[11px]" type="number" step="0.1" value={endSec} onChange={(event) => setEndSec(event.target.value)} />
                    </div>
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <button className="mui-btn !px-2 !py-1 !text-[10px]" onClick={() => setEditing(false)}>取消</button>
                    <button className="mui-btn mui-btn-primary !px-2.5 !py-1 !text-[10px]" onClick={handleSaveRange}>保存区间</button>
                  </div>
                </div>
              )}

              {selected.evidence_status === "inferred" && (
                <InlineNote tone="warning" icon={AlertTriangle}>
                  该候选缺少自动证据（模型推断）。组合编排只接受有证据或人工已核实的候选——请先人工核实，或重新分析生成证据。
                </InlineNote>
              )}

              <div className="grid grid-cols-3 gap-1.5">
                <button className="mui-btn !px-2 !py-1.5 !text-[10.5px]" style={{ color: "var(--color-mint)" }}
                  onClick={() => reviewOne(selected.id, "approved")} disabled={selected.review_status === "approved"}>
                  <Check size={12} /> 保留
                </button>
                <button className="mui-btn !px-2 !py-1.5 !text-[10.5px]" style={{ color: "var(--color-error)" }}
                  onClick={() => reviewOne(selected.id, "rejected")} disabled={selected.review_status === "rejected"}>
                  <X size={12} /> 驳回
                </button>
                <button className="mui-btn !px-2 !py-1.5 !text-[10.5px]" style={{ color: "var(--color-warning)" }}
                  onClick={() => reviewOne(selected.id, "pending")} disabled={selected.review_status === "pending"}>
                  <Clock size={12} /> 稍后
                </button>
              </div>
              <button className="mui-btn mui-btn-danger w-full !py-1.5 !text-[10.5px]" onClick={() => requestDeleteCandidate(selected.id)}>
                <Trash2 size={12} /> 删除候选
              </button>
            </div>
          )}
        </Panel>
      </div>

      {busy && (
        // B-10：批量审核进行中的浮动提示固定在左下角，避免与小幕 FAB（右下角）重叠遮挡。
        <div className="fixed bottom-10 left-5 z-30 flex items-center gap-2 px-3 py-2 rounded-lg"
          style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
          <Loader2 size={13} className="animate-spin" style={{ color: "var(--color-primary)" }} />
          <span className="text-[10.5px]">正在处理批量审核…</span>
        </div>
      )}

      {confirm?.kind === "delete-candidate" && (
        <ConfirmDialog
          open
          onCancel={closeConfirm}
          onConfirm={() => void confirmDeleteCandidate(confirm.candidateId)}
          busy={confirmBusy}
          title="删除候选"
          confirmLabel="删除候选"
          busyLabel="删除中…"
          description="确定删除该候选吗？候选及其证据关联将被移除，原始素材不受影响。该操作无法撤销。"
        />
      )}

      {confirm?.kind === "verify-candidate" && (
        <ConfirmDialog
          open
          onCancel={closeConfirm}
          onConfirm={() => void confirmEvidenceAction(confirm.candidateId)}
          busy={confirmBusy}
          tone="primary"
          title="记录人工核实"
          confirmLabel="记录人工核实"
          busyLabel="记录中…"
          description="确认已人工核对该候选的时间码与内容？该操作仅记录核实状态，可重复执行；候选仍需在高光审核中保留，才能进入组合编排。"
        />
      )}
    </div>
    </WorkflowStageFrame>
  );
}
