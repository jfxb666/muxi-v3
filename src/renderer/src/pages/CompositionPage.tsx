import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle, ArrowDown, ArrowUp, Check, ChevronRight, Clock, Film,
  FolderOpen, GripVertical, History, Layers, Loader2, Play, Plus, RefreshCw,
  RotateCcw, Save, ShieldCheck, Sparkles, Trash2, X,
} from "lucide-react";
import {
  Chip, ConfirmDialog, EmptyState, ErrorBanner, Field, formatDateTime, NoticeBanner, PageHeader, Panel,
  PanelHead, ProgressBar, Segmented, StatCard, timecode, fileNameOf, cx,
} from "../components/ui";

import { WorkflowStageFrame } from "../components/WorkflowStageFrame";
interface Batch {
  id: string;
  name: string;
  target_count: number;
  status: string;
  duration_min_sec: number;
  duration_max_sec: number;
  dedupe_threshold: number;
}

interface Variant {
  id: string;
  strategy_type: string;
  title: string;
  hook: string;
  status: string;
  plan_status: string;
  segment_count: number;
  total_duration_ms: number;
}

interface EvidenceItem {
  id: string;
  text: string;
  start_ms: number;
  end_ms: number;
}

interface Candidate {
  id: string;
  asset_id: string;
  start_ms: number;
  end_ms: number;
  reason: string;
  review_status: string;
  evidence_status: string;
  confidence: string;
  evidence: EvidenceItem[];
}

interface SegmentRow {
  id: string;
  candidate_id: string;
  order_index: number;
  role: string;
  effective_start_ms: number;
  effective_end_ms: number;
  start_ms: number;
  end_ms: number;
  asset_id: string;
  reason: string;
  evidence_status: string;
}

interface EditableSegment {
  /** SPEC-09：中间整集段没有候选，只有素材 + 区间。 */
  candidateId: string;
  assetId: string;
  startMs: number;
  endMs: number;
  role: string;
}

interface Validation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  totalDurationMs: number;
  segmentCount: number;
}

interface VersionRow {
  id: string;
  version: number;
  label: string;
  created_at: string;
}

interface RenderJob {
  id: string;
  variant_id: string | null;
  output_path: string;
  status: string;
  error_message: string | null;
  progress_percent: number;
  created_at: string;
}

interface Approval {
  id: string;
  render_job_id: string;
  decision: string;
  reason: string | null;
  output_path: string;
}

interface AssetRow {
  id: string;
  source_path: string;
  duration_ms: number | null;
  thumbnail_path: string | null;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

const evidenceLabel: Record<string, string> = {
  verified: "场景证据",
  scene_supported: "场景证据",
  transcript_supported: "对白证据",
  visual_supported: "视觉证据",
  inferred: "模型推断",
  manual: "手工片段",
  human_verified: "人工已核实",
};

function SegPlayer({
  assetId,
  startMs,
  endMs,
  poster,
  onTime,
}: {
  assetId: string;
  startMs: number;
  endMs: number;
  poster?: string;
  onTime: (ms: number) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const seek = () => {
      if (Number.isFinite(startMs)) video.currentTime = startMs / 1000;
      onTime(startMs);
    };
    if (video.readyState >= 1) seek();
    else video.addEventListener("loadedmetadata", seek, { once: true });
    return () => video.removeEventListener("loadedmetadata", seek);
  }, [assetId, startMs, endMs]);
  return (
    <div className="mui-player" style={{ aspectRatio: "16 / 9", maxHeight: 248 }}>
      <video
        key={`${assetId}-${startMs}-${endMs}`}
        ref={ref}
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
    </div>
  );
}

