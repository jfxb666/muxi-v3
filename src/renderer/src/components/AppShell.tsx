import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  BarChart3, Boxes, ChevronRight, Download, Film, FolderOpen, HardDrive,
  Layers, ListChecks, MonitorPlay, Scissors, Settings, Sparkles, Star, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Chip, IconButton } from "./ui";

const primaryNav = [
  { to: "/projects", label: "项目总览", icon: FolderOpen },
  { to: "/project/:projectId/assets", label: "素材管理", icon: Film },
  { to: "/project/:projectId/analysis", label: "AI 识别", icon: Sparkles },
  { to: "/project/:projectId/candidates", label: "高光审核", icon: Star },
  { to: "/project/:projectId/composition", label: "组合编排", icon: Layers },
  { to: "/project/:projectId/export", label: "导出成片", icon: Download },
];

const secondaryNav = [
  { to: "/project/:projectId/batches", label: "批量生产", icon: Boxes },
  { to: "/project/:projectId/tasks", label: "任务中心", icon: ListChecks },
  { to: "/project/:projectId/reports", label: "批次报告", icon: BarChart3 },
  { to: "/project/:projectId/clips", label: "剪辑片段", icon: Scissors },
  { to: "/project/:projectId/renders", label: "渲染任务", icon: MonitorPlay },
];

interface Overview {
  id: string;
  name: string;
  root_path: string;
  rights_confirmed_at: string | null;
  asset_count: number;
  assets_ready: number;
  analyzed_count: number;
  pending_candidates: number;
  approved_candidates: number;
  completed_renders: number;
  export_count: number;
  last_export_at: string | null;
}

function NavItem({
  item,
  projectId,
}: {
  item: { to: string; label: string; icon: typeof FolderOpen };
  projectId?: string;
}) {
  const to = item.to.replace(":projectId", projectId || "_");
  const needsProject = item.to.includes(":projectId");
  const disabled = needsProject && !projectId;
  return (
    <NavLink
      to={disabled ? "/projects" : to}
      onClick={(event) => {
        if (disabled) event.preventDefault();
      }}
      aria-label={item.label}
      title={item.label}
      className={({ isActive }) => `mui-nav-item ${isActive && !disabled ? "is-active" : ""} ${disabled ? "is-disabled" : ""}`}
    >
      <item.icon size={16} strokeWidth={1.8} className="flex-shrink-0" />
      <span className="nav-text truncate">{item.label}</span>
    </NavLink>
  );
}

function assistantMessage(route: string, overview: Overview | null): string {
  if (!overview) return "先选择一个项目，我会根据本机数据库告诉你下一步。";
  if (overview.asset_count === 0) return "素材库还是空的。到素材管理扫描项目目录，我会把视频逐个登记好。";
  if (overview.analyzed_count === 0) return "素材已就位，下一步去 AI 识别。先跑场景切分和本地 ASR，再决定是否调用云端模型。";
  if (overview.pending_candidates > 0) return `有 ${overview.pending_candidates} 个候选待审核，建议逐条核对时间码和证据。`;
  if (overview.approved_candidates === 0) return "还没有通过的候选。完成审核后才能进入组合编排。";
  if (overview.completed_renders === 0) return "审核已通过。到组合编排保存并校验方案，然后渲染成片。";
  if (overview.export_count === 0) return "渲染完成，还差 QA 与人工批准。确认后到导出成片完成交付。";
  if (route.includes("/export")) return `已完成 ${overview.export_count} 次导出，最近一次在 ${overview.last_export_at?.slice(0, 16) || "本机记录中"}。`;
  return "这条生产链已经跑通。可以继续生产下一批，或回到总览检查任务状态。";
}

