import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CheckCircle2, Circle, ClipboardCheck, Download, Film, Layers, ListChecks, ScanSearch } from "lucide-react";
import { Button, Chip, ErrorBanner, Skeleton, useConfirmRequest } from "../components/ui";
import { buildGuideSteps, productionStages, STAGE_PAGE_ROUTES, type AssistantOverview, type StageKey, stageReadiness, workflowProgress } from "../lib/next-step";

interface ProjectOverview extends AssistantOverview {
  id: string;
  name: string;
  root_status: string;
  rights_confirmed_at: string | null;
}
interface WorkflowRunStage { id: string; title: string; status: string; attempt: number; error: string | null; dependsOn: string[]; artifacts: Array<{key:string;uri:string;mediaType:string;sha256?:string;sizeBytes?:number}>; validation?: {status:string;summary?:string}|null; }
interface WorkflowRun { id:string; projectId:string; title:string; status:string; createdAt:string; currentStageId:string|null; stages:WorkflowRunStage[]; }
interface WorkflowEvent { sequence:number; type:string; stageId:string|null; message:string; createdAt:string; payload?:unknown; }
interface StageRenderJobLink { id:string; projectId:string; stageKey:string; renderJobId:string; idempotencyKey:string|null; linkedAt:string; }
interface StageRenderJobRow { id:string; project_id:string; clip_id:string; output_path:string; preset:string; status:string; progress_stage:string; progress_percent:number|null; error_message:string|null; variant_id:string|null; batch_id:string|null; created_at:string; updated_at:string; }
interface StageRenderJobView { link: StageRenderJobLink; job: StageRenderJobRow; }
interface WorkflowMaintenanceData {
  artifactCount: number;
  referencedBytes: number;
  reusedArtifactCount: number;
  stages: Array<{ runId: string; stageId: string; status: string; attempt: number; error: string | null; artifacts: Array<{ key: string; sizeBytes: number | null; uri: string }> }>;
}
type IpcResult<T> = { ok: boolean; data?: T; error?: string };
function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let size = value, index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index++; }
  return size.toFixed(index ? 1 : 0) + " " + units[index];
}

const STAGE_DETAILS: Record<StageKey, { title: string; description: string; input: string; output: string; gate: string; recovery: string; icon: typeof Film }> = {
  assets: { title: "素材准备", description: "扫描项目目录、登记媒体文件并检查素材可用性。", input: "项目工作目录与媒体文件", output: "可追踪的本地素材记录", gate: "确认素材授权，并检查项目目录可访问。", recovery: "目录缺失或读取失败时，先修复目录权限，再回到素材页重新扫描。", icon: Film },
  analysis: { title: "内容理解", description: "执行场景切分与语音转写；云端分析需单独预览并确认。", input: "已登记素材与本地证据", output: "场景、转写与候选线索", gate: "至少有可用素材；云端请求必须先检查发送范围和预计费用。", recovery: "本地识别失败时检查媒体/ASR 环境；云端失败时检查 Provider 与预算后重新预览。", icon: ScanSearch },
  review: { title: "高光审核", description: "逐条核对时间码和证据，只有人工批准的候选才能进入后续制作。", input: "候选片段与证据引用", output: "已批准的片段候选", gate: "先生成候选；也可从剪辑片段页建立手工片段。", recovery: "证据不足或时间码不正确时退回识别/片段编辑，不要批准不确定候选。", icon: ClipboardCheck },
  render: { title: "组合编排", description: "组织片段、校验方案并在任务中心跟踪渲染与 QA。", input: "已批准候选或有效手工片段", output: "渲染文件与 QA 记录", gate: "时间线至少包含可用片段，且组合校验通过。", recovery: "校验失败先修复片段顺序、时间码或配置；渲染失败到任务中心查看错误后重试。", icon: Layers },
  export: { title: "交付导出", description: "满足 QA 与人工批准门禁后，完成成片导出与记录核对。", input: "通过 QA 且已批准的成片", output: "本地交付文件与导出记录", gate: "必须在导出页确认 QA 通过和人工批准；阶段统计本身不代表已获批准。", recovery: "QA 未通过时返回任务中心查看报告并修复；批准或校验缺失时不要绕过门禁。", icon: Download },
};

const PRODUCTION_CHAPTERS: Array<{ title: string; stages: StageKey[]; route: string }> = [
  { title: "项目准备", stages: ["assets"], route: "assets" },
  { title: "AI 智能选片", stages: ["analysis", "review"], route: "analysis" },
  { title: "成片策划", stages: ["render"], route: "batches" },
  { title: "包装与交付", stages: ["export"], route: "export" },
];

