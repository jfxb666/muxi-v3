import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowUpRight, Bot, CheckCircle2, Clock3, Film, FolderOpen, HardDrive,
  Layers3, Plus, RefreshCw, Sparkles, Workflow,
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

const pipeline = ["素材准备", "内容理解", "高光审核", "组合编排", "交付导出"];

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

  const openWorkflow = () => navigate(focus ? `/project/${focus.project.id}/workflow` : "/projects");
  const openAgent = () => navigate(focus ? `/project/${focus.project.id}/agent` : "/projects");

  return (
    <div className="mui-home-page">
      <section className="mui-home-hero" aria-labelledby="home-hero-title">
        <div className="mui-home-hero-grain" aria-hidden="true" />
        <div className="mui-home-hero-grid">
          <div className="mui-home-hero-copy">
            <div className="mui-home-kicker">
              <span className="mui-home-kicker-mark"><Film size={13} /></span>
              <span>MUXI</span>
              <span className="mui-home-kicker-divider" />
              <span>LOCAL FILM STUDIO</span>
              <span className="mui-home-live"><i /> 本机创作环境</span>
            </div>
            <h1 id="home-hero-title">
              把创作流程，
              <span>变成可控的作品。</span>
            </h1>
            <p className="mui-home-hero-description">
              从素材准备到成片交付，把每一步放进清晰的生产链路。
              让 AI 负责理解与执行，让你始终掌握审核、决策和最终交付。
            </p>
            <div className="mui-home-hero-actions">
              <Button variant="primary" icon={focus ? Workflow : FolderOpen} onClick={openWorkflow}>
                {focus ? "继续最近项目" : "选择或创建项目"}
              </Button>
              <Button variant="default" icon={Plus} onClick={() => navigate("/projects")}>项目管理</Button>
            </div>
            <div className="mui-home-hero-assurance">
              <span><HardDrive size={13} /> 素材留在本机</span>
              <span className="mui-home-assurance-dot" />
              <span><CheckCircle2 size={13} /> 关键节点由你确认</span>
            </div>
          </div>

          <div className="mui-home-console" aria-label="本机工作室概览">
            <div className="mui-home-console-head">
              <div className="mui-home-window-dots" aria-hidden="true"><i /><i /><i /></div>
              <span>STUDIO / OVERVIEW</span>
              <span className="mui-home-console-live"><i /> LIVE</span>
            </div>
            <div className="mui-home-console-focus">
              <div className="mui-home-console-label">PROJECT IN FOCUS</div>
              <div className="mui-home-console-project">
                <div className="mui-home-project-emblem"><Film size={20} /></div>
                <div className="mui-home-console-project-copy">
                  <strong>{focus?.project.name || (loading ? "正在读取项目…" : "等待选择项目")}</strong>
                  <span>{focus ? "最近更新 · 本机项目" : "创建项目，开始你的第一条创作链路"}</span>
                </div>
                <button type="button" className="mui-home-console-open" onClick={openWorkflow} aria-label="打开当前项目工作流">
                  <ArrowUpRight size={17} />
                </button>
              </div>
            </div>
            <div className="mui-home-console-stats">
              <div><span>PROJECTS</span><strong>{loading ? "—" : projects.length}</strong><small>项目</small></div>
              <div><span>ASSETS</span><strong>{focusOverview?.asset_count ?? "—"}</strong><small>当前项目素材</small></div>
              <div><span>ANALYZED</span><strong>{focusOverview?.analyzed_count ?? "—"}</strong><small>已完成识别</small></div>
              <div><span>DELIVERIES</span><strong>{focusOverview?.export_count ?? "—"}</strong><small>导出记录</small></div>
            </div>
            <div className="mui-home-console-pipeline">
              <div className="mui-home-console-pipeline-head">
                <span>PRODUCTION PIPELINE</span>
                <span>05 STAGES</span>
              </div>
              <div className="mui-home-pipeline-track" aria-label="五阶段生产链">
                {pipeline.map((label, index) => (
                  <div className="mui-home-pipeline-step" key={label}>
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    <i />
                    <small>{label}</small>
                  </div>
                ))}
              </div>
            </div>
            <div className="mui-home-console-foot">
              <span>LOCAL-FIRST WORKSPACE</span>
              <span>DESIGNED FOR CREATION</span>
            </div>
          </div>
        </div>
        <div className="mui-home-hero-index" aria-hidden="true">01 / 05</div>
      </section>

      {error && <ErrorBanner>{error}</ErrorBanner>}
      {overviewUnavailable && !loading && (
        <div className="mui-home-warning">
          项目列表已加载，但项目统计暂时不可用。请刷新重试；当前不会将未知统计显示为 0。
        </div>
      )}

      <section className="mui-home-main-grid">
        <div className="mui-home-panel mui-home-focus-panel">
          <div className="mui-home-section-head">
            <div>
              <div className="mui-home-eyebrow">PICK UP WHERE YOU LEFT OFF</div>
              <h2>继续上次创作</h2>
              <p>回到最近的项目，接着推进下一步。</p>
            </div>
            <div className="mui-home-section-actions">
              {focus && <Chip tone="mint">最近更新</Chip>}
              <Button size="sm" variant="ghost" icon={RefreshCw} disabled={loading} onClick={() => setRefreshKey((value) => value + 1)}>刷新</Button>
            </div>
          </div>

          {loading ? (
            <div className="mui-home-focus-loading"><Skeleton className="h-7 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-16 w-full" /></div>
          ) : focus ? (
            <div className="mui-home-featured-project">
              <div className="mui-home-featured-topline">
                <div className="mui-home-featured-mark"><Film size={22} /></div>
                <div className="mui-home-featured-name">
                  <strong>{focus.project.name}</strong>
                  <span><HardDrive size={12} /> 本机项目 · 数据来自本地项目记录</span>
                </div>
                <Chip tone={focusOverview && ["available", "empty"].includes(focusOverview.root_status) ? "mint" : "warning"}>
                  {!focusOverview ? "统计暂不可用" : ["available", "empty"].includes(focusOverview.root_status) ? "目录可用" : "需要检查目录"}
                </Chip>
              </div>
              <div className="mui-home-featured-metrics">
                {[
                  ["素材", focusOverview?.asset_count ?? "—"],
                  ["已识别", focusOverview?.analyzed_count ?? "—"],
                  ["待审核", focusOverview?.pending_candidates ?? "—"],
                  ["已导出", focusOverview?.export_count ?? "—"],
                ].map(([label, value]) => (
                  <div className="mui-home-featured-metric" key={label}>
                    <span>{label}</span><strong>{value}</strong>
                  </div>
                ))}
              </div>
              <div className="mui-home-next-step">
                <div className="mui-home-next-icon"><Clock3 size={15} /></div>
                <div><span>建议下一步</span><strong>{focusNext}</strong></div>
                <Button variant="primary" size="sm" icon={ArrowUpRight} onClick={openWorkflow}>进入工作流</Button>
              </div>
            </div>
          ) : (
            <EmptyState icon={FolderOpen} title="还没有项目" hint="创建一个项目并选择素材目录，MUXI 会在本机建立项目记录。" action={<Button variant="primary" icon={Plus} onClick={() => navigate("/projects")}>创建第一个项目</Button>} />
          )}
        </div>

        <div className="mui-home-engines">
          <button className="mui-home-engine mui-home-engine-workflow" onClick={openWorkflow}>
            <span className="mui-home-engine-icon"><Layers3 size={19} /></span>
            <span className="mui-home-engine-copy">
              <small>01 / STRUCTURED PRODUCTION</small>
              <strong>生产工作流</strong>
              <span>按阶段推进，审核节点清晰可追溯。</span>
            </span>
            <ArrowUpRight size={17} className="mui-home-engine-arrow" />
          </button>
          <button className="mui-home-engine mui-home-engine-agent" onClick={openAgent}>
            <span className="mui-home-engine-icon"><Sparkles size={19} /></span>
            <span className="mui-home-engine-copy">
              <small>02 / AI COLLABORATION</small>
              <strong>AI 智能体 · 小幕</strong>
              <span>理解目标、制定计划，在授权边界内执行。</span>
            </span>
            <ArrowUpRight size={17} className="mui-home-engine-arrow" />
          </button>
          <div className="mui-home-engine-note">
            <Bot size={14} />
            <span>双引擎共用同一项目上下文，执行状态保持透明。</span>
          </div>
        </div>
      </section>

      <section className="mui-home-recent-section">
        <div className="mui-home-section-head mui-home-recent-head">
          <div>
            <div className="mui-home-eyebrow">YOUR RECENT WORKSPACES</div>
            <h2>最近项目</h2>
          </div>
          <button className="mui-home-text-link" onClick={() => navigate("/projects")}>
            管理全部项目 <ArrowUpRight size={14} />
          </button>
        </div>
        {loading ? (
          <div className="mui-home-recent-grid">{[0, 1, 2, 3].map((item) => <Skeleton key={item} className="h-32 rounded-xl" />)}</div>
        ) : recentProjects.length > 0 ? (
          <div className="mui-home-recent-grid">
            {recentProjects.map(({ project, overview }, index) => (
              <button key={project.id} className="mui-home-project-card" onClick={() => navigate(`/project/${project.id}/workflow`)}>
                <div className="mui-home-project-card-top">
                  <span className="mui-home-project-number">{String(index + 1).padStart(2, "0")}</span>
                  <FolderOpen size={16} />
                  <ArrowUpRight size={15} className="mui-home-project-card-arrow" />
                </div>
                <strong>{project.name}</strong>
                <span>{overview ? `${overview.asset_count} 个素材 · ${overview.export_count} 次导出` : "项目统计暂不可用"}</span>
              </button>
            ))}
          </div>
        ) : null}
      </section>

      <footer className="mui-home-footer">
        <span>MUXI / SCREENING ROOM</span>
        <span>本地优先。项目数据来自本机数据库；首页不会自动启动任务。</span>
      </footer>
    </div>
  );
}
