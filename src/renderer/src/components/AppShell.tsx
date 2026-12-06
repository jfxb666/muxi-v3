import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  BarChart3, BookOpen, Boxes, ChevronRight, Download, Film, FolderOpen, HardDrive,
  HelpCircle, Home, Layers, ListChecks, MonitorPlay, Moon, Scissors, Settings, Sparkles, Star, Sun, Workflow, X, Bot,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { assistantMessage, productionStages, STAGE_PAGE_ROUTES, type AssistantOverview } from "../lib/next-step";
import { getArticleById } from "../lib/help-search";
import { pageHelpMap } from "../lib/help-content";
import { countRunningTasks } from "../lib/task-status";
import { Button, Chip, IconButton } from "./ui";
import type { WorkflowMode } from "./WorkflowModeDetail";

const primaryNav = [
  { to: "/", label: "首页", icon: Home },
  { to: "/project/:projectId/workflow", label: "生产工作流", icon: Workflow },
  { to: "/project/:projectId/agent", label: "AI 智能体", icon: Sparkles },
];

const stageNav = [
  { to: "/project/:projectId/assets", label: "素材准备", icon: Film },
  { to: "/project/:projectId/analysis", label: "内容理解", icon: Sparkles },
  { to: "/project/:projectId/story", label: "剧情校正", icon: BookOpen },
  { to: "/project/:projectId/candidates", label: "高光审核", icon: Star },
  { to: "/project/:projectId/composition", label: "组合编排", icon: Layers },
  { to: "/project/:projectId/export", label: "交付导出", icon: Download },
];

const quickNav = [
  { to: "/project/:projectId/workflow", label: "项目准备", icon: FolderOpen },
  { to: "/project/:projectId/analysis", label: "AI 智能选片", icon: Sparkles },
  { to: "/project/:projectId/batches", label: "成片策划", icon: Layers },
  { to: "/project/:projectId/packaging", label: "包装与交付", icon: Download },
];

const QUICK_NAV_BY_PAGE: Record<string, string> = {
  workflow: "workflow",
  assets: "workflow",
  analysis: "analysis",
  story: "analysis",
  candidates: "analysis",
  batches: "batches",
  composition: "batches",
  clips: "batches",
  renders: "batches",
  packaging: "packaging",
  export: "packaging",
  reports: "packaging",
};

const secondaryNav = [
  { to: "/project/:projectId/batches", label: "批量生产", icon: Boxes },
  { to: "/project/:projectId/packaging", label: "模板与片尾", icon: Layers },
  { to: "/project/:projectId/tasks", label: "任务中心", icon: ListChecks },
  { to: "/project/:projectId/reports", label: "批次报告", icon: BarChart3 },
  { to: "/project/:projectId/clips", label: "剪辑片段", icon: Scissors },
  { to: "/project/:projectId/renders", label: "渲染任务", icon: MonitorPlay },
];

interface Overview extends AssistantOverview {
  id: string;
  name: string;
  root_path: string;
  rights_confirmed_at: string | null;
}

function NavItem({
  item,
  projectId,
  activeOverride = false,
}: {
  item: { to: string; label: string; icon: typeof FolderOpen };
  projectId?: string;
  activeOverride?: boolean;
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
      aria-disabled={disabled || undefined}
      title={item.label}
      className={({ isActive }) => `mui-nav-item ${(isActive || activeOverride) && !disabled ? "is-active" : ""} ${disabled ? "is-disabled" : ""}`}
    >
      <item.icon size={16} strokeWidth={1.8} className="flex-shrink-0" />
      <span className="nav-text truncate">{item.label}</span>
    </NavLink>
  );
}