export function WorkflowPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const activeProjectIdRef = useRef(projectId);
  activeProjectIdRef.current = projectId;
  const navigate = useNavigate();
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [maintenance, setMaintenance] = useState<WorkflowMaintenanceData | null>(null);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [workflowEvents, setWorkflowEvents] = useState<WorkflowEvent[]>([]);
  const [stageRenderJobs, setStageRenderJobs] = useState<StageRenderJobView[]>([]);
  const { confirm, dialog } = useConfirmRequest();
  const [workflowActionBusy, setWorkflowActionBusy] = useState(false);
  const [searchParams] = useSearchParams();
  const [activeTaskCount, setActiveTaskCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setOverview(null);
      setWorkflowRuns([]);
      setSelectedRunId("");
      setWorkflowEvents([]);
      setStageRenderJobs([]);
      setMaintenance(null);
      setActiveTaskCount(null);
      setError(null);
      try {
        const [result, maintenanceRaw, runsRaw, tasksRaw] = await Promise.all([
          window.muxi.projects.overviews() as Promise<IpcResult<ProjectOverview[]>>,
          window.muxi.workflows.maintenanceSummary({ projectId }).catch(() => null),
          window.muxi.workflows.list({ projectId }).catch(() => null),
          window.muxi.tasks.list({ projectId, filter: "active", limit: 500 }).catch(() => null),
        ]);
        if (cancelled) return;
        const maintenanceResult = maintenanceRaw as IpcResult<WorkflowMaintenanceData> | null;
        const runsResult = runsRaw as IpcResult<WorkflowRun[]> | null;
        const runs = runsResult?.ok ? (runsResult.data || []).filter((run) => run.projectId === projectId) : [];
        setWorkflowRuns(runs);
        setSelectedRunId((current) => {
          const requested = searchParams.get("workflowRunId");
          if (requested && runs.some((run) => run.id === requested)) return requested;
          return current && runs.some((run) => run.id === current) ? current : runs[0]?.id || "";
        });
        const tasksResult = tasksRaw as IpcResult<Array<{ project_id?: string; status: string }>> | null;
        setMaintenance(maintenanceResult?.ok ? maintenanceResult.data || null : null);
        setActiveTaskCount(tasksResult?.ok
          ? tasksResult.data?.filter((task) => !task.project_id || task.project_id === projectId).length ?? 0
          : null);
        if (!result.ok) setError(result.error || "无法读取项目生产状态");
        else {
          const match = result.data?.find((item) => item.id === projectId) || null;
          setOverview(match);
          if (!match) setError("项目不存在或无法读取，请返回首页重新选择项目。");
        }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "工作流数据加载失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, searchParams]);

  const selectedRun = workflowRuns.find((run) => run.id === selectedRunId) || null;
  const dispatchWorkflow = async (runId: string, approvedStageId?: string) => {
    if (workflowActionBusy) return;
    // C-01：确认弹窗改用共享 ConfirmDialog，与其它业务页保持一致的样式与焦点管理。
    confirm({
      title: approvedStageId ? "批准并执行阶段" : "继续调度工作流",
      confirmLabel: approvedStageId ? "批准并执行" : "继续调度",
      description: approvedStageId
        ? <>你将明确批准并执行阶段「{approvedStageId}」。这可能调用本地媒体处理或已配置的外部模型。</>
        : "将推进工作流中可以自动执行的阶段，遇到需要人工确认的高风险阶段会停下。",
      run: () => runDispatch(runId, approvedStageId),
    });
  };

  const runDispatch = async (runId: string, approvedStageId?: string) => {
    if (workflowActionBusy) return;
    setWorkflowActionBusy(true);
    try {
      const raw = await window.muxi.workflows.dispatch({ projectId, runId, ...(approvedStageId ? { approvedStageId } : {}) });
      if (activeProjectIdRef.current !== projectId) return;
      const result = raw as IpcResult<WorkflowRun>;
      if (!result.ok || !result.data) throw new Error(result.error || "工作流调度失败");
      if (result.data.projectId !== projectId) throw new Error("返回的工作流不属于当前项目");
      setWorkflowRuns((current) => current.map((run) => run.id === runId ? result.data! : run));
      const eventsRaw = await window.muxi.workflows.events({ runId });
      if (activeProjectIdRef.current !== projectId) return;
      const eventsResult = eventsRaw as IpcResult<WorkflowEvent[]>;
      if (eventsResult.ok) setWorkflowEvents(eventsResult.data || []);
    } catch (cause) {
      if (activeProjectIdRef.current === projectId) setError(cause instanceof Error ? cause.message : "工作流调度失败");
    } finally {
      setWorkflowActionBusy(false);
    }
  };

  useEffect(() => {
    if (!workflowRuns.some((run) => ["queued","running","paused"].includes(run.status))) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void window.muxi.workflows.list({projectId}).then((raw) => {
        const result = raw as IpcResult<WorkflowRun[]>;
        if (!cancelled && result.ok) setWorkflowRuns((result.data || []).filter((run) => run.projectId === projectId));
      }).catch(() => undefined);
    }, 3000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [workflowRuns.some((run) => ["queued","running","paused"].includes(run.status)), projectId]);
  useEffect(() => {
    let cancelled = false;
    setWorkflowEvents([]);
    setStageRenderJobs([]);
    if (!selectedRunId || !workflowRuns.some((run) => run.id === selectedRunId && run.projectId === projectId)) return;
    void Promise.all([
      window.muxi.workflows.events({ runId: selectedRunId }),
      window.muxi.workflows.stageRenderJobs({ projectId, runId: selectedRunId }),
    ]).then(([eventsRaw, jobsRaw]) => {
      if (cancelled) return;
      const eventsResult = eventsRaw as IpcResult<WorkflowEvent[]>;
      if (eventsResult.ok) setWorkflowEvents(eventsResult.data || []);
      const jobsResult = jobsRaw as IpcResult<StageRenderJobView[]>;
      // 仅接受属于当前项目的工作流关联任务，防止迟到响应串项目。
      if (jobsResult.ok) setStageRenderJobs((jobsResult.data || []).filter((view) => view.job.project_id === projectId));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [selectedRunId, projectId, workflowRuns]);

  const invalidateWorkflowStage = async (runId: string, stageId: string) => {
    const reason = window.prompt("请输入阶段失效原因", "阶段输入或配置需要重新检查");
    if (!reason?.trim() || workflowActionBusy) return;
    setWorkflowActionBusy(true);
    let preview: { affectedStageIds: string[]; token: string } | null = null;
    try {
      const previewRaw = await window.muxi.workflows.previewInvalidateStage({ runId, stageId });
      if (activeProjectIdRef.current !== projectId) return;
      const parsed = previewRaw as IpcResult<{affectedStageIds:string[];token:string;expiresAt:string}>;
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error || "无法预览阶段失效范围");
      preview = { affectedStageIds: parsed.data.affectedStageIds, token: parsed.data.token };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "阶段失效操作失败");
    } finally {
      setWorkflowActionBusy(false);
    }
    if (!preview) return;
    const { affectedStageIds, token } = preview;
    confirm({
      title: "失效并重新处理阶段",
      confirmLabel: "失效这些阶段",
      description: <>将使以下阶段及其下游失效并等待重新处理：{affectedStageIds.join(" → ")}。现有产物保留在缓存回收期内。</>,
      run: () => runInvalidateStage(runId, stageId, reason.trim(), token),
    });
  };

  const runInvalidateStage = async (runId: string, stageId: string, reason: string, previewToken: string) => {
    if (workflowActionBusy) return;
    setWorkflowActionBusy(true);
    try {
      const raw = await window.muxi.workflows.invalidateStage({runId,stageId,reason,previewToken});
      if (activeProjectIdRef.current !== projectId) return;
      const result = raw as IpcResult<string[]>;
      if (!result.ok) throw new Error(result.error || "阶段失效操作失败");
      const [runRaw, eventsRaw, listRaw] = await Promise.all([
        window.muxi.workflows.get({runId}),
        window.muxi.workflows.events({runId}),
        window.muxi.workflows.list({projectId}),
      ]);
      if (activeProjectIdRef.current !== projectId) return;
      const runResult = runRaw as IpcResult<WorkflowRun>;
      const eventsResult = eventsRaw as IpcResult<WorkflowEvent[]>;
      const listResult = listRaw as IpcResult<WorkflowRun[]>;
      if (runResult.ok && runResult.data?.projectId === projectId) setWorkflowRuns((current) => current.map((run) => run.id === runId ? runResult.data! : run));
      if (eventsResult.ok) setWorkflowEvents(eventsResult.data || []);
      if (listResult.ok) setWorkflowRuns((current) => (listResult.data || []).filter((run) => run.projectId === projectId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "阶段失效操作失败");
    } finally {
      setWorkflowActionBusy(false);
    }
  };

  const retryWorkflowStage = async (runId: string, stageId: string) => {
    if (workflowActionBusy) return;
    confirm({
      title: "重新排队失败阶段",
      confirmLabel: "重新排队",
      description: "将失败阶段重新排队。调度器会自动推进无需额外审批的阶段，并在下一个高风险阶段停下等待你确认。",
      run: async () => {
        if (workflowActionBusy) return;
        setWorkflowActionBusy(true);
        try {
          const raw = await window.muxi.workflows.retryStage({ runId, stageId });
          if (activeProjectIdRef.current !== projectId) return;
          const result = raw as IpcResult<WorkflowRun>;
          if (!result.ok || !result.data) throw new Error(result.error || "阶段重新排队失败");
          if (result.data.projectId !== projectId) throw new Error("返回的工作流不属于当前项目");
          setWorkflowRuns((current) => current.map((run) => run.id === runId ? result.data! : run));
          setSelectedRunId(runId);
          const eventsRaw = await window.muxi.workflows.events({ runId });
          if (activeProjectIdRef.current !== projectId) return;
          const eventsResult = eventsRaw as IpcResult<WorkflowEvent[]>;
          if (eventsResult.ok) setWorkflowEvents(eventsResult.data || []);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "阶段重新排队失败");
        } finally {
          setWorkflowActionBusy(false);
        }
      },
    });
  };

  const stages = overview ? productionStages(overview) : [];
  const guideSteps = overview ? buildGuideSteps(overview) : [];
  const guideByKey = new Map(guideSteps.map((step) => [step.key, step]));
  const projectName = overview?.name || "当前项目";
  const progress = overview ? workflowProgress(overview) : null;
  const routes = overview ? stages.map((stage) => {
    const guideKey = ({ assets: "assets", analysis: "local-analysis", review: "review", render: "render", export: "export" } as const)[stage.key];
    const guide = guideByKey.get(guideKey);
    return { ...stage, guide, route: STAGE_PAGE_ROUTES[stage.key], readiness: stageReadiness(overview, stage.key), ...STAGE_DETAILS[stage.key] };
  }) : [];
  const chapters = PRODUCTION_CHAPTERS.map((chapter) => {
    const members = routes.filter((stage) => chapter.stages.includes(stage.key));
    return { ...chapter, state: members.every((stage) => stage.state === "done") ? "done" : members.some((stage) => stage.state === "active") ? "active" : "pending" };
  });

  return (
    <div className="mui-workflow-page space-y-5">
      <header className="mui-page-head !mb-0">
        <div className="min-w-0">
          <div className="mui-eyebrow mb-1.5">PRODUCTION WORKFLOW</div>
          <h1 className="text-[22px] font-bold tracking-[-0.025em]" style={{ color: "var(--color-text)" }}>{projectName} · 生产工作流</h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-6" style={{ color: "var(--color-text-muted)" }}>四个创作阶段，明确每一步的输入、产出和人工确认边界；下方保留五个执行检查点。状态依据项目现有真实统计推导，不代表任务正在自动运行。</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="default" icon={ListChecks} onClick={() => navigate(`/project/${projectId}/tasks`)}>任务中心</Button>
          <Button variant="default" onClick={() => navigate(`/project/${projectId}/agent`)}>切换到 AI 智能体</Button>
        </div>
      </header>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {!loading && !overview ? (
        <div className="mui-workflow-card">
          <h2 className="text-[15px] font-semibold" style={{ color: "var(--color-text)" }}>暂时无法打开这个项目</h2>
          <p className="mt-2 text-[13px]" style={{ color: "var(--color-text-muted)" }}>项目可能已被删除，或本机项目数据暂时不可用。返回首页后重新选择项目。</p>
          <Button className="mt-4" variant="default" onClick={() => navigate("/")}>返回首页</Button>
        </div>
      ) : (
      <>
      {overview && (
        <section className="mui-workflow-card mui-workflow-project-context">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[13px] font-semibold" style={{ color: "var(--color-text)" }}>项目共享上下文</div>
              <div className="mt-1 text-[12px] tabular-nums" style={{ color: "var(--color-text-muted)" }}>
                素材 {overview.asset_count} · 已识别 {overview.analyzed_count} · 待审核 {overview.pending_candidates} · 已批准 {overview.approved_candidates} · 已渲染 {overview.completed_renders} · 已导出 {overview.export_count}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Chip tone={["available", "empty"].includes(overview.root_status) ? "mint" : "warning"}>
                {["available", "empty"].includes(overview.root_status) ? "项目目录可用" : "项目目录需检查"}
              </Chip>
              <Chip tone={overview.rights_confirmed_at ? "mint" : "warning"}>
                {overview.rights_confirmed_at ? "授权已记录" : "授权未记录"}
              </Chip>
            </div>
          </div>
        </section>
      )}
      {overview && progress && (
        <section className="mui-workflow-card mui-workflow-overview">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[13.5px] font-semibold" style={{ color: "var(--color-text)" }}>四阶段流程 · 五个执行检查点</div>
              <p className="mt-1 text-[12px]" style={{ color: "var(--color-text-muted)" }}>已有真实产出检查点：{progress.completed}/{progress.total}。这不是任务执行百分比，也不代表 QA 或交付批准。</p>
            </div>
            <Chip tone={progress.completed === progress.total ? "mint" : "primary"}>
              {progress.completed === progress.total ? "五个检查点均有产出" : "下一步：" + (routes.find((stage) => stage.key === progress.next)?.title || "查看记录")}
            </Chip>
          </div>
          <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4" aria-label="四阶段流程">
            {chapters.map((chapter, index) => (
              <button
                key={chapter.title}
                type="button"
                onClick={() => navigate(`/project/${projectId}/${chapter.route}`)}
                className={`mui-stage-step-btn ${chapter.state === "active" ? "is-active" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10.5px] font-semibold" style={{ color: chapter.state === "active" ? "var(--color-primary)" : "var(--color-text-dim)" }}>0{index + 1}</span>
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: chapter.state === "done" ? "var(--color-mint)" : chapter.state === "active" ? "var(--color-primary)" : "var(--color-border-strong)" }} />
                </div>
                <div className="mt-1 truncate text-[12.5px] font-semibold" style={{ color: "var(--color-text)" }}>{chapter.title}</div>
                <div className="mt-0.5 text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                  {chapter.state === "done" ? "已有产出" : chapter.state === "active" ? "当前推进" : "等待前序"}
                </div>
              </button>
            ))}
          </div>
          <div className="mt-3.5 grid grid-cols-5 gap-2" aria-label="五个执行检查点产出概览">
            {routes.map((stage) => (
              <div key={stage.key} className="min-w-0">
                <div className="h-1.5 rounded-full" style={{ background: stage.state === "done" ? "var(--color-mint)" : "var(--color-border)" }} />
                <div className="mt-1.5 truncate text-[11px]" style={{ color: "var(--color-text-muted)" }}>{stage.title}</div>
              </div>
            ))}
          </div>
        </section>
      )}
      {maintenance && (
        <section className="mui-workflow-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[14px] font-semibold" style={{ color: "var(--color-text)" }}>共享任务与产物记录</h2>
              <p className="mt-1 text-[12px]" style={{ color: "var(--color-text-muted)" }}>与 Agent 工作区读取同一份持久化工作流数据</p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => navigate(`/project/${projectId}/tasks`)}>查看任务详情</Button>
          </div>
          <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
            {[
              ["阶段记录", maintenance.stages.length],
              ["持久化产物", maintenance.artifactCount],
              ["产物引用空间", formatBytes(maintenance.referencedBytes)],
              ["复用产物", maintenance.reusedArtifactCount],
              ["进行中任务", activeTaskCount === null ? "暂不可用" : activeTaskCount],
            ].map(([label, value]) => (
              <div key={String(label)} className="mui-workflow-subbox">
                <div className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>{label}</div>
                <div className="mt-1 text-[18px] font-bold tabular-nums" style={{ color: "var(--color-text)" }}>{value}</div>
              </div>
            ))}
          </div>
          {maintenance.stages.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {([
                ["执行中", maintenance.stages.filter((stage) => stage.status === "running").length, "primary"],
                ["失败", maintenance.stages.filter((stage) => stage.status === "failed").length, "danger"],
                ["已完成", maintenance.stages.filter((stage) => stage.status === "completed").length, "mint"],
              ] as const).map(([label, count, tone]) => (
                <Chip key={label} tone={tone}>{label} {count}</Chip>
              ))}
            </div>
          )}
          {maintenance.stages.some((stage) => stage.status === "failed") && (
            <div className="mt-3 rounded-lg border p-3.5" style={{ background: "var(--notice-bg-danger)", borderColor: "var(--notice-border-danger-strong)" }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-semibold" style={{ color: "var(--color-error)" }}>发现失败的工作流阶段</div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--color-text-muted)" }}>查看失败原因、验证记录与依赖状态后，再决定是否重置并重新排队。</p>
                </div>
                <Button size="sm" variant="default" onClick={() => navigate(`/project/${projectId}/agent`)}>打开维护中心</Button>
              </div>
              <div className="mt-2.5 space-y-1.5">
                {maintenance.stages.filter((stage) => stage.status === "failed").slice(0, 3).map((stage) => (
                  <div key={stage.runId + ":" + stage.stageId} className="rounded-md px-3 py-2 text-[11.5px]" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
                    <div className="font-semibold" style={{ color: "var(--color-text)" }}>{stage.stageId} · 第 {stage.attempt} 次尝试</div>
                    <div className="mt-0.5" style={{ color: "var(--color-error)" }}>{stage.error || "阶段失败，尚无错误摘要"}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
      <section className="mui-workflow-card mui-workflow-runs space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold" style={{ color: "var(--color-text)" }}>工作流运行记录</h2>
            <p className="mt-1 text-[12px]" style={{ color: "var(--color-text-muted)" }}>持久化运行、真实阶段执行、依赖状态、审批边界、事件和产物。</p>
          </div>
          <Chip>{workflowRuns.length} 条运行记录</Chip>
        </div>
        {workflowRuns.length === 0 ? (
          <p className="text-[12.5px]" style={{ color: "var(--color-text-muted)" }}>当前项目尚无工作流运行记录。可以从 AI 智能体创建一条待执行工作流。</p>
        ) : (
          <>
            <select className="mui-input w-full sm:max-w-sm" value={selectedRunId} onChange={(event) => setSelectedRunId(event.target.value)}>
              {workflowRuns.map((run) => <option key={run.id} value={run.id}>{run.title} · {run.status} · {run.id.slice(0, 8)}</option>)}
            </select>
            {selectedRun && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                  <span className="font-semibold" style={{ color: "var(--color-text)" }}>{selectedRun.title}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span style={{ color: "var(--color-text-muted)" }}>{selectedRun.status} · {new Date(selectedRun.createdAt).toLocaleString()}</span>
                    {["queued", "paused"].includes(selectedRun.status) && selectedRun.stages.some((stage) => stage.status === "pending" || stage.status === "ready") && !selectedRun.stages.some((stage) => stage.status === "blocked" || stage.status === "failed") && (
                      <Button size="sm" variant="primary" disabled={workflowActionBusy} onClick={() => void dispatchWorkflow(selectedRun.id)}>继续调度</Button>
                    )}
                  </div>
                </div>
                {selectedRun.stages.map((stage) => {
                  const stageEvents = workflowEvents.filter((event) => event.stageId === stage.id);
                  const linkedJobs = stageRenderJobs.filter((view) => view.link.stageKey === stage.id);
                  return (
                    <div key={stage.id} className="mui-workflow-stage-card">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[13px] font-semibold" style={{ color: "var(--color-text)" }}>{stage.title}</div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Chip tone={stage.status === "completed" ? "mint" : stage.status === "failed" || stage.status === "blocked" ? "warning" : stage.status === "running" ? "primary" : "neutral"}>{stage.status}</Chip>
                          {stage.status === "blocked" && stage.error === "该阶段需要用户明确批准后才能执行" && (
                            <Button size="sm" variant="primary" disabled={workflowActionBusy} onClick={() => void dispatchWorkflow(selectedRun.id, stage.id)}>批准并执行</Button>
                          )}
                          {stage.status === "failed" && (
                            <Button size="sm" variant="ghost" disabled={workflowActionBusy} onClick={() => void retryWorkflowStage(selectedRun.id, stage.id)}>重新排队</Button>
                          )}
                          {["completed", "failed", "blocked", "skipped"].includes(stage.status) && (
                            <Button size="sm" variant="ghost" disabled={workflowActionBusy || selectedRun.stages.some((item) => item.status === "running")} onClick={() => void invalidateWorkflowStage(selectedRun.id, stage.id)}>失效此阶段及下游</Button>
                          )}
                        </div>
                      </div>
                      <div className="mt-1 text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                        阶段任务 ID：{selectedRun.id.slice(0, 8)}/{stage.id} · 第 {stage.attempt} 次尝试 · 依赖：{stage.dependsOn.length ? stage.dependsOn.join("、") : "无"}{stage.validation ? " · 验证：" + stage.validation.status : ""}
                      </div>
                      {stage.id === "duration-solver" && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11.5px]"
                          style={{ background: "var(--notice-bg-warning)", borderColor: "var(--notice-border-warning)", color: "var(--color-warning)" }}>
                          <span>先到高光审核批准至少一条具备可追溯证据的候选，再批准组合求解；模型生成的候选默认仍是待审核。</span>
                          <Button size="sm" variant="ghost" onClick={() => navigate(`/project/${projectId}/candidates`)}>打开高光审核</Button>
                        </div>
                      )}
                      {stage.dependsOn.some((dependency) => selectedRun.stages.find((item) => item.id === dependency)?.status !== "completed" && selectedRun.stages.find((item) => item.id === dependency)?.status !== "skipped") && (
                        <div className="mt-1.5 text-[11px]" style={{ color: "var(--color-warning)" }}>依赖尚未全部完成；当前阶段不能视为就绪。</div>
                      )}
                      {stage.error && <div className="mt-1.5 text-[11.5px]" style={{ color: "var(--color-error)" }}>{stage.error}</div>}
                      {stage.artifacts.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          <div className="text-[11px] font-medium" style={{ color: "var(--color-text-muted)" }}>阶段产物（{stage.artifacts.length}）</div>
                          {stage.artifacts.map((artifact) => (
                            <div key={artifact.key} className="mui-workflow-subbox text-[11px]">
                              <div className="font-semibold" style={{ color: "var(--color-text)" }}>{artifact.key} · {artifact.mediaType}</div>
                              <div className="mt-0.5 break-all font-mono text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>{artifact.uri}</div>
                              {artifact.sha256 && <div className="mt-0.5 break-all font-mono text-[10.5px]" style={{ color: "var(--color-text-dim)" }}>SHA-256：{artifact.sha256}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                      {linkedJobs.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          <div className="text-[11px] font-medium" style={{ color: "var(--color-text-muted)" }}>关联渲染任务（{linkedJobs.length}）</div>
                          {linkedJobs.map((view) => (
                            <div key={view.link.id} className="mui-workflow-subbox text-[11px]">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold" style={{ color: "var(--color-text)" }}>渲染任务 {view.job.id.slice(0, 8)} · {view.job.status}</span>
                                <Button size="sm" variant="ghost" onClick={() => navigate(`/project/${projectId}/tasks?task=${view.job.id}`)}>查看任务</Button>
                              </div>
                              <div className="mt-0.5" style={{ color: "var(--color-text-dim)" }}>阶段 {view.link.stageKey}{view.link.idempotencyKey ? ` · 幂等键 ${view.link.idempotencyKey}` : ""} · 关联于 {new Date(view.link.linkedAt).toLocaleString()}</div>
                              <div className="mt-0.5" style={{ color: "var(--color-text-dim)" }}>{view.job.progress_stage}{view.job.progress_percent !== null ? ` · ${view.job.progress_percent}%` : ""} · 更新于 {new Date(view.job.updated_at).toLocaleString()}</div>
                              {view.job.error_message && <div className="mt-0.5 break-all" style={{ color: "var(--color-error)" }}>{view.job.error_message}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="mt-2.5 rounded-lg border p-2.5" style={{ borderColor: "var(--color-border)", background: "var(--color-surface)" }}>
                        <div className="mb-1 text-[11px] font-medium" style={{ color: "var(--color-text-muted)" }}>本阶段执行事件 · {stageEvents.length} 条</div>
                        {stageEvents.length ? (
                          <div className="max-h-28 space-y-1.5 overflow-auto">
                            {stageEvents.slice(-8).map((event) => (
                              <div key={event.sequence} className="text-[11px]">
                                <div className="flex flex-wrap justify-between gap-2" style={{ color: "var(--color-text-dim)" }}>
                                  <span>#{event.sequence} · {event.type}</span>
                                  <span>{new Date(event.createdAt).toLocaleString()}</span>
                                </div>
                                <div className="mt-0.5" style={{ color: "var(--color-text-soft)" }}>{event.message}</div>
                              </div>
                            ))}
                          </div>
                        ) : <p className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>暂无该阶段事件。</p>}
                      </div>
                    </div>
                  );
                })}
                {selectedRun.stages.some((stage) => stage.id === "human-review" && stage.status === "completed") && (
                  <div className="mui-help-note">
                    自动处理阶段已完成，交付验收报告仍标记为“待人工验收”。交付物以阶段产物为准：环境与门禁满足时生成剪映原生草稿，否则保留标准化交付包；两者都不代表已完成软件导入、视频渲染或最终导出。
                  </div>
                )}
                <div className="border-t pt-3" style={{ borderColor: "var(--color-border)" }}>
                  <div className="mb-2 text-[12.5px] font-semibold" style={{ color: "var(--color-text)" }}>运行事件</div>
                  {workflowEvents.length === 0 ? (
                    <p className="text-[11.5px]" style={{ color: "var(--color-text-muted)" }}>暂无事件记录。</p>
                  ) : (
                    <div className="max-h-48 space-y-1.5 overflow-auto">
                      {workflowEvents.slice(-30).map((event) => (
                        <div key={event.sequence} className="mui-workflow-subbox text-[11px]">
                          <div className="flex flex-wrap justify-between gap-2" style={{ color: "var(--color-text-dim)" }}>
                            <span>#{event.sequence} · {event.type}{event.stageId ? " / " + event.stageId : ""}</span>
                            <span>{new Date(event.createdAt).toLocaleString()}</span>
                          </div>
                          <div className="mt-0.5" style={{ color: "var(--color-text-soft)" }}>{event.message}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {loading
          ? [0, 1, 2, 3, 4].map((item) => <Skeleton key={item} className="h-24 rounded-xl" />)
          : routes.map((stage) => (
              <div key={stage.key} className="mui-workflow-stage-summary">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold" style={{ color: "var(--color-text)" }}>{stage.title}</span>
                  {stage.state === "done"
                    ? <CheckCircle2 size={16} style={{ color: "var(--color-mint)" }} />
                    : stage.state === "active"
                      ? <span className="h-2 w-2 rounded-full" style={{ background: "var(--color-primary)" }} />
                      : <Circle size={15} style={{ color: "var(--color-border-strong)" }} />}
                </div>
                <div className="mt-1.5 text-[11.5px]" style={{ color: "var(--color-text-muted)" }}>
                  {stage.state === "done" ? "已有真实产出" : stage.state === "active" ? "当前建议推进" : "等待前序阶段"}
                </div>
              </div>
            ))}
      </section>
      <section className="space-y-3">
        <div>
          <h2 className="text-[16px] font-bold" style={{ color: "var(--color-text)" }}>阶段交接与操作入口</h2>
          <p className="mt-1 text-[12.5px]" style={{ color: "var(--color-text-muted)" }}>每个阶段都说明输入、产出、进入条件与失败后的回退方式。</p>
        </div>
        {loading
          ? <div className="space-y-3">{[0, 1, 2, 3, 4].map((item) => <Skeleton key={item} className="h-32 rounded-xl" />)}</div>
          : routes.map((stage) => (
              <article key={stage.key} className="mui-workflow-card grid gap-4 md:grid-cols-[48px_minmax(0,1fr)_auto] md:items-center">
                <div className="grid h-12 w-12 place-items-center rounded-xl" style={{ background: "var(--workspace-tint)", border: "1px solid var(--workspace-border)", color: "var(--color-primary)" }}>
                  <stage.icon size={20} />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-semibold" style={{ color: "var(--color-text)" }}>{stage.title}</h3>
                    <Chip tone={stage.state === "done" ? "mint" : stage.state === "active" ? "primary" : "neutral"}>
                      {stage.state === "done" ? "已有产出" : stage.state === "active" ? "建议下一步" : "待开始"}
                    </Chip>
                  </div>
                  <p className="mt-1 text-[13px]" style={{ color: "var(--color-text-soft)" }}>{stage.description}</p>
                  {stage.guide && <p className="mt-1.5 text-[12px]" style={{ color: "var(--color-text-muted)" }}>{stage.guide.description}</p>}
                  <div
                    className="mt-3 rounded-lg border px-3 py-2 text-[12px]"
                    style={{
                      background: stage.readiness.level === "blocked" ? "var(--notice-bg-danger)" : stage.readiness.level === "attention" ? "var(--notice-bg-warning)" : "var(--workspace-tint)",
                      borderColor: stage.readiness.level === "blocked" ? "var(--notice-border-danger)" : stage.readiness.level === "attention" ? "var(--notice-border-warning)" : "var(--workspace-border)",
                      color: stage.readiness.level === "blocked" ? "var(--color-error)" : stage.readiness.level === "attention" ? "var(--color-warning)" : "var(--color-text)",
                    }}
                  >
                    <span className="font-semibold">{stage.readiness.level === "blocked" ? "前置条件" : stage.readiness.level === "attention" ? "需要留意" : "当前就绪"}</span>
                    <div className="mt-0.5" style={{ color: "var(--color-text-soft)" }}>{stage.readiness.message}</div>
                  </div>
                  <div className="mt-3 grid gap-2 text-[12px] sm:grid-cols-2">
                    <div className="mui-workflow-subbox">
                      <span className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>输入</span>
                      <div className="mt-0.5" style={{ color: "var(--color-text-soft)" }}>{stage.input}</div>
                    </div>
                    <div className="mui-workflow-subbox">
                      <span className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>产出</span>
                      <div className="mt-0.5" style={{ color: "var(--color-text-soft)" }}>{stage.output}</div>
                    </div>
                    <div className="rounded-lg border px-3 py-2" style={{ background: "var(--workspace-tint)", borderColor: "var(--workspace-border)" }}>
                      <span className="text-[11px] font-semibold" style={{ color: "var(--color-primary)" }}>进入条件 / 确认点</span>
                      <div className="mt-0.5" style={{ color: "var(--color-text-soft)" }}>{stage.gate}</div>
                    </div>
                    <div className="rounded-lg border px-3 py-2" style={{ background: "var(--notice-bg-warning)", borderColor: "var(--notice-border-warning)" }}>
                      <span className="text-[11px] font-semibold" style={{ color: "var(--color-warning)" }}>异常恢复</span>
                      <div className="mt-0.5" style={{ color: "var(--color-text-soft)" }}>{stage.recovery}</div>
                    </div>
                  </div>
                </div>
                <Button variant={stage.state === "active" ? "primary" : "default"} size="sm" onClick={() => navigate(`/project/${projectId}/${stage.route}`)}>打开阶段</Button>
              </article>
            ))}
      </section>
      <div className="mui-inline-note" style={{ borderColor: "var(--workspace-border)", color: "var(--color-text-muted)" }}>
        阶段完成状态来自项目统计字段（素材数、识别数、已批准候选、渲染数、导出数）。具体任务状态、QA 结论和审批记录仍以各业务页面与任务中心的详细记录为准。
      </div>
      </>
      )}
      {dialog}
    </div>
  );
}
