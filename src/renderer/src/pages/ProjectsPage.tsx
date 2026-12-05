import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle, ArrowUpRight, CheckCircle2, Clock3, FolderOpen, Loader2,
  Pencil, Plus, RefreshCw, Settings, Sparkles, Star, Trash2, Upload, XCircle,
} from "lucide-react";
import { OnboardingWizard } from "../components/OnboardingWizard";
import { FirstRunGuide } from "../components/FirstRunGuide";
import { assistantMessage, nextStepAction, productionStages } from "../lib/next-step";
import {
  Chip, ConfirmDialog, Dialog, EmptyState, ErrorBanner, Field, PageHeader, Panel, ProgressBar, Skeleton,
  StatCard, formatBytes, cx, fileNameOf,
} from "../components/ui";

import type { RelocationPlanInput } from "../../../preload/project-contracts";
interface Project {
  id: string;
  name: string;
  root_path: string;
  rights_confirmed_at: string | null;
  rights_scope: string;
  created_at: string;
  updated_at: string;
}

interface ProjectOverview extends Project {
  asset_count: number;
  assets_ready: number;
  analyzed_count: number;
  pending_candidates: number;
  approved_candidates: number;
  completed_renders: number;
  export_count: number;
  last_export_at: string | null;
  root_status: "available" | "empty" | "missing" | "not_directory" | "unreadable";
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };

interface SystemHealth {
  appVersion: string;
  ffmpeg: { available: boolean; version: string | null };
  ffprobe: { available: boolean; version: string | null };
  whisper: { available: boolean; version: string | null };
}

interface ScanRun {
  id: string;
  status: string;
  discovered_count: number;
  processed_count: number;
  imported_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  error_message: string | null;
}

interface ProjectVisual {
  thumbnailAssetId: string | null;
  assetCount: number;
  sizeBytes: number;
  lastModified: string | null;
}

const ONBOARDING_KEY = "muxi.onboarding.completed";

function scanChip(scan: ScanRun | null | undefined) {
  if (!scan) return { tone: "neutral" as const, label: "等待扫描", icon: Clock3 };
  if (scan.status === "queued" || scan.status === "running") {
    return { tone: "primary" as const, label: scan.status === "queued" ? "扫描排队" : "正在扫描", icon: Loader2 };
  }
  if (scan.status === "failed") return { tone: "danger" as const, label: "扫描失败", icon: AlertTriangle };
  if (scan.status === "cancelled") return { tone: "warning" as const, label: "扫描已取消", icon: AlertTriangle };
  if (scan.failed_count > 0 || scan.status === "completed_with_errors") {
    return { tone: "warning" as const, label: "扫描完成 · 有失败项", icon: AlertTriangle };
  }
  return { tone: "mint" as const, label: "扫描完成", icon: CheckCircle2 };
}

function rootStatusChip(status: ProjectOverview["root_status"] | undefined) {
  if (!status || status === "available") return null;
  if (status === "empty") return { tone: "warning" as const, label: "目录为空", icon: FolderOpen };
  if (status === "not_directory") return { tone: "danger" as const, label: "路径不是目录", icon: AlertTriangle };
  if (status === "unreadable") return { tone: "danger" as const, label: "目录不可读", icon: AlertTriangle };
  return { tone: "danger" as const, label: "目录已失效", icon: AlertTriangle };
}

