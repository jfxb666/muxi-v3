import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Bot, FolderOpen, Layers3, Plus, Sparkles, Workflow,
  Clock3, HardDrive, RefreshCw,
} from "lucide-react";
import { Button, Chip, EmptyState, ErrorBanner, Skeleton } from "../components/ui";

interface Project {
  id: string;
  name: string;
  root_path: string;
  rights_confirmed_at: string | null;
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
type IpcResult<T> = { ok: boolean; data?: T; error?: string };

export function HomePage() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[]>([]);
  const [overviews, setOverviews] = useState<ProjectOverview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [overviewUnavailable, setOverviewUnavailable] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      setOverviewUnavailable(false);
      try {
        const [projectResult, overviewResult] = await Promise.all([
          window.muxi.projects.list() as Promise<IpcResult<Project[]>>,
          window.muxi.projects.overviews() as Promise<IpcResult<ProjectOverview[]>>,
        ]);
        if (cancelled) return;
        if (!projectResult.ok) throw new Error(projectResult.error || "读取项目列表失败");
        setProjects(projectResult.data || []);
        setOverviews(overviewResult.ok ? overviewResult.data || [] : []);
        setOverviewUnavailable(!overviewResult.ok);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "首页数据加载失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [refreshKey]);

  const recentProjects = useMemo(() => {
    const overviewById = new Map<string, ProjectOverview>(overviews.map((item) => [item.id, item] as const));
    return [...projects]
      .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))
      .slice(0, 4)
      .map((project) => ({ project, overview: overviewById.get(project.id) || null }));
  }, [projects, overviews]);

  const focus = recentProjects[0] || null;
  const focusOverview = focus?.overview;
  const focusNext = !focusOverview ? "打开项目查看进度"
    : focusOverview.asset_count === 0 ? "先整理项目素材"
    : focusOverview.analyzed_count === 0 ? "开始内容识别"
    : focusOverview.pending_candidates > 0 ? "审核待确认的高光"
    : focusOverview.approved_candidates === 0 ? "完成高光审核"
    : focusOverview.completed_renders === 0 ? "进入组合编排"
    : focusOverview.export_count === 0 ? "检查成片并导出"
    : "继续生产或查看交付记录";

  return (
    <div className="mui-home-page mx-auto w-full max-w-[1440px] space-y-6">
      <section className="mui-home-hero relative overflow-hidden rounded-2xl border border-slate-700/70 bg-gradient-to-br from-slate-900 via-[#12233d] to-[#18365a] p-6 md:p-8">
        <div className="pointer-events-none absolute -right-12 -top-24 h-72 w-72 rounded-full bg-sky-400/10 blur-3xl" />
        <div className="relative grid gap-8 lg:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.65fr)] lg:items-end">
          <div className="max-w-3xl space-y-4">
            <div className="flex items-center gap-2 text-sm font-medium text-sky-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              本机创作工作台
            </div>
            <h1 className="text-3xl font-semibold tracking-tight text-white md:text-4xl">让每一条创作链路，都清晰可控。</h1>
            <p className="max-w-2xl text-sm leading-7 text-slate-300">
              从素材准备到成片交付，在工作流中稳步推进；需要帮助时，随时切换到 AI 智能体，让计划、执行与确认过程透明可见。
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button variant="primary" icon={FolderOpen} onClick={() => navigate(focus ? `/project/${focus.project.id}/workflow` : "/projects")}>
                {focus ? "继续最近项目" : "选择或创建项目"}
              </Button>
              <Button variant="default" icon={Plus} onClick={() => navigate("/projects")}>项目管理</Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-white/10 bg-white/[0.06] p-4">
              <Workflow size={18} className="mb-3 text-sky-300" />
              <div className="text-sm font-semibold text-white">生产工作流</div>
              <div className="mt-1 text-xs leading-5 text-slate-300">五阶段生产、审核与交付</div>
              <button className="mt-3 min-h-11 text-left text-xs font-medium text-sky-300 hover:text-white" onClick={() => navigate(focus ? `/project/${focus.project.id}/workflow` : "/projects")}>进入工作流</button>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.06] p-4">
              <Bot size={18} className="mb-3 text-cyan-300" />
              <div className="text-sm font-semibold text-white">AI 智能体</div>
              <div className="mt-1 text-xs leading-5 text-slate-300">理解目标、制定计划、执行工具</div>
              <button className="mt-3 min-h-11 text-left text-xs font-medium text-cyan-300 hover:text-white" onClick={() => navigate(focus ? `/project/${focus.project.id}/agent` : "/projects")}>与小幕协作</button>
            </div>
          </div>
        </div>
      </section>

      {error && <ErrorBanner>{error}</ErrorBanner>}
      {overviewUnavailable && !loading && <div className="rounded-lg border border-amber-800/60 bg-amber-950/20 px-4 py-3 text-xs text-amber-200">项目列表已加载，但项目统计暂时不可用。请刷新重试；当前不会将未知统计显示为 0。</div>}

      <section className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(280px,0.7fr)]">
        <div className="mui-home-panel rounded-xl border border-slate-700/70 bg-slate-900/70 p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h2 className="mt-1 text-lg font-semibold text-slate-100">继续上次创作</h2>
              <p className="mt-1 text-xs text-slate-400">项目列表与统计分别读取；统计不可用时不会用零值代替。</p>
            </div>
            <div className="flex items-center gap-2">
              {focus && <Chip tone="mint">最近更新</Chip>}
              <Button size="sm" variant="ghost" icon={RefreshCw} disabled={loading} onClick={() => setRefreshKey((value) => value + 1)}>刷新</Button>
            </div>
          </div>
          {loading ? (
            <div className="space-y-3"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-10 w-full" /></div>
          ) : focus ? (
            <div className="rounded-lg border border-slate-700 bg-slate-950/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-base font-semibold text-white">{focus.project.name}</div>
                  <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-400"><HardDrive size={12} />本机项目 · 数据来自本地项目记录</div>
                </div>
                <Chip tone={focusOverview && ["available", "empty"].includes(focusOverview.root_status) ? "mint" : "warning"}>
                  {!focusOverview ? "统计暂不可用" : ["available", "empty"].includes(focusOverview.root_status) ? "目录可用" : "需要检查目录"}
                </Chip>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["素材", focusOverview?.asset_count ?? "—"],
                  ["已识别", focusOverview?.analyzed_count ?? "—"],
                  ["待审核", focusOverview?.pending_candidates ?? "—"],
                  ["已导出", focusOverview?.export_count ?? "—"],
                ].map(([label, value]) => <div key={label} className="rounded-lg bg-white/[0.04] px-3 py-2"><div className="text-[11px] text-slate-400">{label}</div><div className="mt-1 text-lg font-semibold tabular-nums text-slate-100">{value}</div></div>)}
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-slate-300"><Clock3 size={13} className="text-sky-300" />建议下一步：{focusNext}</div>
                <Button variant="primary" size="sm" onClick={() => navigate(`/project/${focus.project.id}/workflow`)}>继续项目</Button>
              </div>
            </div>
          ) : (
            <EmptyState icon={FolderOpen} title="还没有项目" hint="创建一个项目并选择素材目录，MUXI 会在本机建立项目记录。" action={<Button variant="primary" icon={Plus} onClick={() => navigate("/projects")}>创建第一个项目</Button>} />
          )}
        </div>

        <div className="rounded-xl border border-slate-700/70 bg-slate-900/70 p-5">
          <h2 className="mt-1 text-lg font-semibold text-slate-100">两种工作方式，一个项目上下文</h2>
          <div className="mt-4 space-y-3">
            <button className="group flex w-full items-start gap-3 rounded-lg border border-slate-700 bg-slate-950/40 p-3 text-left hover:border-sky-500/60" onClick={() => navigate(focus ? `/project/${focus.project.id}/workflow` : "/projects")}>
              <Layers3 size={18} className="mt-0.5 text-sky-300" />
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-slate-100">确定性生产</span><span className="mt-1 block text-xs leading-5 text-slate-400">按阶段推进，关键节点由你审核和确认。</span></span>
            </button>
            <button className="group flex w-full items-start gap-3 rounded-lg border border-slate-700 bg-slate-950/40 p-3 text-left hover:border-cyan-500/60" onClick={() => navigate(focus ? `/project/${focus.project.id}/agent` : "/projects")}>
              <Sparkles size={18} className="mt-0.5 text-cyan-300" />
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-slate-100">智能协作</span><span className="mt-1 block text-xs leading-5 text-slate-400">让小幕理解目标、展示计划，并在授权边界内执行。</span></span>
            </button>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div><h2 className="mt-1 text-lg font-semibold text-slate-100">最近项目</h2></div>
          <button className="min-h-11 text-xs text-sky-300 hover:text-white" onClick={() => navigate("/projects")}>管理全部项目</button>
        </div>
        {loading ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">{[0,1,2,3].map((item) => <Skeleton key={item} className="h-28 rounded-xl" />)}</div>
          : recentProjects.length > 0 ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {recentProjects.map(({ project, overview }) => <button key={project.id} className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-4 text-left transition hover:-translate-y-0.5 hover:border-sky-500/60 hover:bg-slate-900" onClick={() => navigate(`/project/${project.id}/workflow`)}>
              <div className="flex items-center justify-between gap-2"><FolderOpen size={16} className="text-sky-300" /></div>
              <div className="mt-3 truncate text-sm font-semibold text-slate-100">{project.name}</div>
              <div className="mt-1 text-xs text-slate-400">{overview ? `${overview.asset_count} 个素材 · ${overview.export_count} 次导出` : "项目统计暂不可用"}</div>
            </button>)}
          </div> : null}
      </section>
      <div className="border-t border-slate-800 pt-4 text-xs text-slate-500">本地优先。项目数据来自本机数据库；首页不会自动启动任务。</div>
    </div>
  );
}
