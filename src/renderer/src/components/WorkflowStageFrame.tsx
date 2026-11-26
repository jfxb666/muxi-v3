import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Workflow } from "lucide-react";
import { Button, Chip } from "./ui";
import { productionStages, stageReadiness, STAGE_PAGE_ROUTES, type AssistantOverview, type StageKey } from "../lib/next-step";

interface ProjectContext extends AssistantOverview {
  id: string;
  name: string;
  root_status: string;
  rights_confirmed_at: string | null;
}
type Result<T> = { ok: boolean; data?: T; error?: string };

const ORDER: StageKey[] = ["assets", "analysis", "review", "render", "export"];
const LABELS: Record<StageKey, string> = {
  assets: "素材准备",
  analysis: "内容理解",
  review: "高光审核",
  render: "组合编排",
  export: "交付导出",
};

export function WorkflowStageFrame({ stageKey, children }: { stageKey: StageKey; children: ReactNode }) {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [project, setProject] = useState<ProjectContext | null>(null);
  const [activeTasks, setActiveTasks] = useState<number | null>(null);
  const [contextUnavailable, setContextUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setProject(null);
    setActiveTasks(null);
    setContextUnavailable(false);
    void Promise.all([
      window.muxi.projects.overviews() as Promise<Result<ProjectContext[]>>,
      window.muxi.tasks.list({ projectId, filter: "active", limit: 500 }).catch(() => null),
    ]).then(([overviewResult, taskRaw]) => {
      if (cancelled) return;
      const match = overviewResult.ok ? overviewResult.data?.find((item) => item.id === projectId) || null : null;
      setProject(match);
      const taskResult = taskRaw as Result<Array<{ project_id?: string; status: string }>> | null;
      setActiveTasks(taskResult?.ok
        ? taskResult.data?.filter((task) => !task.project_id || task.project_id === projectId).length ?? 0
        : null);
      setContextUnavailable(!match);
    }).catch(() => {
      if (!cancelled) setContextUnavailable(true);
    });
    return () => { cancelled = true; };
  }, [projectId]);

  const currentIndex = ORDER.indexOf(stageKey);
  const stages = project ? productionStages(project) : [];
  const current = stages.find((item) => item.key === stageKey);
  const readiness = project ? stageReadiness(project, stageKey) : null;
  const previous = currentIndex > 0 ? ORDER[currentIndex - 1] : null;
  const next = currentIndex < ORDER.length - 1 ? ORDER[currentIndex + 1] : null;
  const go = (key: StageKey) => navigate(`/project/${projectId}/${STAGE_PAGE_ROUTES[key]}`);
  const guidance = !project ? "项目上下文加载后，将显示与当前阶段相关的交接提示。" : ({
    assets: project.rights_confirmed_at
      ? "先扫描并核对素材可用性；扫描只登记本地引用，不会删除源文件。完成后进入内容理解。"
      : "开始扫描前，请先在项目设置确认素材授权；项目目录也需要可访问。",
    analysis: project.asset_count === 0
      ? "当前还没有登记素材。请先完成素材准备；本阶段不会在空素材集上启动识别。"
      : "优先执行本地场景切分与转写。云端分析必须单独预览发送内容、费用与 Provider，再由你确认。",
    review: project.pending_candidates > 0
      ? `当前有 ${project.pending_candidates} 个候选待审核。逐条核对时间码、证据和风险后再保留。`
      : project.approved_candidates > 0
        ? `已有 ${project.approved_candidates} 个候选通过审核；如需补充内容，可返回识别或建立手工片段。`
        : "目前没有待审核候选。可从内容理解生成候选，也可在剪辑片段页建立手工片段；不要将未核实候选直接送入编排。",
    render: project.approved_candidates > 0
      ? "已有审核通过的候选，可进入组合编排；保存方案并完成校验后，再启动渲染。"
      : "尚无已批准候选。你仍可通过剪辑片段页建立手工片段；渲染前请检查时间线和组合校验。",
    export: project.completed_renders > 0
      ? "请在导出页逐项核对 QA 结论与人工批准状态；只有满足门禁的成片才可导出。"
      : "当前项目统计尚无已完成渲染。先完成组合编排与渲染，并通过 QA、人工批准后再导出。",
  } as Record<StageKey, string>)[stageKey];

  return (
    <div className="space-y-4">
      <section className="rounded-xl border p-4 sm:p-5" style={{ borderColor: "var(--color-border)", background: "linear-gradient(120deg, var(--color-surface-raised), var(--color-surface))" }}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[10px] font-semibold tracking-[0.12em]" style={{ color: "var(--color-cyan)" }}><Workflow size={13} /> 四阶段流程 · 五个执行检查点</div>
            <h2 className="mt-1 truncate text-sm font-semibold">{project?.name || (contextUnavailable ? "项目上下文暂不可用" : "正在读取项目…")}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]" style={{ color: "var(--color-text-muted)" }}>
              <span>素材 {project?.asset_count ?? "—"}</span><span>已识别 {project?.analyzed_count ?? "—"}</span><span>待审核 {project?.pending_candidates ?? "—"}</span><span>已批准 {project?.approved_candidates ?? "—"}</span><span>进行中任务 {activeTasks ?? "—"}</span>
              {project && <Chip tone={["available", "empty"].includes(project.root_status) ? "mint" : "warning"}>{["available", "empty"].includes(project.root_status) ? "目录可用" : "目录需检查"}</Chip>}
              {project && <Chip tone={project.rights_confirmed_at ? "mint" : "warning"}>{project.rights_confirmed_at ? "授权已记录" : "授权未记录"}</Chip>}
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => navigate(`/project/${projectId}/workflow`)}>工作流总览</Button>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="五个执行检查点">
          {ORDER.map((key, index) => {
            const state = stages.find((item) => item.key === key)?.state;
            const active = key === stageKey;
            return <button key={key} type="button" onClick={() => go(key)} aria-current={active ? "step" : undefined}
              className={`min-w-0 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${active ? "border-sky-400/70 bg-sky-400/10" : "border-slate-700/70 bg-slate-950/25 hover:bg-slate-800/70"}`}>
              <div className="flex items-center justify-between gap-1"><span className="text-[9px] text-slate-500">0{index + 1}</span><span className={`h-1.5 w-1.5 rounded-full ${state === "done" ? "bg-emerald-400" : active ? "bg-sky-300" : "bg-slate-600"}`} /></div>
              <div className={`mt-1 truncate text-[11px] font-medium ${active ? "text-sky-200" : "text-slate-300"}`}>{LABELS[key]}</div>
              <div className="mt-0.5 text-[9px] text-slate-500">{state === "done" ? "已有产出" : active ? "当前阶段" : state === "active" ? "建议推进" : "待开始"}</div>
            </button>;
          })}
        </div>
        <div className="mt-3 rounded-lg border px-3 py-2 text-[11px] leading-relaxed" style={{ borderColor: "var(--workspace-border)", background: "var(--glass-bg-soft)", color: "var(--color-text-muted)" }}>
          <span className="mr-2 font-semibold" style={{ color: "var(--color-cyan)" }}>本阶段交接</span>{guidance}
        </div>
        {readiness && <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px]">
          <Chip tone={readiness.level === "blocked" ? "warning" : readiness.level === "attention" ? "warning" : "mint"}>{readiness.level === "blocked" ? "存在前置条件" : readiness.level === "attention" ? "需要检查" : "阶段就绪"}</Chip>
          <span className="min-w-0" style={{color:"var(--color-text-dim)"}}>{readiness.message}</span>
        </div>}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: "var(--color-border)" }}>
          <div className="text-[10px] text-slate-400">{current?.state === "done" ? "此阶段已有产出；请以业务页中的明细、审核与 QA 记录为准。" : "阶段指引来自项目真实统计，不会自动启动任务或替代人工审批。"}</div>
          <div className="flex gap-2">
            {previous && <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => go(previous)}>上一步</Button>}
            {next && <Button size="sm" variant="default" icon={ArrowRight} onClick={() => go(next)}>下一阶段</Button>}
            {stageKey === "export" && <Button size="sm" variant="ghost" onClick={() => navigate(`/project/${projectId}/tasks`)}>查看任务</Button>}
          </div>
        </div>
      </section>
      {children}
    </div>
  );
}
