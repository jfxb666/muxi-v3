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
    <div>
      <section className="mui-stage-frame" aria-label="生产阶段导航">
        <div className="mui-stage-frame-inner">
          <div className="mui-stage-bar">
            <div className="flex items-center gap-2 min-w-0 mr-1">
              <Workflow size={14} style={{ color: "var(--color-primary)" }} className="flex-shrink-0" />
              <span className="truncate text-[13px] font-semibold max-w-[180px]" style={{ color: "var(--color-text)" }} title={project?.name || undefined}>
                {project?.name || (contextUnavailable ? "项目暂不可用" : "读取项目…")}
              </span>
            </div>
            <div className="mui-stage-stepper" aria-label="五个执行检查点">
              {ORDER.map((key, index) => {
                const state = stages.find((item) => item.key === key)?.state;
                const active = key === stageKey;
                const dotColor = state === "done" ? "var(--color-mint)" : active ? "var(--color-primary)" : "var(--color-border-strong)";
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => go(key)}
                    aria-current={active ? "step" : undefined}
                    className={`mui-stage-pill ${active ? "is-active" : ""}`}
                    title={`${LABELS[key]} · ${state === "done" ? "已有产出" : active ? "当前阶段" : state === "active" ? "建议推进" : "待开始"}`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full flex-shrink-0" style={{ background: dotColor }} />
                    <span className="font-mono text-[10px]" style={{ color: active ? "var(--color-primary)" : "var(--color-text-dim)" }}>0{index + 1}</span>
                    <span>{LABELS[key]}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1.5 ml-auto flex-shrink-0">
              {previous && <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => go(previous)}>上一步</Button>}
              {next && <Button size="sm" variant="ghost" icon={ArrowRight} onClick={() => go(next)}>下一阶段</Button>}
              {stageKey === "export" && <Button size="sm" variant="ghost" onClick={() => navigate(`/project/${projectId}/tasks`)}>查看任务</Button>}
              <Button size="sm" variant="default" onClick={() => navigate(`/project/${projectId}/workflow`)}>工作流总览</Button>
            </div>
          </div>

          <div className="mui-stage-subbar">
            {readiness && (
              <Chip tone={readiness.level === "blocked" ? "warning" : readiness.level === "attention" ? "warning" : "mint"}>
                {readiness.level === "blocked" ? "存在前置条件" : readiness.level === "attention" ? "需要检查" : "阶段就绪"}
              </Chip>
            )}
            <span className="truncate flex-1 min-w-0" title={guidance}>
              {guidance}
            </span>
            <div className="hidden lg:flex items-center gap-2 flex-shrink-0 tabular-nums text-[11px]" style={{ color: "var(--color-text-dim)" }}>
              <span>素材 {project?.asset_count ?? "—"}</span>
              <span>已识别 {project?.analyzed_count ?? "—"}</span>
              <span>待审 {project?.pending_candidates ?? "—"}</span>
              <span>进行中任务 {activeTasks ?? "—"}</span>
              {current?.state === "done" && <Chip tone="mint">已有产出</Chip>}
            </div>
          </div>
        </div>
      </section>
      {children}
    </div>
  );
}