export function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [overviews, setOverviews] = useState<ProjectOverview[]>([]);
  const [visuals, setVisuals] = useState<Record<string, ProjectVisual>>({});
  const [scans, setScans] = useState<Record<string, ScanRun | null>>({});
  const [loaded, setLoaded] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [rightsScope, setRightsScope] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [environmentItems, setEnvironmentItems] = useState<Array<{ id: string; label: string; level: "required" | "optional"; available: boolean; detail: string | null; guidance: string | null }> | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [creatingSample, setCreatingSample] = useState(false);
  const [relinkingId, setRelinkingId] = useState<string | null>(null);
  const [rescanningId, setRescanningId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; current: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [onboardingDone, setOnboardingDone] = useState(() => {
    try { return localStorage.getItem(ONBOARDING_KEY) === "1"; }
    catch { return false; }
  });
  const navigate = useNavigate();

  const load = useCallback(async () => {
    const [projectsRes, overviewRes] = await Promise.all([
      window.muxi.projects.list() as Promise<IpcResult>,
      window.muxi.projects.overviews() as Promise<IpcResult>,
    ]);
    if (!projectsRes.ok) {
      setError(projectsRes.error || "加载项目失败");
      setLoaded(true);
      return;
    }
    const rows = (projectsRes.data as Project[]) || [];
    setProjects(rows);
    setOverviews(overviewRes.ok ? (overviewRes.data as ProjectOverview[]) || [] : []);

    const scanEntries = await Promise.all(rows.map(async (project) => {
      const result = (await window.muxi.scan.latest({ projectId: project.id })) as IpcResult;
      return [project.id, result.ok ? (result.data as ScanRun | null) : null] as const;
    }));
    setScans(Object.fromEntries(scanEntries));

    const visualEntries = await Promise.all(rows.map(async (project) => {
      const result = (await window.muxi.assets.list({ projectId: project.id })) as IpcResult;
      const assets = result.ok
        ? ((result.data as Array<{
            id: string; thumbnail_path: string | null; file_size_bytes: number | null;
            updated_at?: string | null; source_path: string;
          }>) || [])
        : [];
      const withThumb = assets.find((asset) => asset.thumbnail_path);
      const totalSize = assets.reduce((sum, asset) => sum + (asset.file_size_bytes || 0), 0);
      return [project.id, {
        thumbnailAssetId: withThumb?.id || null,
        assetCount: assets.length,
        sizeBytes: totalSize,
        lastModified: withThumb?.updated_at || null,
      }] as const;
    }));
    setVisuals(Object.fromEntries(visualEntries));
    setLoaded(true);
  }, []);

  const loadHealth = useCallback(async () => {
    setCheckingHealth(true);
    const [healthResult, environmentResult] = await Promise.all([
      window.muxi.system.health() as Promise<IpcResult>,
      window.muxi.system.environmentCheck() as Promise<IpcResult>,
    ]);
    setCheckingHealth(false);
    if (healthResult.ok) setHealth(healthResult.data as SystemHealth);
    else setError(healthResult.error || "系统检查失败");
    if (environmentResult.ok) {
      const report = environmentResult.data as { items?: Array<{ id: string; label: string; level: "required" | "optional"; available: boolean; detail: string | null; guidance: string | null }> };
      setEnvironmentItems(report.items ?? []);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadHealth();
  }, [load, loadHealth]);

  useEffect(() => {
    if (!Object.values(scans).some((scan) => scan && ["queued", "running"].includes(scan.status))) return;
    const timer = setInterval(() => { void load(); }, 1800);
    return () => clearInterval(timer);
  }, [scans, load]);

  const totals = useMemo(() => ({
    assets: overviews.reduce((sum, project) => sum + project.asset_count, 0),
    analyzed: overviews.reduce((sum, project) => sum + project.analyzed_count, 0),
    pending: overviews.reduce((sum, project) => sum + project.pending_candidates, 0),
    exports: overviews.reduce((sum, project) => sum + project.export_count, 0),
  }), [overviews]);

  // 下一步行动卡聚焦最近更新的项目（真实 updated_at），异常状态优先于普通下一步。
  const focusOverview = useMemo(() => {
    if (overviews.length === 0) return null;
    return [...overviews].sort((left, right) =>
      String(right.updated_at || "").localeCompare(String(left.updated_at || ""))
    )[0];
  }, [overviews]);
  const focusProject = focusOverview ? projects.find((project) => project.id === focusOverview.id) || null : null;
  const focusScan = focusOverview ? scans[focusOverview.id] ?? null : null;
  const focusRootBroken = !!focusOverview && ["missing", "not_directory", "unreadable"].includes(focusOverview.root_status);
  const focusRootEmpty = focusOverview?.root_status === "empty";
  const focusScanFailed = focusScan?.status === "failed";
  const focusNextStep = nextStepAction(focusOverview);

  const handleCreate = async () => {
    setError(null);
    if (!name.trim()) { setError("请填写项目名称"); return; }
    if (!rootPath) { setError("请选择工作目录"); return; }
    if (!rightsConfirmed) { setError("请确认素材授权声明"); return; }
    const result = (await window.muxi.projects.create({
      name: name.trim(),
      rootPath,
      rightsConfirmed: true,
      rightsScope: rightsScope.trim() || undefined,
    })) as IpcResult;
    if (!result.ok) {
      setError(result.error || "创建失败");
      return;
    }
    const created = result.data as Project;
    setShowCreate(false);
    setName("");
    setRootPath("");
    setRightsConfirmed(false);
    setRightsScope("");
    void load();
    if (created?.id) navigate(`/project/${created.id}/assets`);
  };

  interface RelocationPreview {
    projectId: string;
    projectName: string;
    newRoot: string;
    plan: RelocationPlanInput;
    relocatable: number;
    outsideRoot: number;
  }

  // B-05：删除项目改为共享 ConfirmDialog 确认（原 window.confirm）。取消无副作用。
  // WP-08：重定位素材路径同样走应用内确认，不用 window.confirm。
  const [confirm, setConfirm] = useState<
    | { kind: "delete-project"; id: string; name: string }
    | { kind: "relocate-assets"; preview: RelocationPreview }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const requestDeleteProject = (projectId: string, projectName: string) => {
    setError(null);
    setNotice(null);
    setConfirm({ kind: "delete-project", id: projectId, name: projectName });
    setConfirmBusy(false);
  };

  const closeConfirm = () => {
    if (confirmBusy) return;
    setConfirm(null);
  };

  const confirmDeleteProject = async () => {
    if (!confirm || confirm.kind !== "delete-project" || confirmBusy) return;
    setConfirmBusy(true);
    const result = (await window.muxi.projects.delete({ projectId: confirm.id })) as IpcResult;
    setConfirmBusy(false);
    setConfirm(null);
    if (result.ok) void load();
    else setError(result.error || "删除失败");
  };

  const handleDelete = (projectId: string, projectName: string) => {
    requestDeleteProject(projectId, projectName);
  };

  const confirmRelocateAssets = async () => {
    if (!confirm || confirm.kind !== "relocate-assets" || confirmBusy) return;
    const { preview } = confirm;
    setConfirmBusy(true);
    const result = (await window.muxi.projects.applyRelocation({
      projectId: preview.projectId,
      plan: preview.plan,
      confirmation: "确认迁移素材路径",
    })) as IpcResult;
    setConfirmBusy(false);
    setConfirm(null);
    if (!result.ok) {
      setError(result.error || "迁移素材路径失败");
      return;
    }
    const outcome = result.data as { updated?: number; missingAfterMove?: number; skippedConflicts?: number };
    setNotice(
      `已迁移 ${outcome.updated ?? 0} 条素材路径；` +
      `${outcome.missingAfterMove ? `${outcome.missingAfterMove} 条在新目录中未找到文件，已标记为缺失。` : ""}` +
      `${outcome.skippedConflicts ? `${outcome.skippedConflicts} 条因目标重复被跳过。` : ""}`
    );
    void load();
  };

  const openRename = (project: Project) => {
    setError(null);
    setNotice(null);
    setRenaming({ id: project.id, current: project.name });
    setRenameValue(project.name);
    setRenameError(null);
    setRenameSaving(false);
  };

  const closeRename = () => {
    if (renameSaving) return;
    setRenaming(null);
    setRenameValue("");
    setRenameError(null);
  };

  const submitRename = async () => {
    if (!renaming || renameSaving) return;
    const newName = renameValue.trim();
    if (!newName) {
      setRenameError("项目名称不能为空");
      return;
    }
    setRenameSaving(true);
    setRenameError(null);
    const result = (await window.muxi.projects.rename({ projectId: renaming.id, newName })) as IpcResult;
    setRenameSaving(false);
    if (!result.ok) {
      // IPC 失败时保留用户输入，展示真实错误。
      setRenameError(result.error || "重命名失败");
      return;
    }
    const renamed = result.data as Project | null;
    const renamedName = renamed?.name || newName;
    setRenaming(null);
    setRenameValue("");
    setNotice(`项目已重命名为「${renamedName}」。名称只更新本机工程记录，不会重命名磁盘上的工作目录。`);
    void load();
  };

  // 重命名弹窗打开后聚焦输入框并全选，便于直接输入替换；晚于 Dialog 的面板聚焦执行。
  const renameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!renaming) return;
    const timer = window.setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [renaming]);

  const selectDirectory = async () => {
    const result = (await window.muxi.dialog.selectDirectory()) as IpcResult;
    if (result.ok && result.data) setRootPath(result.data as string);
  };

  const openExistingProject = async () => {
    setError(null);
    setNotice(null);
    const result = (await window.muxi.dialog.selectDirectory()) as IpcResult;
    if (!result.ok || !result.data) return;
    const selected = String(result.data).replace(/[\\/]+$/, "").toLowerCase();
    const match = projects.find((project) => project.root_path.replace(/[\\/]+$/, "").toLowerCase() === selected);
    if (match) {
      navigate(`/project/${match.id}/assets`);
      return;
    }
    setNotice("这个目录还没有关联项目。可以点击「新建项目」，把该目录设为项目工作目录。");
  };

  const handleRelinkRoot = async (project: Project) => {
    setError(null);
    setNotice(null);
    setRelinkingId(project.id);
    const picked = (await window.muxi.dialog.selectDirectory()) as IpcResult;
    if (!picked.ok) {
      setRelinkingId(null);
      setError(picked.error || "选择目录失败");
      return;
    }
    if (!picked.data) {
      setRelinkingId(null);
      return;
    }
    const selectedRoot = String(picked.data);
    const result = (await window.muxi.projects.relinkRoot({
      projectId: project.id,
      rootPath: selectedRoot,
    })) as IpcResult;
    setRelinkingId(null);
    if (!result.ok) {
      setError(result.error || "更新工作目录失败");
      return;
    }
    const status = (result.data as { rootStatus?: ProjectOverview["root_status"] } | undefined)?.rootStatus;
    const statusText = status === "available"
      ? "目录可用"
      : status === "empty"
        ? "目录为空"
        : "目录状态已刷新";
    setNotice(`「${project.name}」工作目录已更新为 ${selectedRoot}（${statusText}）。原有素材记录已保留。`);

    // WP-08：换机/移动目录后，素材仍指向旧绝对路径。预览迁移并让用户显式确认，
    // 避免静默改写历史路径（那会破坏可追溯性）。
    const previewResult = (await window.muxi.projects.planRelocation({
      projectId: project.id,
      rootPath: selectedRoot,
    })) as IpcResult;
    if (previewResult.ok) {
      const plan = previewResult.data as {
        entries: Array<{ status: "relocatable" | "outside_root" | "no_relative_path" }>;
      };
      const relocatable = plan.entries.filter((entry) => entry.status === "relocatable").length;
      if (relocatable > 0) {
        setConfirm({
          kind: "relocate-assets",
          preview: {
            projectId: project.id,
            projectName: project.name,
            newRoot: selectedRoot,
            // plan 的形状由 applyRelocation 的入参契约确定，主进程 zod 会再校验一遍（§25.159）。
            plan: previewResult.data as RelocationPlanInput,
            relocatable,
            outsideRoot: plan.entries.filter((entry) => entry.status === "outside_root").length,
          },
        });
        setConfirmBusy(false);
      }
    }
    void load();
  };

  const handleRescan = async (projectId: string) => {
    setError(null);
    setNotice(null);
    setRescanningId(projectId);
    const result = (await window.muxi.scan.start({
      projectId,
      mode: "incremental",
    })) as IpcResult;
    setRescanningId(null);
    if (!result.ok) {
      setError(result.error || "启动重新扫描失败");
      return;
    }
    setNotice("已启动重新扫描；完成后会核对现有素材文件，不会删除历史记录。");
    void load();
  };

  const handleCreateSample = async () => {
    setCreatingSample(true);
    setError(null);
    const result = (await window.muxi.projects.createSample()) as IpcResult;
    setCreatingSample(false);
    if (!result.ok) {
      setError(result.error || "创建样例项目失败");
      return;
    }
    const project = (result.data as { project?: { id: string } } | undefined)?.project;
    if (project?.id) navigate(`/project/${project.id}/assets`);
    else void load();
  };

  const toolsReady = !!health && health.ffmpeg.available && health.ffprobe.available;

  const finishOnboarding = (action: "sample" | "project" | "skip") => {
    try { localStorage.setItem(ONBOARDING_KEY, "1"); }
    catch { /* onboarding still advances for this session */ }
    try { sessionStorage.removeItem("muxi.onboarding.step"); }
    catch { /* session preference is optional */ }
    setOnboardingDone(true);
    if (action === "project") setShowCreate(true);
    if (action === "sample") void handleCreateSample();
  };

  const showOnboarding = loaded && projects.length === 0 && !onboardingDone;
  const showFirstRun = loaded && projects.length === 0 && onboardingDone;

  return (
    <div className="mui-page">
      <PageHeader
        helpArticleId="muxi-overview"
        eyebrow="MUXI 创作工作台"
        icon={FolderOpen}
        title="项目总览"
        subtitle="本地优先的短剧生产链：扫描素材、识别高光、编排方案，再把成片交付到本机。"
        actions={(
          <button className="mui-btn mui-btn-primary" onClick={() => setShowCreate(true)}>
            <Plus size={14} /> 新建项目
          </button>
        )}
      />

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="troubleshooting-ffmpeg">{error}</ErrorBanner>}
      {notice && (
        <div className="mb-4 rounded-lg px-3.5 py-2.5 text-[11.5px]"
          style={{ background: "var(--notice-bg-warning)", border: "1px solid var(--notice-border-warning)", color: "#f3cf9b" }}>
          {notice}
        </div>
      )}

      <section className="mui-hero mb-4">
        <div className="mui-hero-copy relative z-10 max-w-[62%]">
          <div className="mui-eyebrow mb-2">你好，我是小幕</div>
          <h2 className="text-[24px] font-bold leading-tight">今天也要一起创作精彩的短剧吗？</h2>
          <p className="mt-2 max-w-[520px]">
            我不会替你伪造进度或数据。所有素材、候选、渲染与导出状态，都来自这台电脑上的真实工程。
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-4">
            <button className="mui-btn mui-btn-primary !px-4 !py-2" onClick={() => setShowCreate(true)}>
              <Plus size={15} /> 开始创作
            </button>
            <button className="mui-btn mui-btn-ghost !px-3.5 !py-2" onClick={openExistingProject}>
              <FolderOpen size={14} /> 打开项目目录
            </button>
            {projects.length === 0 && onboardingDone && (
              <button className="mui-btn !px-3.5 !py-2" onClick={handleCreateSample} disabled={creatingSample}>
                <Sparkles size={14} /> {creatingSample ? "生成样例中…" : "创建样例项目"}
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 mt-4 text-[10px]" style={{ color: "var(--color-text-dim)" }}>
            <span className="flex items-center gap-1"><CheckCircle2 size={11} style={{ color: "var(--color-mint)" }} /> 本机处理</span>
            <span className="flex items-center gap-1"><CheckCircle2 size={11} style={{ color: "var(--color-mint)" }} /> 不上传原始素材</span>
            <span className="flex items-center gap-1"><CheckCircle2 size={11} style={{ color: "var(--color-mint)" }} /> 可恢复任务</span>
          </div>
        </div>
        <div className="mui-hero-orb" />
        <div className="absolute right-6 top-5 rounded-2xl px-3 py-2 text-[11px] hidden xl:block"
          style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)", color: "var(--color-text-muted)" }}>
          素材不出本机 · 云端仅发必要文本
        </div>
      </section>

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
        <StatCard label="项目" value={projects.length} note="本机工程记录" icon={FolderOpen} />
        <StatCard label="素材" value={totals.assets} note={`${overviews.reduce((sum, p) => sum + p.assets_ready, 0)} 个可用`} icon={Upload} tone="mint" />
        <StatCard label="识别完成" value={totals.analyzed} note={`待审核候选 ${totals.pending}`} icon={Sparkles} />
        <StatCard label="导出记录" value={totals.exports} note="已完成并通过校验" icon={Star} tone="mint" />
      </div>

      {loaded && projects.length > 0 && focusOverview && (
        <>
          {/* 首次制作引导：只在项目状态正常时显示；异常场景由下方行动卡的修复动作优先。 */}
          {!focusRootBroken && !focusRootEmpty && !focusScanFailed && (
            <FirstRunGuide
              key={focusOverview.id}
              projectId={focusOverview.id}
              overview={focusOverview}
            />
          )}
          <div className="mui-card-flat mb-4 px-4 py-3 flex flex-wrap items-center gap-3" data-testid="next-step-card" title={`建议下一步 · ${focusOverview.name}`}>
          <div className="min-w-0 flex-1">
            <div className="mui-eyebrow mb-1">建议下一步 · 最近更新的项目</div>
            {focusRootBroken ? (
              <div className="text-[12.5px] leading-relaxed" style={{ color: "var(--color-error)" }}>
                该项目的工作目录当前无法访问。请重新选择目录，原有素材记录会保留。
              </div>
            ) : focusRootEmpty ? (
              <div className="text-[12.5px] leading-relaxed" style={{ color: "var(--color-warning)" }}>
                该项目的工作目录为空。把视频放入目录后重新扫描，或重新选择目录。
              </div>
            ) : focusScanFailed ? (
              <div className="text-[12.5px] leading-relaxed" style={{ color: "var(--color-warning)" }}>
                该项目上次扫描失败{focusScan?.error_message ? `：${focusScan.error_message}` : ""}。可重新扫描；已入库素材不受影响。
              </div>
            ) : (
              <div className="text-[12.5px] leading-relaxed">{assistantMessage("/projects", focusOverview)}</div>
            )}
            {!focusOverview.rights_confirmed_at && (
              <div className="text-[10px] mt-1" style={{ color: "var(--color-warning)" }}>
                该项目未记录素材授权声明；删除前请自行确认素材权利。
              </div>
            )}
          </div>
          {focusRootBroken ? (
            <button
              className="mui-btn mui-btn-primary flex-shrink-0"
              data-testid="next-step-fix-root"
              disabled={relinkingId === focusOverview.id}
              onClick={() => focusProject && void handleRelinkRoot(focusProject)}
            >
              {relinkingId === focusOverview.id ? <><Loader2 size={13} className="animate-spin" /> 选择中…</> : <><FolderOpen size={13} /> 重新选择目录</>}
            </button>
          ) : (focusRootEmpty || focusScanFailed) ? (
            <button
              className="mui-btn mui-btn-primary flex-shrink-0"
              data-testid="next-step-rescan"
              disabled={rescanningId === focusOverview.id}
              onClick={() => void handleRescan(focusOverview.id)}
            >
              {rescanningId === focusOverview.id ? <><Loader2 size={13} className="animate-spin" /> 启动中…</> : <><RefreshCw size={13} /> 重新扫描</>}
            </button>
          ) : focusNextStep ? (
            <button
              className="mui-btn mui-btn-primary flex-shrink-0"
              data-testid="next-step-jump"
              onClick={() => navigate(`/project/${focusOverview.id}/${focusNextStep.route}`)}
            >
              {focusNextStep.label} <ArrowUpRight size={13} />
            </button>
          ) : null}
          </div>
        </>
      )}

      {showOnboarding && (
        <div className="mb-4">
          <OnboardingWizard
            health={health}
            environmentItems={environmentItems}
            checkingHealth={checkingHealth}
            toolsReady={toolsReady}
            creatingSample={creatingSample}
            onRecheck={loadHealth}
            onOpenSettings={() => navigate("/settings")}
            onFinish={finishOnboarding}
          />
        </div>
      )}

      {!loaded ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3" aria-busy="true" aria-label="正在读取本机项目">
          {[0, 1].map((index) => (
            <Panel key={index} className="overflow-hidden">
              <Skeleton className="h-[104px] rounded-none" />
              <div className="p-4 space-y-3">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-2.5 w-5/6" />
                <div className="grid grid-cols-4 gap-2 pt-2">
                  {[0, 1, 2, 3].map((cell) => <Skeleton key={cell} className="h-8" />)}
                </div>
              </div>
            </Panel>
          ))}
        </div>
      ) : showFirstRun ? (
        <Panel padded className="max-w-2xl mx-auto">
          <div className="flex items-center gap-2 mb-1">
            <Sparkles size={17} style={{ color: "var(--color-primary)" }} />
            <h2 className="text-[15px] font-semibold">首次启动</h2>
          </div>
          <p className="text-[11.5px] mb-4" style={{ color: "var(--color-text-muted)" }}>
            先确认本地媒体工具，再创建项目。AI Provider 可以稍后配置，手工剪辑不依赖云端模型。
          </p>
          <div className="grid grid-cols-2 gap-2 mb-4">
            {[
              { label: "FFmpeg", ok: !!health?.ffmpeg.available, value: health?.ffmpeg.version || "未找到" },
              { label: "FFprobe", ok: !!health?.ffprobe.available, value: health?.ffprobe.version || "未找到" },
              { label: "本地 ASR（Whisper）", ok: !!health?.whisper.available, value: health?.whisper.available ? "可用" : "未安装（可选）" },
              { label: "AI Provider", ok: true, value: "可选" },
            ].map((item) => (
              <div key={item.label} className="mui-card-flat px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-[11.5px] flex items-center gap-1.5">
                  {item.ok
                    ? <CheckCircle2 size={13} style={{ color: "var(--color-mint)" }} />
                    : <XCircle size={13} style={{ color: "var(--color-error)" }} />}
                  {item.label}
                </span>
                <span className="text-[10px] truncate" style={{ color: "var(--color-text-muted)" }}>
                  {checkingHealth ? "检测中…" : item.value}
                </span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="mui-btn mui-btn-primary" onClick={() => setShowCreate(true)}
              disabled={!!health && (!health.ffmpeg.available || !health.ffprobe.available)}>
              <Plus size={14} /> 创建第一个项目
            </button>
            <button className="mui-btn" onClick={handleCreateSample}
              disabled={creatingSample || (!!health && (!health.ffmpeg.available || !health.ffprobe.available))}>
              <Sparkles size={14} /> {creatingSample ? "生成样例中…" : "创建样例项目"}
            </button>
            <button className="mui-btn" onClick={() => void loadHealth()} disabled={checkingHealth}>
              <RefreshCw size={13} /> 重新检测
            </button>
            <button className="mui-btn" onClick={() => navigate("/settings")}>
              <Settings size={13} /> 配置 AI
            </button>
            <button className="mui-btn" data-testid="reopen-onboarding" onClick={() => setOnboardingDone(false)}>
              <Sparkles size={13} /> 重新打开向导
            </button>
          </div>
        </Panel>
      ) : showOnboarding ? null : (
        <div>
          <div className="flex items-end justify-between mb-3">
            <div>
              <div className="mui-eyebrow">最近项目</div>
              <div className="text-[13px] font-semibold mt-1">继续你的短剧制作</div>
            </div>
            <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
              数据来自本机 SQLite · {projects.length} 个项目
            </div>
          </div>

          {projects.length === 0 ? (
            <EmptyState
              icon={FolderOpen}
              title="还没有项目"
              hint="选择一个包含短剧视频的目录，MUXI 会自动扫描并建立素材库。"
              action={<button className="mui-btn mui-btn-primary" onClick={() => setShowCreate(true)}><Plus size={14} /> 新建项目</button>}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {projects.map((project) => {
                const overview = overviews.find((row) => row.id === project.id);
                const visual = visuals[project.id];
                const scan = scans[project.id];
                const chip = scanChip(scan);
                const rootChip = rootStatusChip(overview?.root_status);
                const displayChip = rootChip ?? chip;
                const progress = scan && scan.discovered_count > 0
                  ? Math.min(100, Math.round((scan.processed_count / scan.discovered_count) * 100))
                  : scan?.status === "completed" || scan?.status === "completed_with_errors" ? 100 : 0;
                const ChipIcon = displayChip.icon;
                return (
                  <article
                    key={project.id}
                    data-testid="project-card"
                    className="mui-project-card"
                    role="button"
                    tabIndex={0}
                    aria-label={`打开项目 ${project.name}`}
                    onClick={() => navigate(`/project/${project.id}/assets`)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        navigate(`/project/${project.id}/assets`);
                      }
                    }}
                  >
                    <div className="mui-project-cover">
                      {visual?.thumbnailAssetId ? (
                        <img src={`muxi-media://thumbnail/${visual.thumbnailAssetId}`} alt={project.name} />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center" style={{ color: "rgba(196,204,214,0.35)" }}>
                          <FolderOpen size={32} strokeWidth={1.3} />
                        </div>
                      )}
                      <div className="absolute left-3 top-3 z-10">
                        <Chip tone={displayChip.tone}>
                          <ChipIcon size={10} className={scan?.status === "running" ? "animate-spin" : undefined} />
                          {displayChip.label}
                        </Chip>
                      </div>
                      <div className="absolute right-3 top-3 z-10 text-[10px] px-2 py-0.5 rounded-full"
                        style={{ background: "rgba(20,17,12,0.65)", color: "var(--color-text-muted)" }}>
                        {overview?.asset_count ?? 0} 素材
                      </div>
                    </div>
                    <div className="p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-[13.5px] font-semibold truncate" title={project.name}>{project.name}</h3>
                          <div className="text-[10px] truncate mt-0.5" style={{ color: "var(--color-text-dim)" }} title={project.root_path}>
                            {project.root_path}
                          </div>
                          {overview?.root_status === "empty" && (
                            <div className="text-[9.5px] mt-1" style={{ color: "var(--color-warning)" }}>
                              工作目录为空。可重新选择目录，或加入视频后重新扫描。
                            </div>
                          )}
                          {overview && ["missing", "not_directory", "unreadable"].includes(overview.root_status) && (
                            <div className="text-[9.5px] mt-1" style={{ color: "var(--color-error)" }}>
                              工作目录不可用。可重新选择目录，原有素材记录会保留。
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          <button
                            className="mui-icon-btn !w-7 !h-7"
                            data-testid="project-rename"
                            title="重命名项目"
                            aria-label="重命名项目"
                            onClick={(event) => {
                              event.stopPropagation();
                              openRename(project);
                            }}
                          >
                            <Pencil size={13} style={{ color: "var(--color-text-muted)" }} />
                          </button>
                          <button
                            className="mui-icon-btn !w-7 !h-7 flex-shrink-0"
                            data-testid="project-delete"
                            title="删除项目"
                            aria-label="删除项目"
                            onClick={(event) => {
                              event.stopPropagation();
                              handleDelete(project.id, project.name);
                            }}
                          >
                            <Trash2 size={13} style={{ color: "var(--color-error)" }} />
                          </button>
                        </div>
                      </div>

                      {overview && (
                        <div className="mt-2.5" data-testid="project-stage-bar">
                          <div className="flex items-center gap-1 flex-wrap">
                            {productionStages(overview).map((stage) => (
                              <span key={stage.key} className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] flex-shrink-0"
                                style={{
                                  color: stage.state === "done" ? "var(--color-mint)"
                                    : stage.state === "active" ? "var(--color-primary-soft)"
                                    : "var(--color-text-dim)",
                                  border: `1px solid ${stage.state === "done" ? "rgba(163,194,85,0.3)"
                                    : stage.state === "active" ? "var(--color-border)"
                                    : "var(--color-border)"}`,
                                  background: stage.state === "active" ? "rgba(169,182,196,0.08)" : "var(--glass-bg-soft)",
                                }}
                                title={stage.state === "done" ? `${stage.label}阶段已有真实产出`
                                  : stage.state === "active" ? `${stage.label}阶段待推进`
                                  : `${stage.label}阶段尚未开始`}
                              >
                                <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{
                                  background: stage.state === "done" ? "var(--color-mint)"
                                    : stage.state === "active" ? "var(--color-primary)"
                                    : "rgba(94,100,114,0.8)",
                                  boxShadow: stage.state === "active" ? "0 0 8px rgba(169,182,196,0.55)" : undefined,
                                }} />
                                {stage.label}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-4 gap-1.5 mt-3">
                        {[
                          ["已识别", overview?.analyzed_count ?? 0],
                          ["待审", overview?.pending_candidates ?? 0],
                          ["渲染", overview?.completed_renders ?? 0],
                          ["导出", overview?.export_count ?? 0],
                        ].map(([label, value]) => (
                          <div key={String(label)} className="rounded-md px-1.5 py-1 text-center"
                            style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
                            <div className="text-[12px] font-semibold">{value}</div>
                            <div className="text-[9px]" style={{ color: "var(--color-text-dim)" }}>{label}</div>
                          </div>
                        ))}
                      </div>

                      {scan && ["queued", "running"].includes(scan.status) && (
                        <div className="mt-2.5">
                          <div className="flex justify-between text-[9.5px] mb-1" style={{ color: "var(--color-text-muted)" }}>
                            <span>扫描 {scan.processed_count}/{scan.discovered_count}</span>
                            <span>{progress}%</span>
                          </div>
                          <ProgressBar value={progress} ariaLabel="项目扫描进度" />
                        </div>
                      )}

                      {overview && overview.root_status !== "available" && (
                        <div className="flex flex-wrap gap-1.5 mt-2.5" onClick={(event) => event.stopPropagation()}>
                          <button
                            data-testid="project-relink-root"
                            className="mui-btn mui-btn-primary !px-2 !py-1 !text-[10px]"
                            disabled={relinkingId === project.id}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleRelinkRoot(project);
                            }}
                          >
                            {relinkingId === project.id
                              ? <><Loader2 size={10} className="animate-spin" /> 选择中…</>
                              : <><FolderOpen size={10} /> 重新选择目录</>}
                          </button>
                          <button
                            data-testid="project-rescan"
                            className="mui-btn !px-2 !py-1 !text-[10px]"
                            disabled={!["available", "empty"].includes(overview.root_status)
                              || rescanningId === project.id
                              || relinkingId === project.id}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleRescan(project.id);
                            }}
                          >
                            {rescanningId === project.id
                              ? <><Loader2 size={10} className="animate-spin" /> 启动中…</>
                              : <><RefreshCw size={10} /> 重新扫描</>}
                          </button>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 mt-2.5">
                        <div className="text-[10px] flex items-center gap-2 min-w-0" style={{ color: "var(--color-text-dim)" }}>
                          {visual ? <span>{formatBytes(visual.sizeBytes)}</span> : null}
                          {project.rights_confirmed_at
                            ? <span style={{ color: "var(--color-mint)" }}>授权已记录</span>
                            : <span style={{ color: "var(--color-warning)" }}>未记录授权</span>}
                        </div>
                        <span className="text-[10px] flex items-center gap-1" style={{ color: "var(--color-primary-soft)" }}>
                          打开 <ArrowUpRight size={11} />
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showCreate && (
        <Dialog
          open
          onClose={() => setShowCreate(false)}
          title="新建项目"
          meta="创建工程"
          width={660}
        >
          <div className="p-1 space-y-3.5">
            {health && (!health.ffmpeg.available || !health.ffprobe.available) && (
              <div className="rounded-lg px-3 py-2 text-[11px]"
                style={{ background: "var(--notice-bg-warning)", border: "1px solid var(--notice-border-warning)", color: "#f3cf9b" }}>
                媒体工具未就绪。请安装 FFmpeg / FFprobe，或通过 MUXI_FFMPEG_PATH / MUXI_FFPROBE_PATH 指定路径。
              </div>
            )}
            <Field label="项目名称">
              <input
                data-testid="project-name"
                className="mui-input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：夜色短剧"
              />
            </Field>
            <Field label="工作目录" hint="创建后会自动递归扫描该目录中的视频，源文件不会被复制或移动。">
              <div className="flex gap-2">
                <input
                  data-testid="project-root"
                  className="mui-input flex-1"
                  value={rootPath}
                  readOnly
                  placeholder="选择本地目录"
                />
                <button data-testid="project-browse" className="mui-btn flex-shrink-0" onClick={selectDirectory}>
                  <FolderOpen size={14} /> 浏览
                </button>
              </div>
            </Field>
            <div className="rounded-xl p-3 space-y-2.5"
              style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}>
              <label className="flex items-start gap-2 text-[11px] cursor-pointer" style={{ color: "var(--color-text-muted)" }}>
                <input
                  data-testid="project-rights"
                  type="checkbox"
                  className="mt-0.5"
                  checked={rightsConfirmed}
                  onChange={(event) => setRightsConfirmed(event.target.checked)}
                />
                <span>我确认拥有该项目素材的版权，或已获得必要的剪辑、改编和发布授权。该声明会记录确认时间，但不替代正式法律授权文件。</span>
              </label>
              <input
                className="mui-input"
                value={rightsScope}
                onChange={(event) => setRightsScope(event.target.value)}
                placeholder="授权范围 / 来源备注（可选）"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button className="mui-btn mui-btn-ghost" onClick={() => setShowCreate(false)}>取消</button>
              <button
                data-testid="project-create-submit"
                className="mui-btn mui-btn-primary"
                onClick={handleCreate}
                disabled={!rightsConfirmed || (!!health && (!health.ffmpeg.available || !health.ffprobe.available))}
              >
                创建并扫描
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {confirm?.kind === "relocate-assets" && (
        <ConfirmDialog
          open
          onCancel={closeConfirm}
          onConfirm={() => void confirmRelocateAssets()}
          busy={confirmBusy}
          title="迁移素材路径"
          tone="primary"
          confirmLabel="确认迁移素材路径"
          busyLabel="迁移中…"
          description={(
            <>
              检测到「{confirm.preview.projectName}」有 <b>{confirm.preview.relocatable}</b> 条素材位于原工作目录内，
              可映射到新目录 <code>{confirm.preview.newRoot}</code>。
              {confirm.preview.outsideRoot > 0 && <>另有 {confirm.preview.outsideRoot} 条素材位于原目录之外，将保持原路径不变。</>}
              <br /><br />
              迁移会更新素材引用路径；在新目录中不存在的文件会被如实标记为缺失，不会伪造可用状态。
              目录外的素材与历史记录不会被删除。取消则保留原路径。
            </>
          )}
        />
      )}
      {confirm?.kind === "delete-project" && (
        <ConfirmDialog
          open
          onCancel={closeConfirm}
          onConfirm={() => void confirmDeleteProject()}
          busy={confirmBusy}
          title="删除项目"
          confirmLabel="删除项目"
          busyLabel="删除中…"
          description={(
            <>
              确定删除项目「{confirm.name}」吗？项目下的素材引用和片段将一并删除（不会删除源文件）。
              该操作无法撤销。
            </>
          )}
        />
      )}

      {renaming && (
        <Dialog
          open
          onClose={closeRename}
          title="重命名项目"
          meta={renaming.current}
          width={520}
        >
          <div className="space-y-3.5">
            {renameError && <ErrorBanner onClose={() => setRenameError(null)} helpArticleId="muxi-overview">{renameError}</ErrorBanner>}
            <Field label="项目名称" hint="仅修改本机工程记录中的显示名称，不会重命名磁盘上的工作目录。">
              <input
                ref={renameInputRef}
                data-testid="project-rename-input"
                className="mui-input"
                value={renameValue}
                maxLength={200}
                onChange={(event) => setRenameValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submitRename();
                  }
                }}
                placeholder="输入新的项目名称"
              />
            </Field>
            <div className="flex justify-end gap-2 pt-1">
              <button
                data-testid="project-rename-cancel"
                className="mui-btn mui-btn-ghost"
                onClick={closeRename}
                disabled={renameSaving}
              >
                取消
              </button>
              <button
                data-testid="project-rename-submit"
                className="mui-btn mui-btn-primary"
                onClick={() => void submitRename()}
                disabled={renameSaving || !renameValue.trim()}
              >
                {renameSaving ? <><Loader2 size={13} className="animate-spin" /> 保存中…</> : "保存"}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