export function AppShell() {
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [projectName, setProjectName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [rightsMissing, setRightsMissing] = useState(false);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth <= 1200);
  const mainRef = useRef<HTMLElement>(null);
  const assistantPanelRef = useRef<HTMLElement>(null);
  const projectId = params.projectId;

  useEffect(() => {
    const updateViewport = () => setIsNarrow(window.innerWidth <= 1200);
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  useEffect(() => {
    if (!assistantOpen) return;
    const panel = assistantPanelRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const getFocusable = () => Array.from(panel?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])
      .filter((element) => element.getClientRects().length > 0);
    const frame = isNarrow ? window.requestAnimationFrame(() => panel?.focus()) : 0;

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setAssistantOpen(false);
        return;
      }
      if (!isNarrow || event.key !== "Tab" || !panel) return;

      const focusable = getFocusable();
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKey);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", handleKey);
      if (isNarrow && previousFocus?.isConnected) previousFocus.focus();
    };
  }, [assistantOpen, isNarrow]);

  useEffect(() => {
    if (!projectId) {
      setProjectName("");
      setRootPath("");
      setRightsMissing(false);
      setOverview(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const result = (await window.muxi.projects.get({ projectId })) as {
        ok: boolean;
        data?: { name: string; root_path: string; rights_confirmed_at: string | null };
      };
      if (cancelled) return;
      if (result.ok && result.data) {
        setProjectName(result.data.name);
        setRootPath(result.data.root_path);
        setRightsMissing(!result.data.rights_confirmed_at);
      } else {
        setProjectName("项目加载失败");
        setRootPath("");
        setRightsMissing(false);
      }
    })();
    void (async () => {
      const result = (await window.muxi.projects.overviews()) as { ok: boolean; data?: Overview[] };
      if (cancelled) return;
      setOverview(result.ok ? result.data?.find((row) => row.id === projectId) || null : null);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, location.pathname]);

  const message = useMemo(() => assistantMessage(location.pathname, overview), [location.pathname, overview]);

  return (
    <div className="mui-app">
      <a
        className="mui-skip-link"
        href="#mui-main-content"
        onClick={(event) => {
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        跳到主要内容
      </a>
      <aside className="mui-sidebar">
        <div className="px-4 pt-5 pb-4 flex items-center gap-3">
          <div className="mui-logo-mark flex-shrink-0" />
          <div className="sidebar-brand-text min-w-0">
            <div className="text-[16px] font-extrabold tracking-[0.16em] mui-glow-text">MUXI</div>
            <div className="text-[10px] tracking-[0.12em]" style={{ color: "var(--color-text-dim)" }}>让创作更简单</div>
          </div>
        </div>

        <div className="mui-sidebar-section px-3 pb-1">
          <div className="nav-section mui-eyebrow px-2 mb-1.5">制作流程</div>
          <nav className="space-y-0.5">
            {primaryNav.map((item) => <NavItem key={item.to} item={item} projectId={projectId} />)}
          </nav>
        </div>

        <div className="mui-sidebar-section px-3 py-2">
          <div className="nav-section mui-eyebrow px-2 mb-1.5">生产工具</div>
          <nav className="space-y-0.5">
            {secondaryNav.map((item) => <NavItem key={item.to} item={item} projectId={projectId} />)}
          </nav>
        </div>

        <div className="sidebar-assistant px-3 mt-auto mb-2">
          <div className="mui-assistant">
            <div className="mui-avatar">幕</div>
            <div className="mui-bubble min-w-0">
              {overview
                ? "本地状态已同步，随时可以继续。"
                : "选好项目后，我会把下一步告诉你。"}
            </div>
          </div>
        </div>

        <div className="mui-sidebar-section px-3 pb-3 space-y-1 relative z-10">
          <div className="sidebar-footnote rounded-lg px-2.5 py-2 text-[10px] flex items-center gap-1.5"
            style={{ background: "rgba(23,23,53,0.65)", border: "1px solid rgba(55,49,95,0.6)", color: "var(--color-text-dim)" }}>
            <HardDrive size={11} style={{ color: "var(--color-mint)" }} />
            本机运行 · 素材不出本机
          </div>
          <NavLink
            to="/settings"
            className={({ isActive }) => `mui-nav-item ${isActive ? "is-active" : ""}`}
          >
            <Settings size={16} strokeWidth={1.8} className="flex-shrink-0" />
            <span className="nav-text">设置</span>
          </NavLink>
        </div>
      </aside>

      <div className="mui-main">
        <header className="mui-topbar">
          <div className="mui-topbar-context flex items-center gap-2 min-w-0">
            <FolderOpen size={14} style={{ color: "var(--color-primary)" }} />
            <span className="text-[13px] font-semibold truncate max-w-[240px]" title={projectName || undefined}>
              {projectName || "项目总览"}
            </span>
            {rootPath && (
              <span className="mui-topbar-path text-[10px] truncate max-w-[300px] hidden 2xl:block" style={{ color: "var(--color-text-dim)" }} title={rootPath}>
                {rootPath}
              </span>
            )}
            <span className="mui-topbar-mode">
              <Chip tone="mint">
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--color-mint)" }} />
                {projectId ? "本机工程" : "本机模式"}
              </Chip>
            </span>
            {rightsMissing && <Chip tone="warning">历史项目未记录素材授权</Chip>}
          </div>

          <div className="mui-topbar-actions ml-auto">
            {projectId && (
              <NavLink
                to={`/project/${projectId}/tasks`}
                className={({ isActive }) => `mui-chip ${isActive ? "mui-chip-primary" : ""}`}
                title="打开任务中心"
              >
                <ListChecks size={11} />
                任务
              </NavLink>
            )}
            <Button
              variant="ghost"
              size="sm"
              icon={Sparkles}
              onClick={() => setAssistantOpen((value) => !value)}
              title="打开小幕助手"
              aria-expanded={assistantOpen}
              aria-controls="muxi-assistant-panel"
            >
              小幕
            </Button>
            {!projectId && (
              <Button variant="primary" size="sm" onClick={() => navigate("/projects")}>
                选择项目
              </Button>
            )}
          </div>
        </header>

        <main ref={mainRef} id="mui-main-content" className="mui-content" tabIndex={-1} aria-label="主要内容">
          <Outlet />
        </main>

        <footer className="mui-statusbar">
          <span className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--color-mint)" }} />
            本地存储
          </span>
          {overview && (
            <span className="mui-status-secondary">
              <span>素材 {overview.asset_count}</span>
              <span>已识别 {overview.analyzed_count}</span>
              <span>待审 {overview.pending_candidates}</span>
              <span className="mui-status-secondary-optional">已批准 {overview.approved_candidates}</span>
              <span className="mui-status-secondary-optional">导出 {overview.export_count}</span>
            </span>
          )}
          <span className="ml-auto">MUXI v0.1.3 · Local-first</span>
        </footer>
      </div>

      {assistantOpen && (
        <>
          <button
            type="button"
            className="mui-assistant-backdrop"
            aria-label="关闭小幕助手"
            onClick={() => setAssistantOpen(false)}
          />
          <aside
            ref={assistantPanelRef}
            id="muxi-assistant-panel"
            className="mui-assistant-panel"
            role={isNarrow ? "dialog" : "complementary"}
            aria-modal={isNarrow ? true : undefined}
            aria-labelledby="muxi-assistant-title"
            tabIndex={isNarrow ? -1 : undefined}
          >
          <div className="mui-assistant-head">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="mui-avatar">幕</div>
              <div className="min-w-0">
                <div id="muxi-assistant-title" className="text-[12.5px] font-semibold">小幕 · 创作助手</div>
                <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>读取本地真实状态</div>
              </div>
            </div>
            <IconButton label="关闭助手" size="sm" onClick={() => setAssistantOpen(false)}>
              <X size={15} />
            </IconButton>
          </div>
          <div className="mui-assistant-content space-y-3">
            <div className="mui-bubble" style={{ background: "rgba(163,91,255,0.12)", border: "1px solid rgba(163,91,255,0.22)" }}>
              {message}
            </div>
            <div className="mui-card-flat p-3 space-y-2">
              <div className="mui-eyebrow">真实状态</div>
              {[
                ["素材", overview?.asset_count ?? 0],
                ["可用素材", overview?.assets_ready ?? 0],
                ["识别完成", overview?.analyzed_count ?? 0],
                ["待审候选", overview?.pending_candidates ?? 0],
                ["已完成渲染", overview?.completed_renders ?? 0],
                ["导出记录", overview?.export_count ?? 0],
              ].map(([label, value]) => (
                <div key={String(label)} className="flex justify-between gap-3">
                  <span style={{ color: "var(--color-text-muted)" }}>{label}</span>
                  <span className="font-semibold">{value}</span>
                </div>
              ))}
            </div>
            <div className="mui-card-flat p-3 space-y-1.5" style={{ color: "var(--color-text-muted)" }}>
              <div className="mui-eyebrow">下一步</div>
              <button className="flex items-center justify-between w-full text-left" onClick={() => navigate("/projects")}>
                <span>回到项目总览</span><ChevronRight size={12} />
              </button>
              {projectId && (
                <button className="flex items-center justify-between w-full text-left" onClick={() => navigate(`/project/${projectId}/tasks`)}>
                  <span>查看任务中心</span><ChevronRight size={12} />
                </button>
              )}
            </div>
            <p className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
              小幕只读取本地数据库与任务状态，不会自动上传素材或产生云端费用。
            </p>
          </div>
          </aside>
        </>
      )}

      {!assistantOpen && (
        <Button
          className="mui-assistant-fab"
          icon={Sparkles}
          iconAfter={ChevronRight}
          onClick={() => setAssistantOpen(true)}
          aria-expanded={assistantOpen}
          aria-controls="muxi-assistant-panel"
        >
          小幕
        </Button>
      )}
    </div>
  );
}
