import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle, Check, CheckCircle2, Film, FolderSearch, Grid2X2, List,
  Loader2, Play, RefreshCw, Search, Sparkles, Trash2, Upload, X,
} from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";
import { VideoPreviewModal } from "../components/VideoPreviewModal";
import {
  Chip, ConfirmDialog, EmptyState, ErrorBanner, InlineNote, NoticeBanner, PageHeader, Panel,
  PanelHead, ProgressBar, Segmented, compareFileNames, formatBytes, fileNameOf, cx, shortTimecode,
} from "../components/ui";

import { WorkflowStageFrame } from "../components/WorkflowStageFrame";
interface Asset {
  id: string;
  source_path: string;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  has_audio: number;
  file_size_bytes: number | null;
  availability_status: string;
  probe_error: string | null;
  thumbnail_path: string | null;
  analysis_status: string | null;
  pending_candidates: number;
  approved_candidates: number;
  created_at?: string;
}

interface ScanRun {
  id: string;
  status: string;
  mode: string;
  cancel_requested: number;
  discovered_count: number;
  processed_count: number;
  imported_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  current_path: string | null;
  error_message: string | null;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

// B-07：状态筛选的中文标签单一来源（与下拉选项保持一致，供筛选摘要复用）。
const statusFilterLabels: Record<string, string> = {
  all: "全部状态",
  available: "可用",
  missing: "文件缺失",
  failed: "探测失败",
  analyzed: "已识别",
  unanalyzed: "未识别",
};

function analysisLabel(asset: Asset): { text: string; color: string } {
  if (asset.analysis_status === "running" || asset.analysis_status === "queued") {
    return { text: "识别中", color: "var(--color-primary)" };
  }
  if (asset.analysis_status === "completed") return { text: "已识别", color: "var(--color-mint)" };
  if (asset.analysis_status === "failed") return { text: "识别失败", color: "var(--color-error)" };
  return { text: "未识别", color: "var(--color-text-muted)" };
}

function resolution(asset: Asset): string {
  return asset.width && asset.height ? `${asset.width}×${asset.height}` : "—";
}

export function AssetsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const loadRequestRef = useRef(0);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [scan, setScan] = useState<ScanRun | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [startingScan, setStartingScan] = useState(false);
  const [cancellingScan, setCancellingScan] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortBy, setSortBy] = useState<"time" | "name" | "duration">("time");

  const load = useCallback(async () => {
    if (!projectId) return;
    const requestId = ++loadRequestRef.current;
    const [assetsResult, scanResult] = await Promise.all([
      window.muxi.assets.list({ projectId }) as Promise<IpcResult>,
      window.muxi.scan.latest({ projectId }) as Promise<IpcResult>,
    ]);
    if (requestId !== loadRequestRef.current) return;
    if (assetsResult.ok) {
      setAssets((assetsResult.data as Asset[]) || []);
    } else {
      setError(assetsResult.error || "加载失败");
    }
    if (scanResult.ok) setScan((scanResult.data as ScanRun | null) ?? null);
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => { loadRequestRef.current += 1; };
  }, [load]);

  const scanActive = !!scan && ["queued", "running"].includes(scan.status);
  useEffect(() => {
    if (!scanActive) return;
    const timer = setInterval(() => { void load(); }, 1200);
    return () => clearInterval(timer);
  }, [scanActive, load]);

  useEffect(() => {
    if (!selectedId && assets.length > 0) setSelectedId(assets[0].id);
    if (selectedId && !assets.some((asset) => asset.id === selectedId)) {
      setSelectedId(assets[0]?.id || "");
    }
  }, [assets, selectedId]);

  // 素材刷新（扫描/移除）后，同步清理批量选择中已不存在的素材，避免选择与真实数据错位。
  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) return current;
      const next = new Set([...current].filter((id) => assets.some((asset) => asset.id === id)));
      return next.size === current.size ? current : next;
    });
  }, [assets]);

  const filtered = useMemo(() => {
    const rows = assets.filter((asset) => {
      const name = fileNameOf(asset.source_path).toLowerCase();
      if (query.trim() && !name.includes(query.trim().toLowerCase())) return false;
      if (statusFilter === "available" && asset.availability_status !== "available") return false;
      if (statusFilter === "missing" && asset.availability_status !== "missing") return false;
      if (statusFilter === "failed" && asset.availability_status !== "probe_failed") return false;
      if (statusFilter === "analyzed" && asset.analysis_status !== "completed") return false;
      if (statusFilter === "unanalyzed" && asset.analysis_status === "completed") return false;
      return true;
    });
    return rows.sort((left, right) => {
      if (sortBy === "name") return compareFileNames(fileNameOf(left.source_path), fileNameOf(right.source_path));
      if (sortBy === "duration") return (right.duration_ms || 0) - (left.duration_ms || 0);
      return String(right.created_at || "").localeCompare(String(left.created_at || ""));
    });
  }, [assets, query, statusFilter, sortBy]);

  const selected = assets.find((asset) => asset.id === selectedId) || null;
  // 存在缺失/探测失败素材时，提供直达问题素材的快捷筛选（按钮随素材真实状态出现/消失）。
  const problemAssets = assets.filter((asset) => asset.availability_status !== "available");
  const problemFilter = problemAssets.some((asset) => asset.availability_status === "probe_failed") ? "failed" : "missing";
  const progress = scan && scan.discovered_count > 0
    ? Math.min(100, Math.round((scan.processed_count / scan.discovered_count) * 100))
    : scan?.status === "completed" || scan?.status === "completed_with_errors" ? 100 : 0;

  const handleImport = async () => {
    setError(null);
    setNotice(null);
    const fileResult = (await window.muxi.dialog.selectFile()) as IpcResult;
    if (!fileResult.ok || !fileResult.data) return;
    setImporting(true);
    const result = (await window.muxi.assets.import({
      projectId: projectId!,
      filePath: fileResult.data as string,
    })) as IpcResult;
    setImporting(false);
    if (!result.ok) {
      setError(result.error || "导入失败");
    } else {
      const duplicates = (result.data as { duplicate_candidates?: Array<{ source_path: string }> })?.duplicate_candidates ?? [];
      if (duplicates.length > 0) {
        setNotice(`检测到 ${duplicates.length} 个内容相同的素材：${duplicates.map((item) => fileNameOf(item.source_path)).join("、")}。MUXI 只做引用提示，不会自动删除或去重文件。`);
      }
    }
    void load();
  };

  const handleScan = async (mode: "incremental" | "full") => {
    setError(null);
    setNotice(null);
    setStartingScan(true);
    const result = (await window.muxi.scan.start({ projectId: projectId!, mode })) as IpcResult;
    setStartingScan(false);
    if (result.ok) {
      const next = result.data as ScanRun;
      setScan(next);
      setSelectedIds(new Set());
    } else {
      setError(result.error || "启动扫描失败");
    }
    void load();
  };

  const handleCancelScan = async () => {
    if (!scan || cancellingScan) return;
    setCancellingScan(true);
    const result = (await window.muxi.scan.cancel({ scanId: scan.id })) as IpcResult;
    setCancellingScan(false);
    if (!result.ok) setError(result.error || "取消失败");
    else setScan(result.data as ScanRun);
    void load();
  };

  // B-05：移除素材（单个/批量）改为共享 ConfirmDialog 确认（原 window.confirm）。取消无副作用。
  const [confirm, setConfirm] = useState<
    { kind: "remove-asset"; assetId: string; name: string }
    | { kind: "remove-selected" }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const closeConfirm = () => {
    if (confirmBusy) return;
    setConfirm(null);
  };

  const handleRemove = (assetId: string, name: string) => {
    setError(null);
    setConfirm({ kind: "remove-asset", assetId, name });
    setConfirmBusy(false);
  };

  const handleRemoveSelected = () => {
    if (selectedIds.size === 0) return;
    setError(null);
    setConfirm({ kind: "remove-selected" });
    setConfirmBusy(false);
  };

  const confirmRemoveAsset = async (assetId: string) => {
    if (confirmBusy) return;
    setConfirmBusy(true);
    const result = (await window.muxi.assets.remove({ assetId })) as IpcResult;
    setConfirmBusy(false);
    setConfirm(null);
    if (!result.ok) {
      setError(result.error || "移除失败");
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      next.delete(assetId);
      return next;
    });
    void load();
  };

  const confirmRemoveSelected = async () => {
    if (!confirm || confirm.kind !== "remove-selected" || confirmBusy) return;
    const ids = [...selectedIds];
    if (ids.length === 0) {
      setConfirm(null);
      return;
    }
    setConfirmBusy(true);
    for (const id of ids) {
      const result = (await window.muxi.assets.remove({ assetId: id })) as IpcResult;
      if (!result.ok) {
        setError(result.error || "批量移除失败");
        break;
      }
    }
    setConfirmBusy(false);
    setConfirm(null);
    setSelectedIds(new Set());
    void load();
  };

  const handleRecheck = async (assetId: string) => {
    const result = (await window.muxi.assets.recheck({ assetId })) as IpcResult;
    if (!result.ok) setError(result.error || "检查失败");
    void load();
  };

  const toggleSelection = (assetId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
  };

  const sendSelectionToAnalysis = () => {
    const requestedIds = selectedIds.size > 0 ? [...selectedIds] : (selected ? [selected.id] : []);
    const ids = assets
      .filter((asset) => requestedIds.includes(asset.id) && asset.availability_status === "available")
      .map((asset) => asset.id);
    if (ids.length === 0) {
      setError("所选素材中没有可用文件。请检查缺失或探测失败项，或选择其他可用素材。");
      return;
    }
    sessionStorage.setItem("muxi.analysis.selection", JSON.stringify(ids));
    navigate(`/project/${projectId}/analysis`);
  };

  return (
    <WorkflowStageFrame stageKey="assets">
    <div className="mui-page mui-page-tight mui-assets-page">
      <PageHeader
        helpArticleId="assets-scan"
        eyebrow="素材库"
        icon={Film}
        title="素材管理"
        subtitle="项目目录内的视频会被递归发现、探测并建立引用。原始文件不复制、不移动、不上传。"
        actions={(
          <>
            <button className="mui-btn" onClick={handleImport} disabled={importing}>
              <Upload size={14} /> {importing ? "导入中…" : "导入视频"}
            </button>
            <button
              className="mui-btn mui-btn-primary"
              onClick={() => handleScan("incremental")}
              disabled={startingScan || scanActive}
            >
              <FolderSearch size={14} />
              {startingScan ? "启动中…" : scanActive ? "扫描进行中" : "扫描项目目录"}
            </button>
          </>
        )}
      />

      <section className="mui-asset-command" aria-label="素材库概览">
        <div className="mui-asset-command-copy">
          <span className="mui-asset-overline">MEDIA LIBRARY / PROJECT INDEX</span>
          <strong>素材资产总览</strong>
          <span>本地索引 · 原始文件保持在项目目录，不复制、不移动、不上传</span>
        </div>
        <div className="mui-asset-metrics">
          <div><span>全部素材</span><strong>{assets.length}</strong></div>
          <div><span>可用媒体</span><strong>{assets.filter((asset) => asset.availability_status === "available").length}</strong></div>
          <div><span>已完成识别</span><strong>{assets.filter((asset) => asset.analysis_status === "completed").length}</strong></div>
          <div className={problemAssets.length > 0 ? "is-warning" : ""}><span>需要检查</span><strong>{problemAssets.length}</strong></div>
        </div>
      </section>

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="troubleshooting-scan-failed">{error}</ErrorBanner>}
      {notice && <NoticeBanner tone="warning">{notice}</NoticeBanner>}

      {scan && (
        <Panel className="mb-3">
          <div className="px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-[11.5px]">
              {scan.status === "running" || scan.status === "queued" ? (
                <Loader2 size={13} className="animate-spin" style={{ color: "var(--color-primary)" }} />
              ) : scan.failed_count > 0 || scan.status === "failed" || scan.status === "completed_with_errors" ? (
                <AlertTriangle size={13} style={{ color: "var(--color-warning)" }} />
              ) : (
                <CheckCircle2 size={13} style={{ color: "var(--color-mint)" }} />
              )}
              <span className="font-medium">
                {scan.status === "queued" && "扫描排队中"}
                {scan.status === "running" && `正在扫描 ${scan.processed_count}/${scan.discovered_count}`}
                {scan.status === "completed" && "扫描完成"}
                {scan.status === "completed_with_errors" && "扫描完成（有失败项）"}
                {scan.status === "failed" && "扫描失败"}
                {scan.status === "cancelled" && "扫描已取消"}
              </span>
              <span className="text-[10px]" style={{ color: "var(--color-text-muted)" }}>
                新增 {scan.imported_count} · 更新 {scan.updated_count} · 跳过 {scan.skipped_count} · 失败 {scan.failed_count}
              </span>
              <div className="ml-auto flex items-center gap-1.5">
                <button className="mui-btn !px-2 !py-1 !text-[10px]" onClick={() => handleScan("full")} disabled={scanActive || startingScan}>
                  全量重扫
                </button>
                {scanActive && (
                  <button className="mui-btn mui-btn-danger !px-2 !py-1 !text-[10px]"
                    onClick={handleCancelScan} disabled={cancellingScan || scan.cancel_requested === 1}>
                    {cancellingScan || scan.cancel_requested === 1 ? "取消中…" : "取消扫描"}
                  </button>
                )}
                {!scanActive && ["failed", "cancelled", "completed_with_errors"].includes(scan.status) && (
                  <button className="mui-btn mui-btn-primary !px-2 !py-1 !text-[10px]"
                    onClick={() => handleScan("incremental")} disabled={startingScan}>
                    {startingScan ? "启动中…" : "重试扫描"}
                  </button>
                )}
              </div>
            </div>
            <div className="mt-2"><ProgressBar value={progress} tone={scan.failed_count > 0 ? "warning" : "primary"} ariaLabel="素材扫描进度" /></div>
            {scan.status === "running" && scan.current_path && (
              <div className="text-[10px] mt-1.5 truncate" style={{ color: "var(--color-text-dim)" }} title={scan.current_path}>
                正在处理：{scan.current_path}
              </div>
            )}
            {scan.error_message && (
              <div className="text-[10px] mt-1" style={{ color: "var(--color-warning)" }}>{scan.error_message}</div>
            )}
          </div>
        </Panel>
      )}

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="relative flex-1 max-w-[290px]">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: "var(--color-text-muted)" }} />
          <input
            className="mui-input !pl-8 !py-1.5 !text-[11px]"
            placeholder="搜索文件名"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <select className="mui-select" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
          <option value="all">全部状态</option>
          <option value="available">可用</option>
          <option value="missing">文件缺失</option>
          <option value="failed">探测失败</option>
          <option value="analyzed">已识别</option>
          <option value="unanalyzed">未识别</option>
        </select>
        <select className="mui-select" value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)}>
          <option value="time">按时间排序</option>
          <option value="name">按文件名排序</option>
          <option value="duration">按时长排序</option>
        </select>
        <button
          data-testid="asset-select-all"
          className="mui-btn !px-2.5 !py-1 !text-[11px]"
          onClick={() => {
            setSelectedIds((current) =>
              filtered.length > 0 && current.size === filtered.length
                ? new Set<string>()
                : new Set(filtered.map((asset) => asset.id)),
            );
          }}
          disabled={filtered.length === 0}
          title={filtered.length === 0
            ? "当前筛选结果为空，没有可选择的素材"
            : selectedIds.size === filtered.length
              ? `取消选中当前筛选结果中的 ${filtered.length} 个素材（不会影响被筛选隐藏的素材）`
              : `全选当前筛选结果中的 ${filtered.length} 个素材（不会选中被筛选隐藏的素材）`}
        >
          {filtered.length > 0 && selectedIds.size === filtered.length ? `清除全选（${filtered.length}）` : `全选筛选结果（${filtered.length}）`}
        </button>
        {/* B-07：筛选/排序非默认时提供一键恢复，明确当前作用范围。 */}
        {(query.trim() !== "" || statusFilter !== "all" || sortBy !== "time") && (
          <button
            data-testid="asset-clear-filters"
            className="mui-btn !px-2.5 !py-1 !text-[11px]"
            onClick={() => {
              setQuery("");
              setStatusFilter("all");
              setSortBy("time");
            }}
            title="恢复默认：清空搜索、显示全部状态、按时间排序"
          >
            <X size={11} /> 清空筛选
          </button>
        )}
        {/* 存在问题素材时，提供直达问题素材的快捷筛选。 */}
        {!scanActive && problemAssets.length > 0 && statusFilter !== problemFilter && (
          <button className="mui-btn mui-btn-danger !px-2.5 !py-1 !text-[11px]" onClick={() => setStatusFilter(problemFilter)}>
            <AlertTriangle size={11} /> 查看问题素材（{problemAssets.length}）
          </button>
        )}
        <div className="flex items-center gap-2 text-[10px]" style={{ color: "var(--color-text-dim)" }}>
          <span data-testid="asset-filter-summary">
            {statusFilterLabels[statusFilter] || "全部状态"}
            {query.trim() !== "" && <> · 搜索「{query.trim()}」</>}
            · {filtered.length} / {assets.length} 个素材
            {selectedIds.size > 0 && <> · 已选中 {selectedIds.size}</>}
          </span>
          <span>·</span>
          <span>{formatBytes(assets.reduce((sum, asset) => sum + (asset.file_size_bytes || 0), 0))}</span>
        </div>
        <div className="ml-auto">
          <Segmented
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: "grid", label: <Grid2X2 size={12} />, title: "网格视图" },
              { value: "list", label: <List size={12} />, title: "列表视图" },
            ]}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_338px] gap-3 items-start">
        <div className="min-w-0">
          {assets.length === 0 ? (
            <EmptyState
              icon={Film}
              title={scanActive ? "正在扫描项目目录…" : "素材库为空"}
              hint={<span>{scanActive ? "已发现的视频会自动入库，请稍候。" : "点击「扫描项目目录」递归发现视频，或手动「导入视频」。"}</span>}
              action={!scanActive ? (
                <div className="flex gap-2">
                  <button className="mui-btn mui-btn-primary" onClick={() => handleScan("incremental")}>
                    <FolderSearch size={13} /> 扫描项目目录
                  </button>
                  <button className="mui-btn" onClick={handleImport}><Upload size={13} /> 导入单个视频</button>
                </div>
              ) : undefined}
            />
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-2 xl:grid-cols-3 gap-2.5">
              {filtered.map((asset) => {
                const analysis = analysisLabel(asset);
                const checked = selectedIds.has(asset.id);
                const active = selectedId === asset.id;
                return (
                  <article
                    key={asset.id}
                    className={cx(
                      "group rounded-xl overflow-hidden transition-all",
                      active && "ring-1 ring-[var(--color-primary)]",
                    )}
                    style={{
                      background: "var(--color-surface)",
                      border: `1px solid ${active ? "var(--workspace-border)" : "var(--color-border)"}`,
                    }}
                    onClick={() => setSelectedId(asset.id)}
                    onDoubleClick={() => {
                      if (asset.availability_status === "available") setPreviewAsset(asset);
                    }}
                  >
                    <div className="mui-thumb relative aspect-video">
                      {asset.thumbnail_path ? (
                        <img src={`muxi-media://thumbnail/${asset.id}`} alt={fileNameOf(asset.source_path)} />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center"><Film size={24} style={{ color: "var(--color-text-dim)" }} /></div>
                      )}
                      <button
                        className="absolute left-2 top-2 z-10 w-5 h-5 rounded-md flex items-center justify-center"
                        style={{
                          background: checked ? "var(--color-primary)" : "rgba(11,14,20,0.65)",
                          border: `1px solid ${checked ? "var(--color-primary)" : "rgba(255,255,255,0.28)"}`,
                          color: checked ? "var(--color-primary-fg)" : "#FFFFFF",
                        }}
                        onClick={(event) => { event.stopPropagation(); toggleSelection(asset.id); }}
                        aria-label={checked ? "取消选择" : "选择素材"}
                      >
                        {checked && <Check size={12} />}
                      </button>
                      {asset.availability_status === "available" && (
                        <button
                          className="absolute inset-0 z-[2] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                          style={{ background: "rgba(9,12,18,0.32)" }}
                          onClick={(event) => { event.stopPropagation(); setPreviewAsset(asset); }}
                          title="预览"
                        >
                          <span className="w-10 h-10 rounded-full flex items-center justify-center"
                            style={{ background: "rgba(11,14,20,0.78)", border: "1px solid rgba(255,255,255,0.28)" }}>
                            <Play size={16} fill="white" style={{ color: "white" }} />
                          </span>
                        </button>
                      )}
                      <span className="absolute bottom-2 left-2 right-2 z-[3] flex items-end justify-between gap-2">
                        <Chip tone={asset.availability_status === "available" ? "mint" : "danger"}>
                          {asset.availability_status === "available" ? "可用" : asset.availability_status === "missing" ? "文件缺失" : "探测失败"}
                        </Chip>
                        <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded" style={{ background: "rgba(11,14,20,0.76)", color: "#F1F5FB" }}>
                          {shortTimecode(asset.duration_ms)}
                        </span>
                      </span>
                    </div>
                    <div className="px-3 pt-2.5 pb-2">
                      <div className="text-[11.5px] font-medium truncate" title={asset.source_path}>{fileNameOf(asset.source_path)}</div>
                      <div className="flex items-center gap-2 mt-1 text-[9.5px]" style={{ color: "var(--color-text-muted)" }}>
                        <span>{resolution(asset)}</span>
                        <span>{asset.fps ? `${asset.fps.toFixed(1)} fps` : "—"}</span>
                        <span>{asset.video_codec || "编码未知"}</span>
                        <span>{asset.has_audio ? "有声" : "无声"}</span>
                        <span className="ml-auto" style={{ color: analysis.color }}>{analysis.text}</span>
                      </div>
                      <div className="mui-asset-card-foot">
                        <span>{formatBytes(asset.file_size_bytes)}</span>
                        <span>{asset.pending_candidates > 0 ? `待审核 ${asset.pending_candidates}` : asset.approved_candidates > 0 ? `已批准 ${asset.approved_candidates}` : "暂无候选"}</span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="mui-table-wrap">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="w-8"></th>
                    <th>文件名</th>
                    <th>时长</th>
                    <th>分辨率</th>
                    <th>帧率</th>
                    <th>编码</th>
                    <th>大小</th>
                    <th>识别</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((asset) => {
                    const analysis = analysisLabel(asset);
                    return (
                      <tr key={asset.id} onClick={() => setSelectedId(asset.id)}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedIds.has(asset.id)}
                            onChange={() => toggleSelection(asset.id)}
                            onClick={(event) => event.stopPropagation()}
                            aria-label={`选择 ${fileNameOf(asset.source_path)}`}
                          />
                        </td>
                        <td>
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-14 h-8 rounded-md overflow-hidden flex-shrink-0" style={{ background: "var(--color-surface-raised)" }}>
                              {asset.thumbnail_path && <img src={`muxi-media://thumbnail/${asset.id}`} alt="" className="w-full h-full object-cover" />}
                            </div>
                            <span className="truncate max-w-[240px]" title={asset.source_path}>{fileNameOf(asset.source_path)}</span>
                          </div>
                        </td>
                        <td>{shortTimecode(asset.duration_ms)}</td>
                        <td>{resolution(asset)}</td>
                        <td>{asset.fps ? `${asset.fps.toFixed(1)} fps` : "—"}</td>
                        <td>{asset.video_codec || "—"}{asset.has_audio ? " 🔊" : " 🔇"}</td>
                        <td>{formatBytes(asset.file_size_bytes)}</td>
                        <td>
                          <span style={{ color: analysis.color }}>{analysis.text}</span>
                          {asset.pending_candidates > 0 && <span className="ml-1 text-[10px]" style={{ color: "var(--color-warning)" }}>· 待审 {asset.pending_candidates}</span>}
                        </td>
                        <td>
                          <StatusBadge status={asset.availability_status} />
                          {asset.probe_error && <div className="text-[9.5px] mt-1" style={{ color: "var(--color-error)" }}>{asset.probe_error.slice(0, 80)}</div>}
                        </td>
                        <td>
                          <div className="flex items-center gap-0.5">
                            {asset.availability_status === "available" && (
                              <button className="mui-icon-btn !w-7 !h-7" style={{ color: "var(--color-mint)" }}
                                onClick={(event) => { event.stopPropagation(); setPreviewAsset(asset); }} title="预览">
                                <Play size={13} />
                              </button>
                            )}
                            <button className="mui-icon-btn !w-7 !h-7"
                              onClick={(event) => { event.stopPropagation(); void handleRecheck(asset.id); }} title="重新检查文件">
                              <RefreshCw size={13} />
                            </button>
                            <button className="mui-icon-btn !w-7 !h-7" style={{ color: "var(--color-error)" }}
                              onClick={(event) => { event.stopPropagation(); handleRemove(asset.id, fileNameOf(asset.source_path)); }} title="移除引用" data-testid="asset-remove">
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <Panel className="xl:sticky xl:top-3">
          <PanelHead title="预览与文件信息" icon={Film} meta={selected ? resolution(selected) : "未选择"} />
          {!selected ? (
            <div className="p-3">
              <EmptyState icon={Film} title="选择一个素材" hint="点击左侧素材卡片查看预览、媒体参数与识别状态。" />
            </div>
          ) : (
            <div className="p-2.5 space-y-2">
              <div className="mui-player" style={{ aspectRatio: "16 / 9", maxHeight: 132 }}>
                {selected.availability_status === "available" ? (
                  <video
                    key={selected.id}
                    src={`muxi-media://${selected.id}`}
                    poster={selected.thumbnail_path ? `muxi-media://thumbnail/${selected.id}` : undefined}
                    controls
                    preload="metadata"
                    style={{ width: "100%", height: "100%", objectFit: "contain" }}
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-1" style={{ color: "var(--color-text-muted)" }}>
                    <AlertTriangle size={20} style={{ color: "var(--color-warning)" }} />
                    <span className="text-[10px]">文件当前不可预览</span>
                  </div>
                )}
              </div>
              <div>
                <div className="text-[12.5px] font-semibold truncate" title={selected.source_path}>当前选中素材</div>
                <div className="text-[10.5px] mt-0.5" style={{ color: "var(--color-text-dim)" }}>
                  {resolution(selected)} · {selected.fps ? `${selected.fps.toFixed(1)} fps` : "帧率未知"} · {formatBytes(selected.file_size_bytes)}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10.5px]">
                {[
                  ["时长", shortTimecode(selected.duration_ms)],
                  ["视频编码", selected.video_codec || "—"],
                  ["音频", selected.has_audio ? (selected.audio_codec || "有音轨") : "无音轨"],
                  ["识别状态", analysisLabel(selected).text],
                  ["待审候选", String(selected.pending_candidates)],
                  ["已批准", String(selected.approved_candidates)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div style={{ color: "var(--color-text-dim)" }}>{label}</div>
                    <div className="truncate" style={{ color: "var(--color-text)" }}>{value}</div>
                  </div>
                ))}
              </div>
              <div
                className="rounded-lg px-2.5 py-1.5 font-mono text-[10px] truncate"
                style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text-dim)" }}
                title={selected.source_path.replace(/[\\/][^\\/]+$/, "") || selected.source_path}
              >
                {selected.source_path.replace(/[\\/][^\\/]+$/, "") || selected.source_path}
              </div>
              <div className="flex gap-1.5">
                <button className="mui-btn flex-1 !py-1.5 !text-[11px]"
                  onClick={() => selected.availability_status === "available" && setPreviewAsset(selected)}
                  disabled={selected.availability_status !== "available"}>
                  <Play size={12} /> 预览
                </button>
                <button className="mui-btn flex-1 !py-1.5 !text-[11px]" onClick={() => handleRecheck(selected.id)}>
                  <RefreshCw size={12} /> 重检
                </button>
                <button className="mui-btn mui-btn-danger !px-2.5 !py-1.5" title="移除引用" aria-label="移除引用"
                  onClick={() => handleRemove(selected.id, fileNameOf(selected.source_path))} data-testid="asset-remove">
                  <Trash2 size={12} />
                </button>
              </div>
              <button className="mui-btn mui-btn-primary w-full !py-1.5 !text-[11px]" onClick={() => {
                sessionStorage.setItem("muxi.analysis.selection", JSON.stringify([selected.id]));
                navigate(`/project/${projectId}/analysis`);
              }} disabled={selected.availability_status !== "available"}>
                <Sparkles size={12} /> 识别这个素材
              </button>
            </div>
          )}
        </Panel>
      </div>

      {selectedIds.size > 0 && (
        <div data-testid="asset-bulk-bar" className="mui-bulk-bar fixed bottom-10 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-4 py-2.5 rounded-xl">
          <span className="text-[12px] font-medium">已选择 {selectedIds.size} 个素材 · 操作仅作用于选中素材</span>
          <button className="mui-btn !px-2.5 !py-1 !text-[10.5px]" onClick={() => setSelectedIds(new Set())}>清除</button>
          <button className="mui-btn mui-btn-danger !px-2.5 !py-1 !text-[10.5px]" onClick={handleRemoveSelected} data-testid="asset-remove-selected">
            <Trash2 size={12} /> 移除引用
          </button>
          <button className="mui-btn mui-btn-primary !px-3 !py-1 !text-[10.5px]" onClick={sendSelectionToAnalysis}>
            <Sparkles size={12} /> 开始识别
          </button>
        </div>
      )}

      {confirm?.kind === "remove-asset" && (
        <ConfirmDialog
          open
          onCancel={closeConfirm}
          onConfirm={() => void confirmRemoveAsset(confirm.assetId)}
          busy={confirmBusy}
          title="移除素材引用"
          confirmLabel="移除素材"
          busyLabel="移除中…"
          description={(
            <>
              确定从项目中移除素材「{confirm.name}」吗？素材引用及其识别记录将被删除，源文件不会被删除。
              该操作无法撤销。
            </>
          )}
        />
      )}

      {confirm?.kind === "remove-selected" && (
        <ConfirmDialog
          open
          onCancel={closeConfirm}
          onConfirm={() => void confirmRemoveSelected()}
          busy={confirmBusy}
          title="批量移除素材引用"
          confirmLabel="移除选中的素材"
          busyLabel="移除中…"
          description={(
            <>
              确定移除选中的 {selectedIds.size} 个素材引用吗？这些素材的识别记录将被一并删除，源文件不会被删除。
              操作仅作用于当前选中的素材。该操作无法撤销。
            </>
          )}
        />
      )}

      {previewAsset && (
        <VideoPreviewModal
          assetId={previewAsset.id}
          title={fileNameOf(previewAsset.source_path)}
          onClose={() => setPreviewAsset(null)}
        />
      )}
    </div>
    </WorkflowStageFrame>
  );
}