export function CompositionPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const handoffCandidateId = searchParams.get("candidateId") || "";
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [variants, setVariants] = useState<Variant[]>([]);
  const [variantId, setVariantId] = useState("");
  const [pool, setPool] = useState<Candidate[]>([]);
  const [assets, setAssets] = useState<Record<string, AssetRow>>({});
  const [segments, setSegments] = useState<EditableSegment[]>([]);
  const [savedSegments, setSavedSegments] = useState<EditableSegment[]>([]);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [poolQuery, setPoolQuery] = useState("");
  const batchLoadRef = useRef(0);
  const poolLoadRef = useRef(0);
  const jobsLoadRef = useRef(0);
  const variantsLoadRef = useRef(0);
  const detailLoadRef = useRef(0);

  const currentBatch = batches.find((batch) => batch.id === batchId);
  const currentVariant = variants.find((variant) => variant.id === variantId);

  const loadBatches = useCallback(async () => {
    if (!projectId) return;
    const requestId = ++batchLoadRef.current;
    const result = (await window.muxi.batches.list({ projectId })) as IpcResult;
    if (requestId !== batchLoadRef.current) return;
    if (!result.ok) { setError(result.error || "加载批次失败"); return; }
    const list = (result.data as Batch[]) || [];
    setBatches(list);
    setBatchId((current) => list.some((batch) => batch.id === current) ? current : (list[0]?.id || ""));
  }, [projectId]);

  const loadPool = useCallback(async () => {
    if (!projectId) return;
    const requestId = ++poolLoadRef.current;
    const [candidateResult, assetResult] = await Promise.all([
      window.muxi.candidates.list({ projectId }) as Promise<IpcResult>,
      window.muxi.assets.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (requestId !== poolLoadRef.current) return;
    if (candidateResult.ok) {
      const list = ((candidateResult.data as Candidate[]) || []).filter(
        (candidate) => candidate.evidence_status !== "inferred" && candidate.review_status === "approved"
      );
      list.sort((left, right) => {
        if (left.review_status === "approved" && right.review_status !== "approved") return -1;
        if (right.review_status === "approved" && left.review_status !== "approved") return 1;
        return left.start_ms - right.start_ms;
      });
      setPool(list);
    } else {
      setError(candidateResult.error || "加载候选失败");
    }
    if (assetResult.ok) {
      setAssets(Object.fromEntries(((assetResult.data as AssetRow[]) || []).map((asset) => [asset.id, asset])));
    }
  }, [projectId]);

  const loadJobs = useCallback(async () => {
    if (!projectId) return;
    const requestId = ++jobsLoadRef.current;
    const [jobsResult, approvalsResult] = await Promise.all([
      window.muxi.render.list({ projectId }) as Promise<IpcResult>,
      window.muxi.approvals.list({ projectId }) as Promise<IpcResult>,
    ]);
    if (requestId !== jobsLoadRef.current) return;
    if (jobsResult.ok) setJobs(((jobsResult.data as RenderJob[]) || []).filter((job) => job.variant_id));
    if (approvalsResult.ok) setApprovals((approvalsResult.data as Approval[]) || []);
  }, [projectId]);

  useEffect(() => {
    setBatches([]);
    setBatchId("");
    setVariants([]);
    setVariantId("");
    setPool([]);
    setAssets({});
    setSegments([]);
    setSavedSegments([]);
    setValidation(null);
    setVersions([]);
    setJobs([]);
    setApprovals([]);
    void loadBatches();
    void loadPool();
    void loadJobs();
    return () => {
      batchLoadRef.current += 1;
      poolLoadRef.current += 1;
      jobsLoadRef.current += 1;
      variantsLoadRef.current += 1;
      detailLoadRef.current += 1;
    };
  }, [loadBatches, loadPool, loadJobs]);

  useEffect(() => {
    if (!jobs.some((job) => ["queued", "running", "rendering", "qa_checking"].includes(job.status))) return;
    const timer = setInterval(() => { void loadJobs(); }, 2000);
    return () => clearInterval(timer);
  }, [jobs, loadJobs]);

  const loadVariants = useCallback(async (id: string) => {
    const requestId = ++variantsLoadRef.current;
    if (!id) {
      setVariants([]);
      setVariantId("");
      return;
    }
    const result = (await window.muxi.batches.variants({ batchId: id })) as IpcResult;
    if (requestId !== variantsLoadRef.current) return;
    if (!result.ok) { setError(result.error || "加载方案失败"); return; }
    const list = (result.data as Variant[]) || [];
    setVariants(list);
    setVariantId((current) => list.some((variant) => variant.id === current) ? current : (list[0]?.id || ""));
  }, []);

  useEffect(() => { void loadVariants(batchId); }, [batchId, loadVariants]);

  const loadVariantDetail = useCallback(async (id: string) => {
    const requestId = ++detailLoadRef.current;
    if (!id) {
      setSegments([]);
      setSavedSegments([]);
      setValidation(null);
      setVersions([]);
      setSelectedIndex(0);
      return;
    }
    const [segmentsResult, validateResult, versionsResult] = await Promise.all([
      window.muxi.batches.segments({ variantId: id }) as Promise<IpcResult>,
      window.muxi.batches.validate({ variantId: id }) as Promise<IpcResult>,
      window.muxi.batches.versions({ variantId: id }) as Promise<IpcResult>,
    ]);
    if (requestId !== detailLoadRef.current) return;
    if (segmentsResult.ok) {
      const rows = (segmentsResult.data as SegmentRow[]) || [];
      const editable = rows.map((row) => ({
        candidateId: row.candidate_id,
        assetId: row.asset_id,
        startMs: row.effective_start_ms,
        endMs: row.effective_end_ms,
        role: row.role,
      }));
      setSegments(editable);
      setSavedSegments(editable);
      setSelectedIndex(0);
    }
    if (validateResult.ok) setValidation(validateResult.data as Validation);
    if (versionsResult.ok) setVersions((versionsResult.data as VersionRow[]) || []);
  }, []);

  useEffect(() => { void loadVariantDetail(variantId); }, [variantId, loadVariantDetail]);

  const poolMap = useMemo(() => new Map(pool.map((candidate) => [candidate.id, candidate])), [pool]);
  const handoffCandidate = handoffCandidateId ? poolMap.get(handoffCandidateId) || null : null;
  const filteredPool = useMemo(() => pool.filter((candidate) => {
    if (candidate.id === handoffCandidateId) return true;
    if (!poolQuery.trim()) return true;
    return candidate.reason.toLowerCase().includes(poolQuery.trim().toLowerCase());
  }), [pool, poolQuery, handoffCandidateId]);

  const dirty = JSON.stringify(segments) !== JSON.stringify(savedSegments);
  const currentSegment = segments[selectedIndex] || null;
  const currentCandidate = currentSegment ? poolMap.get(currentSegment.candidateId) : null;
  const currentAssetId = currentCandidate?.asset_id ?? currentSegment?.assetId ?? "";
  const currentAsset = currentAssetId ? assets[currentAssetId] ?? null : null;
  const totalDuration = segments.reduce((sum, segment) => sum + Math.max(0, segment.endMs - segment.startMs), 0);

  const updateSegment = (index: number, patch: Partial<EditableSegment>) => {
    setSegments((current) => current.map((segment, i) => i === index ? { ...segment, ...patch } : segment));
  };
  const addSegment = (candidate: Candidate) => {
    if (candidate.review_status !== "approved") {
      setError("候选尚未通过人工审核，不能加入方案。请先在高光审核中保留。");
      return;
    }
    const next = { candidateId: candidate.id, assetId: candidate.asset_id, startMs: candidate.start_ms, endMs: candidate.end_ms, role: "body" };
    setSegments((current) => [...current, next]);
    setSelectedIndex(segments.length);
    setMessage(null);
  };
  const removeSegment = (index: number) => {
    setSegments((current) => current.filter((_, i) => i !== index));
    setSelectedIndex((current) => Math.max(0, current >= index ? current - 1 : current));
  };
  const moveSegment = (from: number, to: number) => {
    if (to < 0 || to >= segments.length || from === to) return;
    setSegments((current) => {
      const next = [...current];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
    setSelectedIndex(to);
  };
  const sortByTimecode = () => {
    setSegments((current) => [...current].sort((left, right) => {
      const l = poolMap.get(left.candidateId)?.start_ms ?? left.startMs;
      const r = poolMap.get(right.candidateId)?.start_ms ?? right.startMs;
      return l - r;
    }));
    setSelectedIndex(0);
    setMessage("已按原始时间码重新排序；这是确定性排序，不是 AI 评分。");
  };

  const handleSave = async () => {
    if (!variantId) return;
    setError(null);
    setMessage(null);
    setSaving(true);
    const result = (await window.muxi.batches.savePlan({
      variantId,
      segments: segments.map((segment) => ({
        candidateId: segment.candidateId || null,
        assetId: segment.assetId,
        startMs: segment.startMs,
        endMs: segment.endMs,
        role: segment.role,
      })),
      label: "手动编排",
    })) as IpcResult;
    setSaving(false);
    const data = result.data as { validation: Validation; version: VersionRow } | undefined;
    if (result.ok && data) {
      setValidation(data.validation);
      setSavedSegments(segments);
      setVersions((current) => [data.version, ...current]);
      setMessage(data.validation.ok ? `方案已保存为 v${data.version.version}` : `已保存，但校验未通过：${data.validation.errors.join("；")}`);
      void loadVariants(batchId);
    } else {
      setError(result.error || "保存方案失败");
    }
  };

  // C-01：恢复历史版本改用共享 ConfirmDialog（原 window.confirm）。取消无副作用。
  const [restoreConfirm, setRestoreConfirm] = useState<{ versionId: string } | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);

  const requestRestore = (versionId: string) => {
    if (!variantId) return;
    setError(null);
    setMessage(null);
    setRestoreConfirm({ versionId });
    setRestoreBusy(false);
  };

  const handleRestore = async (versionId: string) => {
    if (restoreBusy) return;
    setRestoreBusy(true);
    setError(null);
    setMessage(null);
    const result = (await window.muxi.batches.restoreVersion({ variantId, versionId })) as IpcResult;
    if (result.ok) {
      setMessage("已恢复历史版本并生成新版本。");
      await loadVariantDetail(variantId);
      void loadVariants(batchId);
      setRestoreBusy(false);
      setRestoreConfirm(null);
    } else {
      setRestoreBusy(false);
      setRestoreConfirm(null);
      setError(result.error || "恢复版本失败");
    }
  };

  const handleValidate = async () => {
    if (!variantId) return;
    if (dirty) {
      await handleSave();
      return;
    }
    const result = (await window.muxi.batches.validate({ variantId })) as IpcResult;
    if (result.ok) {
      const next = result.data as Validation;
      setValidation(next);
      setMessage(next.ok ? "方案校验通过。" : `校验未通过：${next.errors.join("；")}`);
    } else {
      setError(result.error || "校验失败");
    }
  };

  const handleRender = async () => {
    if (!batchId || !variantId) return;
    setError(null);
    setMessage(null);
    setRendering(true);
    const result = (await window.muxi.batches.startRender({ projectId: projectId!, batchId, variantId })) as IpcResult;
    setRendering(false);
    if (result.ok) {
      const job = result.data as RenderJob;
      setMessage(`渲染任务已排队：${job.id.slice(0, 8)}。任务中心会显示真实进度与 QA。`);
      void loadJobs();
    } else {
      setError(result.error || "启动渲染失败");
    }
  };

  const handleApprove = async (jobId: string, decision: "approved" | "rejected") => {
    setError(null);
    const reason = decision === "rejected" ? window.prompt("驳回原因（可选）：") || undefined : undefined;
    const result = (await window.muxi.approvals.create({ renderJobId: jobId, decision, reason })) as IpcResult;
    if (!result.ok) setError(result.error || "操作失败");
    else setMessage(decision === "approved" ? "已批准交付。" : "已驳回交付。");
    void loadJobs();
  };

  const handleNextExport = async () => {
    if (!variantId) return;
    if (dirty) {
      await handleSave();
      return;
    }
    if (!validation?.ok) {
      setError("方案尚未通过校验，不能进入导出。");
      return;
    }
    const completedJob = jobs.find((job) => job.variant_id === variantId && job.status === "completed");
    const handoff = completedJob ? `?renderJobId=${encodeURIComponent(completedJob.id)}` : "";
    navigate(`/project/${projectId}/export${handoff}`);
  };

  const approvalMap = new Map(approvals.map((approval) => [approval.render_job_id, approval]));

  return (
    <WorkflowStageFrame stageKey="render">
    <div className="mui-page mui-page-tight mui-composition-page">
      <PageHeader
        helpArticleId="composition-validation"
        eyebrow="方案工作台"
        icon={Layers}
        title="组合编排"
        subtitle="从有真实证据的候选片段组合方案。时间轴、入出点和版本都会写入数据库。"
        actions={(
          <>
            <button className="mui-btn" onClick={sortByTimecode} disabled={segments.length < 2}>
              <RefreshCw size={13} /> 按时间码排序
            </button>
            <button className="mui-btn" onClick={handleValidate} disabled={!variantId}>
              <RotateCcw size={13} /> 重新校验
            </button>
            {dirty && <Chip tone="warning">有未保存修改</Chip>}
            <button className="mui-btn" onClick={handleSave} disabled={!variantId || segments.length === 0 || saving}>
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              {saving ? "保存中…" : "保存编排"}
            </button>
            <button className="mui-btn mui-btn-primary" onClick={handleNextExport} disabled={!variantId}>
              下一步：导出 <ChevronRight size={13} />
            </button>
          </>
        )}
      />

      <section className="mui-edit-bay" aria-label="剪辑会话状态">
        <div className="mui-edit-bay-heading">
          <span className="mui-edit-bay-overline">MUXI / EDIT SUITE / SEQUENCE</span>
          <strong>{currentVariant?.title || "未选择剪辑方案"}</strong>
          <span>{currentBatch?.name || "选择一个批次"} · {currentVariant ? `${currentVariant.segment_count} 个已编排片段` : "等待方案载入"}</span>
        </div>
        <div className="mui-edit-bay-readouts">
          <div><span>片段</span><strong>{segments.length.toString().padStart(2, "0")}</strong></div>
          <div><span>序列时长</span><strong>{(totalDuration / 1000).toFixed(1)}<small> SEC</small></strong></div>
          <div><span>版本</span><strong>{versions.length.toString().padStart(2, "0")}</strong></div>
          <div className={dirty ? "is-dirty" : validation?.ok ? "is-valid" : ""}><span>状态</span><strong>{dirty ? "未保存" : validation?.ok ? "已校验" : "编辑中"}</strong></div>
        </div>
      </section>

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="composition-validation">{error}</ErrorBanner>}
      {message && <NoticeBanner>{message}</NoticeBanner>}

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="mui-eyebrow">批次</span>
        <select className="mui-select min-w-[160px]" value={batchId} onChange={(event) => { setBatchId(event.target.value); setVariantId(""); }}
          disabled={batches.length === 0}>
          {batches.length === 0 && <option value="">暂无批次</option>}
          {batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.name || batch.id.slice(0, 8)}</option>)}
        </select>
        <span className="mui-eyebrow ml-2">方案</span>
        <select className="mui-select min-w-[260px] flex-1" value={variantId} onChange={(event) => setVariantId(event.target.value)}
          disabled={variants.length === 0}>
          {variants.length === 0 && <option value="">暂无方案</option>}
          {variants.map((variant) => (
            <option key={variant.id} value={variant.id}>
              {variant.title || variant.id.slice(0, 8)} · {variant.segment_count} 段 · {(variant.total_duration_ms / 1000).toFixed(1)}s
            </option>
          ))}
        </select>
        {currentBatch && (
          <Chip tone="primary">
            目标 {currentBatch.duration_min_sec}–{currentBatch.duration_max_sec}s
          </Chip>
        )}
        {currentVariant && (
          <Chip tone={currentVariant.plan_status === "valid" ? "mint" : "warning"}>
            {currentVariant.plan_status === "valid" ? "方案已校验" : currentVariant.plan_status}
          </Chip>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[252px_minmax(0,1fr)_300px] gap-3 items-start">
        <Panel className="xl:sticky xl:top-3">
          <PanelHead title="可用片段池" icon={Sparkles} meta={`${filteredPool.length}`} />
          {handoffCandidate && (
            <div className="mx-2 mt-2 rounded-lg border px-2.5 py-2 text-[11px]"
              style={{ background: "var(--workspace-tint)", borderColor: "var(--workspace-border)", color: "var(--color-text)" }}>
              <div className="font-semibold" style={{ color: "var(--color-primary)" }}>来自高光审核的已批准候选</div>
              <div className="mt-1" style={{ color: "var(--color-text-soft)" }}>{timecode(handoffCandidate.start_ms)} → {timecode(handoffCandidate.end_ms)} · {handoffCandidate.reason || evidenceLabel[handoffCandidate.evidence_status]}</div>
              <div className="mt-1" style={{ color: "var(--color-text-muted)" }}>候选已定位，但不会自动加入时间线；请核对后手动加入。</div>
            </div>
          )}
          {handoffCandidateId && !handoffCandidate && (
            <div className="mx-2 mt-2 rounded-lg border px-2.5 py-2 text-[11px]"
              style={{ background: "var(--notice-bg-warning)", borderColor: "var(--notice-border-warning)", color: "var(--color-warning)" }}>
              传入的候选不在当前项目的已批准片段池中，可能已被撤回或不具备证据；请在审核页重新确认。
            </div>
          )}
          <div className="p-2.5">
            <input className="mui-input !py-1.5 !text-[11px]" placeholder="搜索片段理由" value={poolQuery} onChange={(event) => setPoolQuery(event.target.value)} />
          </div>
          <div className="px-2 pb-2.5 max-h-[430px] overflow-auto mui-scroll space-y-1">
            {filteredPool.length === 0 ? (
              <EmptyState icon={Sparkles} title="没有可用片段" hint="仅显示已审核通过且具备证据的候选；请先在高光审核保留片段。" />
            ) : filteredPool.map((candidate) => {
              const asset = assets[candidate.asset_id];
              return (
                <div key={candidate.id} className="rounded-lg p-1.5"
                  style={{ background: candidate.id === handoffCandidateId ? "var(--workspace-tint)" : "var(--color-surface-subtle)", border: candidate.id === handoffCandidateId ? "1px solid var(--workspace-border)" : "1px solid var(--color-border)" }}>
                  <div className="flex gap-2">
                    <span className="w-[58px] h-[34px] rounded-md overflow-hidden flex-shrink-0" style={{ background: "var(--color-surface-raised)" }}>
                      {asset?.thumbnail_path
                        ? <img src={`muxi-media://thumbnail/${asset.id}`} alt="" className="w-full h-full object-cover" />
                        : <Film size={13} className="m-auto" style={{ color: "var(--color-text-dim)" }} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[9.5px] font-semibold">{timecode(candidate.start_ms)} → {timecode(candidate.end_ms)}</span>
                        <Chip tone="mint">已审核</Chip>
                      </div>
                      <div className="text-[9px] truncate mt-0.5" style={{ color: "var(--color-text-muted)" }} title={candidate.reason}>
                        {candidate.reason || evidenceLabel[candidate.evidence_status]}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between mt-1">
                    <span className="text-[8.5px]" style={{ color: "var(--color-text-dim)" }}>{evidenceLabel[candidate.evidence_status] || candidate.evidence_status}</span>
                    <button className="text-[9.5px] flex items-center gap-0.5" style={{ color: "var(--color-primary-soft)" }}
                      onClick={() => addSegment(candidate)} disabled={!variantId}>
                      <Plus size={10} /> 加入时间线
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="border-t px-3 py-2.5" style={{ borderColor: "var(--color-border)" }}>
            <div className="flex items-center justify-between text-[9.5px] mb-1" style={{ color: "var(--color-text-dim)" }}>
              <span>方案时长</span><span>{(totalDuration / 1000).toFixed(1)}s</span>
            </div>
            <ProgressBar value={currentBatch ? Math.min(100, (totalDuration / 1000 / Math.max(1, currentBatch.duration_max_sec)) * 100) : 0} ariaLabel="批次时长占用" />
          </div>
        </Panel>

        <div className="space-y-3 min-w-0">
          <Panel>
            <PanelHead
              title={currentCandidate ? `片段 #${selectedIndex + 1} · ${evidenceLabel[currentCandidate.evidence_status] || currentCandidate.evidence_status}` : currentAssetId ? `片段 #${selectedIndex + 1} · 连续整集` : "预览与时间轴"}
              icon={Play}
              meta={currentCandidate ? `${fileNameOf(currentAsset?.source_path)} · ${timecode(currentMs)}` : undefined}
              actions={(
                <div className="flex items-center gap-1">
                  <button className="mui-icon-btn !w-7 !h-7" title="上移" onClick={() => moveSegment(selectedIndex, selectedIndex - 1)} disabled={selectedIndex <= 0}>
                    <ArrowUp size={12} />
                  </button>
                  <button className="mui-icon-btn !w-7 !h-7" title="下移" onClick={() => moveSegment(selectedIndex, selectedIndex + 1)} disabled={selectedIndex >= segments.length - 1}>
                    <ArrowDown size={12} />
                  </button>
                </div>
              )}
            />
            <div className="p-2.5">
              {currentAssetId && currentAsset ? (
                <SegPlayer
                  assetId={currentAssetId}
                  startMs={currentSegment!.startMs}
                  endMs={currentSegment!.endMs}
                  poster={currentAsset.thumbnail_path ? `muxi-media://thumbnail/${currentAssetId}` : undefined}
                  onTime={setCurrentMs}
                />
              ) : (
                <EmptyState icon={Play} title="时间线还是空的" hint="从左侧片段池加入片段，或选择一个已有方案。" />
              )}

              <div className="mui-timeline-toolbar">
                <span><i /> V1 · 主视频轨</span>
                <span>{segments.length} 个剪辑块</span>
                <span>{timecode(totalDuration)}</span>
              </div>
              <div className="mui-timeline mt-2.5">
                {segments.length === 0 ? (
                  <div className="w-full flex items-center justify-center text-[10px]" style={{ color: "var(--color-text-dim)" }}>
                    暂无片段
                  </div>
                ) : segments.map((segment, index) => {
                  const candidate = poolMap.get(segment.candidateId);
                  const segmentAssetId = candidate?.asset_id ?? segment.assetId;
                  const asset = segmentAssetId ? assets[segmentAssetId] ?? null : null;
                  return (
                    <button
                      key={`${segment.candidateId}-${index}`}
                      className={cx("mui-timeline-seg", index === selectedIndex && "is-active")}
                      draggable
                      onDragStart={() => setDragIndex(index)}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={() => {
                        if (dragIndex !== null && dragIndex !== index) moveSegment(dragIndex, index);
                        setDragIndex(null);
                      }}
                      onClick={() => setSelectedIndex(index)}
                      style={{ opacity: dragIndex === index ? 0.5 : 1 }}
                      title={`${timecode(segment.startMs)} → ${timecode(segment.endMs)}`}
                    >
                      {asset?.thumbnail_path
                        ? <img src={`muxi-media://thumbnail/${asset.id}`} alt="" />
                        : <span className="absolute inset-0 grid place-items-center"><Film size={13} /></span>}
                      <span className="seg-meta flex items-center justify-between gap-1">
                        <span>{index + 1} · {segment.role}</span>
                        <span>{((segment.endMs - segment.startMs) / 1000).toFixed(1)}s</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="mui-timeline-ruler" aria-hidden="true">
                <span>00:00</span><span>SEQUENCE</span><span>{timecode(totalDuration)}</span>
              </div>
              <div className="flex items-center justify-between mt-1.5 text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>
                <span>{segments.length} 段 · 总时长 {(totalDuration / 1000).toFixed(1)}s</span>
                <span>拖拽片段可调整顺序</span>
              </div>
            </div>
          </Panel>

          {validation && (
            <Panel>
              <PanelHead
                title="方案校验"
                icon={validation.ok ? Check : AlertTriangle}
                meta={`${validation.segmentCount} 段 · ${(validation.totalDurationMs / 1000).toFixed(1)}s`}
                actions={(
                  <Chip tone={validation.ok ? "mint" : "danger"}>
                    {validation.ok ? "校验通过" : "未通过"}
                  </Chip>
                )}
              />
              <div className="p-3 space-y-1.5">
                {validation.errors.length === 0 && validation.warnings.length === 0 && (
                  <div className="text-[10.5px]" style={{ color: "var(--color-mint)" }}>没有错误或警告。</div>
                )}
                {validation.errors.map((item) => (
                  <div key={item} className="text-[10.5px] flex items-start gap-1.5" style={{ color: "var(--color-error)" }}>
                    <X size={11} className="mt-0.5 flex-shrink-0" /> {item}
                  </div>
                ))}
                {validation.warnings.map((item) => (
                  <div key={item} className="text-[10.5px] flex items-start gap-1.5" style={{ color: "var(--color-warning)" }}>
                    <AlertTriangle size={11} className="mt-0.5 flex-shrink-0" /> {item}
                  </div>
                ))}
                <div className="flex gap-2 pt-2">
                  <button
                    className="mui-btn mui-btn-primary !py-1.5 !text-[10.5px]"
                    onClick={handleRender}
                    disabled={!validation.ok || !variantId || rendering || dirty}
                  >
                    {rendering ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                    {rendering ? "排队中…" : "渲染该方案"}
                  </button>
                  {dirty && <span className="text-[9.5px] self-center" style={{ color: "var(--color-warning)" }}>有未保存修改，保存后再渲染。</span>}
                </div>
              </div>
            </Panel>
          )}
        </div>

        <div className="space-y-3">
          <Panel className="xl:sticky xl:top-3">
            <PanelHead title="片段属性" icon={Layers} meta={currentSegment ? `#${selectedIndex + 1}` : undefined} />
            {!currentSegment ? (
              <div className="p-3"><EmptyState icon={Film} title="选择一个片段" hint="右侧可微调入点、出点、角色，并查看证据来源。" /></div>
            ) : (
              <div className="p-2.5 space-y-2">
                <div className="relative aspect-video max-h-[120px] rounded-lg overflow-hidden"
                  style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)" }}>
                  {currentAsset?.thumbnail_path
                    ? <img src={`muxi-media://thumbnail/${currentAsset.id}`} alt="" className="w-full h-full object-cover" />
                    : <Film size={20} className="absolute inset-0 m-auto" style={{ color: "var(--color-text-dim)" }} />}
                  <div className="absolute inset-x-0 bottom-0 p-2 text-[10.5px] truncate"
                    style={{ background: "linear-gradient(0deg,rgba(7,10,15,0.88),transparent)", color: "#F1F5FB" }}>
                    {fileNameOf(currentAsset?.source_path)}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Field label="入点（秒）">
                    <input
                      className="mui-input !py-1 !text-[11px]"
                      type="number"
                      step="0.1"
                      value={(currentSegment.startMs / 1000).toFixed(1)}
                      onChange={(event) => updateSegment(selectedIndex, { startMs: Math.round(Number(event.target.value) * 1000) })}
                    />
                  </Field>
                  <Field label="出点（秒）">
                    <input
                      className="mui-input !py-1 !text-[11px]"
                      type="number"
                      step="0.1"
                      value={(currentSegment.endMs / 1000).toFixed(1)}
                      onChange={(event) => updateSegment(selectedIndex, { endMs: Math.round(Number(event.target.value) * 1000) })}
                    />
                  </Field>
                </div>
                <Field label="片段角色">
                  <Segmented
                    value={currentSegment.role as "hook" | "body" | "payoff"}
                    onChange={(value) => updateSegment(selectedIndex, { role: value })}
                    options={[
                      { value: "hook", label: "开场" },
                      { value: "body", label: "中段" },
                      { value: "payoff", label: "收尾" },
                    ]}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-[10.5px]">
                  <div><div style={{ color: "var(--color-text-dim)" }}>片段时长</div><div>{((currentSegment.endMs - currentSegment.startMs) / 1000).toFixed(1)}s</div></div>
                  <div><div style={{ color: "var(--color-text-dim)" }}>排序位置</div><div>{selectedIndex + 1} / {segments.length}</div></div>
                  <div><div style={{ color: "var(--color-text-dim)" }}>证据状态</div><div>{evidenceLabel[currentCandidate?.evidence_status || ""] || "—"}</div></div>
                  <div><div style={{ color: "var(--color-text-dim)" }}>审核状态</div><div>{currentCandidate?.review_status === "approved" ? "已审核" : "待审"}</div></div>
                </div>
                {currentCandidate?.reason && (
                  <div className="text-[10px] leading-relaxed rounded-lg px-2.5 py-2"
                    style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
                    {currentCandidate.reason}
                  </div>
                )}
                <div className="flex gap-1.5">
                  <button className="mui-btn flex-1 !py-1.5 !text-[10.5px]" onClick={() => moveSegment(selectedIndex, selectedIndex - 1)} disabled={selectedIndex <= 0}>
                    <ArrowUp size={11} /> 上移
                  </button>
                  <button className="mui-btn flex-1 !py-1.5 !text-[10.5px]" onClick={() => moveSegment(selectedIndex, selectedIndex + 1)} disabled={selectedIndex >= segments.length - 1}>
                    <ArrowDown size={11} /> 下移
                  </button>
                  <button className="mui-btn mui-btn-danger !px-2.5 !py-1.5" title="移除片段" aria-label="移除片段"
                    onClick={() => removeSegment(selectedIndex)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            )}
          </Panel>

          <Panel>
            <PanelHead title="方案版本" icon={History} meta={`${versions.length}`} />
            <div className="p-2.5 max-h-[220px] overflow-auto mui-scroll space-y-1">
              {versions.length === 0 ? (
                <div className="text-[10px] py-1" style={{ color: "var(--color-text-dim)" }}>还没有保存版本。</div>
              ) : versions.map((version) => (
                <div key={version.id} className="flex items-center justify-between text-[9.5px] px-2 py-1.5 rounded-md"
                  style={{ background: "var(--glass-bg-soft)" }}>
                  <span className="truncate">v{version.version} · {version.label} · {formatDateTime(version.created_at)}</span>
                  <button className="text-[9px] ml-2 flex-shrink-0" style={{ color: "var(--color-primary-soft)" }} onClick={() => requestRestore(version.id)}>
                    恢复
                  </button>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>

      <Panel className="mt-3">
        <PanelHead
          title="交付审核"
          icon={ShieldCheck}
          meta={`${jobs.length} 个批量渲染`}
          actions={<Chip tone="warning">QA 通过且人工批准的成片才能导出</Chip>}
        />
        {jobs.length === 0 ? (
          <div className="p-3 text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>暂无批量渲染任务。通过校验后可渲染该方案。</div>
        ) : (
          <div className="p-2.5 space-y-1.5 max-h-[260px] overflow-auto mui-scroll">
            {jobs.map((job) => {
              const approval = approvalMap.get(job.id);
              const canApprove = job.status === "completed" && !approval;
              return (
                <div key={job.id} className="rounded-lg px-3 py-2"
                  style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                  <div className="flex items-center gap-2">
                    <div className="text-[10.5px] font-medium truncate flex-1">{fileNameOf(job.output_path)}</div>
                    <Chip tone={job.status === "completed" ? "mint" : job.status === "failed" ? "danger" : "primary"}>{job.status}</Chip>
                    <span className="text-[9.5px]" style={{ color: "var(--color-text-dim)" }}>{job.progress_percent.toFixed(0)}%</span>
                    {approval && <Chip tone={approval.decision === "approved" ? "mint" : "danger"}>{approval.decision === "approved" ? "已批准" : "已驳回"}</Chip>}
                  </div>
                  {job.error_message && <div className="text-[9.5px] mt-1" style={{ color: "var(--color-error)" }}>{job.error_message}</div>}
                  <div className="flex gap-1.5 mt-1.5">
                    {canApprove && (
                      <>
                        <button className="mui-btn !px-2 !py-1 !text-[9.5px]" style={{ color: "var(--color-mint)" }} onClick={() => handleApprove(job.id, "approved")}>
                          <Check size={10} /> 批准交付
                        </button>
                        <button className="mui-btn mui-btn-danger !px-2 !py-1 !text-[9.5px]" onClick={() => handleApprove(job.id, "rejected")}>
                          <X size={10} /> 驳回
                        </button>
                      </>
                    )}
                    {job.status === "completed" && (
                      <button className="mui-btn !px-2 !py-1 !text-[9.5px]" onClick={() => window.muxi.shell.showItemInFolder(job.output_path)}>
                        <FolderOpen size={10} /> 打开位置
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {restoreConfirm && (
        <ConfirmDialog
          open
          onCancel={() => { if (!restoreBusy) setRestoreConfirm(null); }}
          onConfirm={() => void handleRestore(restoreConfirm.versionId)}
          busy={restoreBusy}
          title="恢复历史版本"
          confirmLabel="恢复该版本"
          busyLabel="恢复中…"
          description="恢复该历史版本会生成一条新版本记录；当前未保存的修改将丢失。历史版本不会被删除，该操作可再次恢复到其他版本。"
        />
      )}
    </div>
    </WorkflowStageFrame>
  );
}