export function AppShell() {
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [projectName, setProjectName] = useState("");
  const [workflowMode, setWorkflowMode] = useState<WorkflowMode>(() => {
    try { return window.localStorage.getItem("muxi:workflow-mode") === "pro" ? "pro" : "quick"; }
    catch { return "quick"; }
  });
  const changeWorkflowMode = (mode: WorkflowMode) => {
    setWorkflowMode(mode);
    try { window.localStorage.setItem("muxi:workflow-mode", mode); } catch { /* preference is optional */ }
  };
  const [themeMode, setThemeMode] = useState<"system" | "light" | "dark">(() => {
    try {
      const saved = window.localStorage.getItem("muxi:theme-mode");
      return saved === "light" || saved === "dark" ? saved : "system";
    } catch { return "system"; }
  });
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  useEffect(() => {
    document.documentElement.dataset.muxiTheme = themeMode;
    document.documentElement.dataset.workflowMode = workflowMode;
    try { window.localStorage.setItem("muxi:workflow-mode", workflowMode); } catch { /* preference is optional */ }
    try { window.localStorage.setItem("muxi:theme-mode", themeMode); } catch { /* preference is optional */ }
  }, [themeMode, workflowMode]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const update = () => setResolvedTheme(media.matches ? "light" : "dark");
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.resolvedTheme = themeMode === "system" ? resolvedTheme : themeMode;
  }, [themeMode, resolvedTheme]);
  const [rootPath, setRootPath] = useState("");
  const [rightsMissing, setRightsMissing] = useState(false);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth <= 1200);
  // 最近一次所在项目：帮助中心在全局路由（/help）下仍能提供项目页面直达入口。
  const [lastProjectId, setLastProjectId] = useState<string | undefined>(undefined);
  const mainRef = useRef<HTMLElement>(null);
  const assistantPanelRef = useRef<HTMLElement>(null);
  const projectId = params.projectId;
  const currentPage = location.pathname.match(/^\/project\/[^/]+\/([^/]+)/)?.[1] || "";
  const activeQuickNavPage = QUICK_NAV_BY_PAGE[currentPage] || "";
  const isWorkflowActive = !!projectId && (
    location.pathname === `/project/${projectId}/workflow`
    || stageNav.some((item) => location.pathname === item.to.replace(":projectId", projectId))
  );

  useEffect(() => {
    if (projectId) setLastProjectId(projectId);
  }, [projectId]);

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
    setProjectName("");
    setRootPath("");
    setRightsMissing(false);
    setOverview(null);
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
  }, [projectId]);

  const message = useMemo(() => assistantMessage(location.pathname, overview), [location.pathname, overview]);

  // B-03：顶栏「任务」入口显示真实进行中任务数（复用 muxi:tasks:list，不新增 IPC）。
  // 口径：queued/running/qa_checking/paused（与主进程 task-service ACTIVE_STATUSES 一致）。
  // 节流 12s；窗口隐藏时暂停；请求防重入；任务中心页面自身 2.5s 刷新时此处停轮询；
  // 失败保留上次真实值并以非侵入方式提示；首次加载未知时不显示 0 冒充真实值。
  const [runningTasks, setRunningTasks] = useState<{ count: number | null; stale: boolean }>({ count: null, stale: false });
  useEffect(() => {
    setRunningTasks({ count: null, stale: false });
    if (!projectId) return;
    let cancelled = false;
    let inFlight = false;
    const fetchCount = async (): Promise<void> => {
      if (inFlight || cancelled) return;
      if (document.visibilityState === "hidden") return;
      if (location.pathname.endsWith("/tasks")) return;
      inFlight = true;
      try {
        const result = (await window.muxi.tasks.list({ projectId, filter: "active", limit: 500 })) as {
          ok: boolean;
          data?: Array<{ status: string; project_id?: string }>;
        };
        if (cancelled) return;
        if (result.ok) {
          const scopedTasks = (result.data || []).filter((task) => !task.project_id || task.project_id === projectId);
          setRunningTasks({ count: countRunningTasks(scopedTasks), stale: false });
        } else {
          setRunningTasks((current) => ({ count: current.count, stale: true }));
        }
      } catch {
        if (!cancelled) setRunningTasks((current) => ({ count: current.count, stale: true }));
      } finally {
        inFlight = false;
      }
    };
    void fetchCount();
    const timer = window.setInterval(() => { void fetchCount(); }, 12000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [projectId, location.pathname]);
  const runningLabel = runningTasks.count !== null && runningTasks.count > 0
    ? `任务 · ${runningTasks.count > 499 ? "500+" : runningTasks.count}`
    : "任务";
  const runningTitle = runningTasks.stale
    ? "最近一次任务状态刷新失败，显示的是上次结果；点击打开任务中心"
    : runningTasks.count === null
      ? "打开任务中心"
      : runningTasks.count > 0
        ? `${runningTasks.count} 个任务进行中（排队 / 渲染 / QA 检查 / 暂停），点击打开任务中心`
        : "当前没有进行中的任务，点击打开任务中心";

  // A-09：小幕助手引用当前页面的上下文帮助文章（单一来源 pageHelpMap，不复制说明内容）。
  const pageHelpArticleId = useMemo(() => {
    const path = location.pathname;
    const projectMatch = path.match(/^\/project\/[^/]+\/([^/]+)/);
    if (projectMatch && pageHelpMap[projectMatch[1]]) return pageHelpMap[projectMatch[1]];
    if (path.startsWith("/settings")) return pageHelpMap.settings;
    if (path.startsWith("/projects") || path === "/") return pageHelpMap.projects;
    return null;
  }, [location.pathname]);
  const pageHelpArticle = pageHelpArticleId ? getArticleById(pageHelpArticleId) : null;

  return (
    <div className="mui-app" data-workflow-mode={workflowMode} data-workspace={location.pathname.endsWith("/agent") ? "agent" : "workflow"}>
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
        <div className="mui-sidebar-brand">
          <div className="mui-logo-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path d="M4 18V6L12 13L20 6V18" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="sidebar-brand-text min-w-0">
            <div className="text-[15px] font-extrabold leading-tight mui-glow-text">MUXI</div>
            <div className="text-[10.5px] mt-0.5 tracking-[0.06em]" style={{ color: "var(--color-text-dim)" }}>让创作更简单</div>
          </div>
        </div>

        <div className="mui-sidebar-section">
          <div className="nav-section">工作空间</div>
          <nav className="space-y-0.5" aria-label="主导航">
            {(workflowMode === "quick" ? primaryNav.filter((item) => item.to === "/") : primaryNav).map((item) => <NavItem key={item.to} item={item} projectId={projectId} activeOverride={item.to.includes("/workflow") && isWorkflowActive} />)}
            <NavLink to="/projects" className={({ isActive }) => `mui-nav-item ${isActive ? "is-active" : ""}`} aria-label="项目管理" title="项目管理"><FolderOpen size={16} strokeWidth={1.8} className="flex-shrink-0" /><span className="nav-text truncate">项目管理</span></NavLink>
            <NavLink to="/agent" className={({ isActive }) => `mui-nav-item ${isActive ? "is-active" : ""}`} aria-label="Agent 工作台" title="Agent 工作台"><Bot size={16} strokeWidth={1.8} className="flex-shrink-0" /><span className="nav-text truncate">Agent 工作台</span></NavLink>
          </nav>
        </div>

        {projectId && (
          <div className="mui-sidebar-section">
            <div className="nav-section">
              {workflowMode === "quick" ? "四步生产流程" : "专业工作台"}
            </div>
            <nav className="space-y-0.5">
              {(workflowMode === "quick" ? quickNav : stageNav).map((item) => (
                <NavItem key={item.to} item={item} projectId={projectId} activeOverride={workflowMode === "quick" && item.to.endsWith(`/${activeQuickNavPage}`)} />
              ))}
            </nav>
          </div>
        )}

        {workflowMode === "pro" && (
          <div className="mui-sidebar-section">
            <div className="nav-section">专业工具</div>
            <nav className="space-y-0.5">
              {secondaryNav.map((item) => <NavItem key={item.to} item={item} projectId={projectId} />)}
            </nav>
          </div>
        )}

        <div className="sidebar-assistant">
          <div className="mui-assistant">
            <div className="mui-avatar">幕</div>
            <div className="mui-bubble min-w-0">
              {overview
                ? "本地已同步，随时继续。"
                : "选定项目后获取下一步建议。"}
            </div>
          </div>
        </div>

        <div className="mui-sidebar-foot space-y-0.5 relative z-10">
          <div className="sidebar-footnote">
            <HardDrive size={12} style={{ color: "var(--color-mint)" }} />
            <span className="truncate">本机运行 · 素材不出本机</span>
          </div>
          <NavLink
            to="/help"
            className={({ isActive }) => `mui-nav-item ${isActive ? "is-active" : ""}`}
            aria-label="帮助中心"
            title="帮助中心"
          >
            <HelpCircle size={16} strokeWidth={1.8} className="flex-shrink-0" />
            <span className="nav-text">帮助中心</span>
          </NavLink>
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
          <div className="mui-topbar-context">
            <span className="mui-topbar-project-icon" aria-hidden="true">
              <FolderOpen size={13} />
            </span>
            <span className="text-[13.5px] font-semibold truncate max-w-[240px]" title={projectName || undefined}>
              {projectName || "MUXI 工作台"}
            </span>
            {rootPath && (
              <span className="mui-topbar-path text-[11px] font-mono truncate max-w-[280px] hidden 2xl:block" style={{ color: "var(--color-text-dim)" }} title={rootPath}>
                {rootPath}
              </span>
            )}
            <span className="mui-topbar-mode">
              <Chip tone="mint">
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--color-mint)" }} />
                {projectId ? "本机工程" : "本机模式"}
              </Chip>
            </span>
            {/* 当前项目生产阶段导航：与项目总览的阶段条共用 productionStages 单一推导；宽屏显示。 */}
            {overview && workflowMode === "pro" && (
              <nav className="mui-topbar-stages items-center gap-1 hidden xl:flex" aria-label="当前项目生产阶段">
                {productionStages(overview).map((stage) => {
                  const pageKey = STAGE_PAGE_ROUTES[stage.key];
                  return (
                    <button
                      key={stage.key}
                      className="mui-chip !text-[10px] !min-h-[24px] cursor-pointer"
                      data-testid={`topbar-stage-${stage.key}`}
                      data-state={stage.state}
                      title={`${stage.label}阶段：${stage.state === "done" ? "已有真实产出" : stage.state === "active" ? "当前待推进" : "尚未开始"}；点击打开对应页面`}
                      onClick={() => navigate(`/project/${projectId}/${pageKey}`)}
                    >
                      {stage.label}
                    </button>
                  );
                })}
              </nav>
            )}
            {rightsMissing && <Chip tone="warning">历史项目未记录素材授权</Chip>}
          </div>

          <div className="mui-topbar-actions ml-auto">
            <button type="button" className="mui-theme-toggle" data-testid="theme-toggle"
              aria-label={themeMode === "light" ? "切换到深色外观" : themeMode === "dark" ? "跟随系统外观" : "切换到浅色外观"}
              title={themeMode === "system" ? "外观：跟随系统" : themeMode === "light" ? "外观：浅色" : "外观：深色"}
              onClick={() => setThemeMode((mode) => mode === "system" ? "light" : mode === "light" ? "dark" : "system")}>
              {themeMode === "light" ? <Sun size={15}/> : <Moon size={15}/>}
              <span>{themeMode === "system" ? "系统" : themeMode === "light" ? "浅色" : "深色"}</span>
            </button>
            <div className="mui-mode-switch" role="group" aria-label="工作模式">
              <button type="button" data-testid="mode-quick" aria-pressed={workflowMode === "quick"}
                className={workflowMode === "quick" ? "is-active" : ""}
                onClick={() => changeWorkflowMode("quick")}>快速生产</button>
              <button type="button" data-testid="mode-pro" aria-pressed={workflowMode === "pro"}
                className={workflowMode === "pro" ? "is-active" : ""}
                onClick={() => changeWorkflowMode("pro")}>专业策划</button>
            </div>
            {projectId && (
              <NavLink
                to={`/project/${projectId}/tasks`}
                className={({ isActive }) => `mui-chip ${isActive ? "mui-chip-primary" : ""}`}
                title={runningTitle}
                data-testid="topbar-running-tasks"
                data-stale={runningTasks.stale ? "true" : undefined}
                style={runningTasks.stale ? { opacity: 0.72 } : undefined}
              >
                <ListChecks size={11} />
                {runningLabel}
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
              <Button variant="default" size="sm" onClick={() => navigate("/projects")}>
                选择项目
              </Button>
            )}
          </div>
        </header>

        <main ref={mainRef} id="mui-main-content" className="mui-content" tabIndex={-1} aria-label="主要内容">
          <Outlet context={{ projectId: lastProjectId, workflowMode }} />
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
          <span className="ml-auto">MUXI v0.3.0 · Local-first</span>
        </footer>
      </div>

      <nav className="mui-mobile-nav" aria-label="主要工作空间">
        {(workflowMode === "quick" ? primaryNav.filter((item) => item.to === "/") : primaryNav).map((item) => (
          <NavItem
            key={`mobile-${item.to}`}
            item={item}
            projectId={projectId}
            activeOverride={item.to.includes("/workflow") && isWorkflowActive}
          />
        ))}
        <NavLink to="/agent" className={({ isActive }) => `mui-nav-item ${isActive ? "is-active" : ""}`} aria-label="Agent 工作台">
          <Bot size={16} strokeWidth={1.8} />
          <span className="nav-text">Agent</span>
        </NavLink>
      </nav>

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
            <div className="mui-assistant-message">
              {message}
            </div>
            <div className="mui-card-flat p-3.5 space-y-2">
              <div className="mui-eyebrow">真实状态</div>
              {[
                ["素材", overview?.asset_count ?? 0],
                ["可用素材", overview?.assets_ready ?? 0],
                ["识别完成", overview?.analyzed_count ?? 0],
                ["待审候选", overview?.pending_candidates ?? 0],
                ["已完成渲染", overview?.completed_renders ?? 0],
                ["导出记录", overview?.export_count ?? 0],
              ].map(([label, value]) => (
                <div key={String(label)} className="flex justify-between gap-3 text-[12px]">
                  <span style={{ color: "var(--color-text-muted)" }}>{label}</span>
                  <span className="font-semibold tabular-nums">{value}</span>
                </div>
              ))}
            </div>
            <div className="mui-card-flat p-2.5 space-y-0.5">
              <div className="mui-eyebrow px-2 pt-1 pb-1">下一步</div>
              <button
                className="mui-assistant-action-row"
                onClick={() => { if (projectId) navigate("/project/" + projectId + "/agent"); setAssistantOpen(false); }}
              >
                <span>进入小幕智能体工作台</span><ChevronRight size={13} />
              </button>
              <button className="mui-assistant-action-row" onClick={() => navigate("/projects")}>
                <span>回到项目总览</span><ChevronRight size={13} />
              </button>
              {projectId && (
                <button className="mui-assistant-action-row" onClick={() => navigate(`/project/${projectId}/tasks`)}>
                  <span>查看任务中心</span><ChevronRight size={13} />
                </button>
              )}
            </div>
            {pageHelpArticle && (
              <div className="mui-card-flat p-2.5 space-y-0.5" data-testid="assistant-related-help">
                <div className="mui-eyebrow px-2 pt-1 pb-1">当前页面相关帮助</div>
                <button
                  className="mui-assistant-action-row"
                  data-testid="assistant-open-help"
                  onClick={() => { navigate(`/help/${pageHelpArticle.id}`); setAssistantOpen(false); }}
                >
                  <span className="min-w-0 truncate">{pageHelpArticle.title}</span><ChevronRight size={13} className="flex-shrink-0" />
                </button>
                <button className="mui-assistant-action-row" onClick={() => { navigate("/help"); setAssistantOpen(false); }}>
                  <span>打开帮助中心</span><ChevronRight size={13} />
                </button>
              </div>
            )}
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--color-text-dim)" }}>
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
