import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CheckCircle2, Circle, ClipboardCheck, Download, Film, Layers, ScanSearch } from "lucide-react";
import { Button, Chip, ErrorBanner, Skeleton } from "../components/ui";
import { productionStages, STAGE_PAGE_ROUTES, type AssistantOverview, type StageKey } from "../lib/next-step";

interface ProjectOverview extends AssistantOverview {
  id: string;
  name: string;
  root_status: string;
}
type IpcResult<T> = { ok: boolean; data?: T; error?: string };

const STAGE_DETAILS: Record<StageKey, { title: string; description: string; input: string; output: string; icon: typeof Film }> = {
  assets: { title: "素材准备", description: "扫描项目目录、登记媒体文件并检查素材可用性。", input: "项目工作目录与媒体文件", output: "可追踪的本地素材记录", icon: Film },
  analysis: { title: "内容理解", description: "执行场景切分与语音转写；云端分析需单独预览并确认。", input: "已登记素材与本地证据", output: "场景、转写与候选线索", icon: ScanSearch },
  review: { title: "高光审核", description: "逐条核对时间码和证据，只有人工批准的候选才能进入后续制作。", input: "候选片段与证据引用", output: "已批准的片段候选", icon: ClipboardCheck },
  render: { title: "组合编排", description: "组织片段、校验方案并在任务中心跟踪渲染与 QA。", input: "已批准片段与剪辑方案", output: "渲染文件与 QA 记录", icon: Layers },
  export: { title: "交付导出", description: "满足 QA 与人工批准门禁后，完成成片导出与记录核对。", input: "通过 QA 且已批准的成片", output: "本地交付文件与导出记录", icon: Download },
};

export function WorkflowPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      const result = await window.muxi.projects.overviews() as IpcResult<ProjectOverview[]>;
      if (cancelled) return;
      if (!result.ok) setError(result.error || "无法读取项目生产状态");
      else {
        const match = result.data?.find((item) => item.id === projectId) || null;
        setOverview(match);
        if (!match) setError("项目不存在或无法读取，请返回首页重新选择项目。");
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  const stages = overview ? productionStages(overview) : [];
  const projectName = overview?.name || "当前项目";
  const routes = overview ? stages.map((stage) => ({
    ...stage,
    route: STAGE_PAGE_ROUTES[stage.key],
    ...STAGE_DETAILS[stage.key],
  })) : [];

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          
          <h1 className="mt-1 text-2xl font-semibold text-slate-100">{projectName} · 生产工作流</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">五个相互衔接的阶段，明确每一步的输入、产出和人工确认边界。阶段状态依据项目现有真实统计推导，不代表任务正在自动运行。</p>
        </div>
        <Button variant="default" onClick={() => navigate(`/project/${projectId}/agent`)}>切换到 AI 智能体</Button>
      </header>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {!loading && !overview ? (
        <div className="rounded-xl border border-slate-700 bg-slate-900/60 p-6">
          <h2 className="text-base font-semibold text-slate-100">暂时无法打开这个项目</h2>
          <p className="mt-2 text-sm text-slate-400">项目可能已被删除，或本机项目数据暂时不可用。返回首页后重新选择项目。</p>
          <Button className="mt-4" variant="default" onClick={() => navigate("/")}>返回首页</Button>
        </div>
      ) : (
      <>
      <section className="grid gap-3 md:grid-cols-5">
        {loading ? [0,1,2,3,4].map((item) => <Skeleton key={item} className="h-24 rounded-xl" />)
          : routes.map((stage) => <div key={stage.key} className="rounded-xl border border-slate-700/70 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between"><span className="text-xs font-medium text-slate-400">{stage.title}</span>{stage.state === "done" ? <CheckCircle2 size={16} className="text-emerald-400" /> : stage.state === "active" ? <span className="h-2 w-2 rounded-full bg-sky-400" /> : <Circle size={15} className="text-slate-600" />}</div>
            
            <div className="mt-1 text-xs text-slate-400">{stage.state === "done" ? "已有真实产出" : stage.state === "active" ? "当前建议推进" : "等待前序阶段"}</div>
          </div>)}
      </section>
      <section className="space-y-3">
        <div><h2 className="text-lg font-semibold text-slate-100">阶段交接与操作入口</h2></div>
        {loading ? <div className="space-y-3">{[0,1,2,3,4].map((item) => <Skeleton key={item} className="h-32 rounded-xl" />)}</div>
          : routes.map((stage, index) => <article key={stage.key} className="grid gap-4 rounded-xl border border-slate-700/70 bg-slate-900/65 p-4 md:grid-cols-[52px_minmax(0,1fr)_auto] md:items-center md:p-5">
            <div className="grid h-12 w-12 place-items-center rounded-xl bg-sky-400/10 text-sky-300"><stage.icon size={21} /></div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-semibold text-slate-100">{stage.title}</h3><Chip tone={stage.state === "done" ? "mint" : stage.state === "active" ? "primary" : "neutral"}>{stage.state === "done" ? "已有产出" : stage.state === "active" ? "建议下一步" : "待开始"}</Chip></div>
              <p className="mt-1 text-sm text-slate-300">{stage.description}</p>
              <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2"><div className="rounded-lg bg-slate-950/45 px-3 py-2"><span className="text-slate-500">输入</span><div className="mt-1 text-slate-300">{stage.input}</div></div><div className="rounded-lg bg-slate-950/45 px-3 py-2"><span className="text-slate-500">产出</span><div className="mt-1 text-slate-300">{stage.output}</div></div></div>
            </div>
            <Button variant={stage.state === "active" ? "primary" : "default"} size="sm" onClick={() => navigate(`/project/${projectId}/${stage.route}`)}>打开阶段</Button>
          </article>)}
      </section>
      <div className="rounded-xl border border-sky-900/70 bg-sky-950/30 p-4 text-xs leading-6 text-sky-100/80">阶段完成状态来自项目统计字段（素材数、识别数、已批准候选、渲染数、导出数）。具体任务状态、QA 结论和审批记录仍以各业务页面与任务中心的详细记录为准。</div>
      </>
      )}
    </div>
  );
}
