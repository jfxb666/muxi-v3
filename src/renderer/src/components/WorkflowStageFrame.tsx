import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Workflow } from "lucide-react";
import { Button, Chip } from "./ui";
import { productionStages, STAGE_PAGE_ROUTES, type AssistantOverview, type StageKey } from "../lib/next-step";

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
      const taskResult = taskRaw as Result<Array<{ status: string }>> | null;
      setActiveTasks(taskResult?.ok ? taskResult.data?.length ?? 0 : null);
      setContextUnavailable(!match);
    }).catch(() => {
      if (!cancelled) setContextUnavailable(true);
    });
    return () => { cancelled = true; };
  }, [projectId]);

  const currentIndex = ORDER.indexOf(stageKey);
  const stages = project ? productionStages(project) : [];
  const current = stages.find((item) => item.key === stageKey);
  const previous = currentIndex > 0 ? ORDER[currentIndex - 1] : null;
  const next = currentIndex < ORDER.length - 1 ? ORDER[currentIndex + 1] : null;
  const go = (key: StageKey) => navigate(`/project/${projectId}/${STAGE_PAGE_ROUTES[key]}`);

  return (
    <div className="space-y-4">
      <section className="rounded-xl border p-4 sm:p-5" style={{ borderColor: "var(--color-border)", background: "linear-gradient(120deg, rgba(13,35,58,0.9), rgba(9,24,39,0.94))" }}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[10px] font-semibold tracking-[0.12em]" style={{ color: "var(--color-cyan)" }}><Workflow size={13} /> 五阶段生产链</div>
            <h2 className="mt-1 truncate text-sm font-semibold">{project?.name || (contextUnavailable ? "项目上下文暂不可用" : "正在读取项目…")}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]" style={{ color: "var(--color-text-muted)" }}>
              <span>素材 {project?.asset_count ?? "—"}</span><span>已识别 {project?.analyzed_count ?? "—"}</span><span>待审核 {project?.pending_candidates ?? "—"}</span><span>已批准 {project?.approved_candidates ?? "—"}</span><span>进行中任务 {activeTasks ?? "—"}</span>
              {project && <Chip tone={["available", "empty"].includes(project.root_status) ? "mint" : "warning"}>{["available", "empty"].includes(project.root_status) ? "目录可用" : "目录需检查"}</Chip>}
              {project && <Chip tone={project.rights_confirmed_at ? "mint" : "warning"}>{project.rights_confirmed_at ? "授权已记录" : "授权未记录"}</Chip>}
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => navigate(`/project/${projectId}/workflow`)}>工作流总览</Button>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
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
