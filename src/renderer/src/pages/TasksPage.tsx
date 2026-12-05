import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle, Ban, FolderOpen, ListChecks, Pause, PlayCircle, RefreshCw, RotateCcw, XCircle,
} from "lucide-react";
import { ConfirmDialog } from "../components/ui";
import { StatusBadge } from "../components/StatusBadge";
import { ErrorBanner, PageHeader, Panel, PanelHead, cx } from "../components/ui";
import { ProjectDeliverySummaryCard } from "../components/ProjectDeliverySummaryCard";
import { firstFailedRender, renderFocusText } from "../lib/render-failure-focus";
import { renderErrorLine } from "../lib/render-error-advice";
import { filterTasksByVariant, variantFilterLabel } from "../lib/delivery-task-link";

interface TaskRow {
  id: string;
  project_id: string;
  clip_id: string;
  clip_name: string;
  asset_path: string | null;
  output_path: string;
  status: string;
  progress_stage: string;
  progress_percent: number;
  error_code: string | null;
  error_message: string | null;
  variant_id: string | null;
  variant_title: string | null;
  batch_id: string | null;
  batch_name: string | null;
  qa_status: string | null;
  approval_decision: string | null;
  event_count: number;
  created_at: string;
  updated_at: string;
}

interface QaCheck {
  checkId: string;
  category: string;
  severity: string;
  status: string;
  observedValue: string;
  expectedRange: string;
  message: string;
  recommendedAction: string;
}

interface TaskEvent {
  id: number;
  sequence: number;
  event_type: string;
  stage: string | null;
  progress: number | null;
  message: string | null;
  created_at: string;
}

interface TaskDetail {
  task: TaskRow;
  qa: { id: string; overall_status: string; checks: QaCheck[]; created_at: string } | null;
  resources: {
    cpuCoreSecondsMin: number;
    cpuCoreSecondsMax: number;
    memoryMbMin: number;
    memoryMbMax: number;
    diskMb: number;
    recommendedConcurrency: number;
    baseline: string;
    assumptions: string[];
  } | null;
  approvals: Array<{
    id: string;
    decision: string;
    reason: string | null;
    reviewer_label: string | null;
    qa_report_id: string | null;
    invalidated_at: string | null;
    invalidated_reason: string | null;
    created_at: string;
  }>;
  events: TaskEvent[];
  workflowLink: {
    linkId: string;
    workflowRunId: string;
    workflowStageId: string;
    stageKey: string;
    idempotencyKey: string | null;
    linkedAt: string;
    run: { id: string; projectId: string; title: string; status: string; workflowId: string; workflowVersion: string };
    stage: { rowId: string; stageKey: string; title: string; status: string; attempt: number };
  } | null;
}

type IpcResult = { ok: boolean; data?: unknown; error?: string };
type Filter = "all" | "active" | "failed" | "done";

const filters: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "全部" },
  { key: "active", label: "进行中" },
  { key: "failed", label: "失败/取消" },
  { key: "done", label: "已完成" },
];

const activeStatuses = ["queued", "running", "qa_checking", "paused"];
const retryStatuses = ["failed", "qa_failed", "cancelled"];

function formatTime(value: string): string {
  return value.slice(0, 19).replace("T", " ");
}

// 自动刷新只在真实数据变化时才更新状态（JSON 比较足够覆盖行内字段的增改）。
function sameRows(previous: TaskRow[], next: TaskRow[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  return previous.every((row, index) => JSON.stringify(row) === JSON.stringify(next[index]));
}

function sameDetail(previous: TaskDetail, next: TaskDetail): boolean {
  return JSON.stringify(previous) === JSON.stringify(next);
}

function taskTitle(task: TaskRow): string {
  if (task.variant_title) return `${task.variant_title}${task.batch_name ? ` · ${task.batch_name}` : ""}`;
  return task.clip_name || `片段 ${task.clip_id.slice(0, 8)}`;
}

export function TasksPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // 支持从渲染任务页「查看任务详情」跳转定位：?task=<renderJobId>（任务 id 与渲染任务 id 一致）。
  const [selectedId, setSelectedId] = useState<string | null>(() => searchParams.get("task"));
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  // 从导出页带过来「只看该方案」（§25.152）。
  const [variantFilter, setVariantFilter] = useState<string>(() => searchParams.get("variant") ?? "");
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reviewerLabel, setReviewerLabel] = useState("本地用户");
  const [reviewReason, setReviewReason] = useState("");
  const activeProjectIdRef = useRef(projectId);
  activeProjectIdRef.current = projectId;

  // B-04：请求序号 + 卸载保护。
  // - 只应用最新一次请求的结果，避免快速切换筛选/选中时旧响应覆盖新响应；
  // - 数据未变化时跳过 setState，减少自动刷新造成的无效重渲染；
  // - 组件卸载后不再写状态。
  const listSeqRef = useRef(0);
  const loadList = useCallback(async () => {
    if (!projectId) return;
    const seq = ++listSeqRef.current;
    const res = (await window.muxi.tasks.list({ projectId, filter, limit: 200 })) as IpcResult;
    if (seq !== listSeqRef.current) return;
    if (activeProjectIdRef.current !== projectId) return;
    if (!res.ok) {
      setError(res.error || "加载任务失败");
      return;
    }
    setError(null);
    const list = ((res.data as TaskRow[]) || []).filter((task) => task.project_id === projectId);
    setTasks((previous) => {
      if (sameRows(previous, list)) return previous;
      return list;
    });
    setSelectedId((current) => (current && list.some((task) => task.id === current) ? current : (list[0]?.id ?? null)));
  }, [projectId, filter]);

  const detailSeqRef = useRef(0);
  const loadDetail = useCallback(async (taskId: string) => {
    const seq = ++detailSeqRef.current;
    const res = (await window.muxi.tasks.detail({ taskId })) as IpcResult;
    if (seq !== detailSeqRef.current) return;
    if (activeProjectIdRef.current !== projectId || !res.ok) {
      if (!res.ok && activeProjectIdRef.current === projectId) setError(res.error || "加载任务详情失败");
      if (activeProjectIdRef.current === projectId) setDetail(null);
      return;
    }
    const next = res.data as TaskDetail;
    if (next?.task?.id !== taskId || next.task.project_id !== projectId) {
      setDetail(null);
      setError("任务详情与当前项目不匹配，已忽略该记录。");
      return;
    }
    setDetail((previous) => (previous && sameDetail(previous, next) ? previous : next));
  }, [projectId]);

  useEffect(() => {
    setTasks([]);
    setDetail(null);
    setSelectedId(searchParams.get("task"));
    setFilter("all");
    setQuery("");
    setError(null);
    setLoading(false);
  }, [projectId, searchParams]);

  useEffect(() => {
    let cancelled = false;
    loadList();
    const timer = setInterval(() => { if (!cancelled) void loadList(); }, 2500);
    return () => {
      cancelled = true;
      listSeqRef.current += 1; // 使仍在途的旧筛选请求作废。
      clearInterval(timer);
    };
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      detailSeqRef.current += 1; // 使仍在途的旧详情请求作废。
      setDetail(null);
      return;
    }
    let cancelled = false;
    void loadDetail(selectedId);
    const timer = setInterval(() => { if (!cancelled) void loadDetail(selectedId); }, 2500);
    return () => {
      cancelled = true;
      detailSeqRef.current += 1;
      clearInterval(timer);
    };
  }, [selectedId, loadDetail]);

  const hasActive = useMemo(() => tasks.some((task) => activeStatuses.includes(task.status)), [tasks]);
  const visibleTasks = useMemo(() => {
    const scoped = filterTasksByVariant(tasks, variantFilter);
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return scoped;
    return scoped.filter((task) => [taskTitle(task), task.id, task.status, task.progress_stage, task.error_code || "", task.error_message || "", task.output_path, task.variant_title || "", task.batch_name || ""]
      .some((value) => value.toLocaleLowerCase().includes(normalized)));
  }, [tasks, query, variantFilter]);
  const focusTask = useMemo(() => firstFailedRender(tasks), [tasks]);
  const taskSummary = useMemo(() => ({
    active: tasks.filter((task) => activeStatuses.includes(task.status)).length,
    failed: tasks.filter((task) => retryStatuses.includes(task.status)).length,
    completed: tasks.filter((task) => task.status === "completed").length,
  }), [tasks]);

  // C-01：取消任务改用共享 ConfirmDialog（原 window.confirm）。取消无副作用。
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);

  const requestAction = (action: "pause" | "resume" | "cancel" | "retry") => {
    if (action === "cancel") {
      setCancelBusy(false);
      setCancelConfirm(true);
      return;
    }
    void runAction(action);
  };

  const confirmCancelAction = async () => {
    if (cancelBusy || !selectedId) return;
    setCancelBusy(true);
    await runAction("cancel");
    setCancelBusy(false);
    setCancelConfirm(false);
  };
  const runAction = async (action: "pause" | "resume" | "cancel" | "retry") => {
    if (!selectedId) return;

    setLoading(true);
    setError(null);
    const actionProjectId = projectId;
    const actionTaskId = selectedId;
    const api = window.muxi.render;
    const res = (action === "pause" ? await api.pause({ jobId: selectedId })
      : action === "resume" ? await api.resume({ jobId: selectedId })
      : action === "cancel" ? await api.cancel({ jobId: selectedId })
      : await api.retry({ jobId: selectedId })) as IpcResult;
    if (activeProjectIdRef.current !== actionProjectId) return;
    if (!res.ok) setError(res.error || "操作失败");
    await loadList();
    if (activeProjectIdRef.current === actionProjectId && selectedId === actionTaskId) await loadDetail(actionTaskId);
    if (activeProjectIdRef.current === actionProjectId) setLoading(false);
  };

  const submitApproval = async (decision: "approved" | "rejected") => {
    if (!selectedId) return;
    if (decision === "approved" && detail?.qa?.overall_status !== "passed" && !reviewReason.trim()) {
      setError("QA 未完全通过，批准前请填写接受理由");
      return;
    }
    const actionProjectId = projectId;
    const actionTaskId = selectedId;
    setLoading(true);
    setError(null);
    const res = (await window.muxi.approvals.create({
      renderJobId: actionTaskId,
      decision,
      reason: reviewReason.trim() || undefined,
      reviewerLabel: reviewerLabel.trim() || undefined,
    })) as IpcResult;
    if (activeProjectIdRef.current !== actionProjectId) return;
    setLoading(false);
    if (!res.ok) {
      setError(res.error || "审批失败");
      return;
    }
    setReviewReason("");
    await loadList();
    if (activeProjectIdRef.current === actionProjectId && selectedId === actionTaskId) await loadDetail(actionTaskId);
  };

  const current = detail?.task ?? tasks.find((task) => task.id === selectedId) ?? null;

  return (
    <div className="mui-page mui-page-tight mui-task-page">
      <PageHeader
        helpArticleId="render-qa-approval"
        eyebrow="执行控制台"
        icon={ListChecks}
        title="任务中心"
        subtitle="单片段与批量成片共用同一队列；任务执行、QA 与人工批准是三条独立状态。自动刷新不会清除你的选择与未提交输入。"
        actions={(
          <>
            {hasActive && <span className="text-xs" style={{ color: "var(--color-warning)" }}>有任务进行中</span>}
            <button className="mui-btn" onClick={() => { loadList(); if (selectedId) loadDetail(selectedId); }}>
              <RefreshCw size={13} /> 刷新
            </button>
          </>
        )}
      />

      <section className="mui-task-queue-tools mui-task-command mb-4 space-y-3">
        <div className="grid grid-cols-3 gap-2">
          <div className="mui-card-flat px-3 py-2"><div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>进行中</div><div className="mt-0.5 text-lg font-semibold tabular-nums">{taskSummary.active}</div></div>
          <div className="mui-card-flat px-3 py-2"><div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>失败 / 取消</div><div className="mt-0.5 text-lg font-semibold tabular-nums">{taskSummary.failed}</div></div>
          <div className="mui-card-flat px-3 py-2"><div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>已完成</div><div className="mt-0.5 text-lg font-semibold tabular-nums">{taskSummary.completed}</div></div>
        </div>
        {focusTask && (
          <button
            data-testid="focus-render-failure"
            className="mui-btn mui-btn-ghost h-7 px-2.5 text-[10px]"
            onClick={() => {
              setFilter("failed");
              setSelectedId(focusTask.id);
            }}
          >
            {renderFocusText(focusTask)}
          </button>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-1 gap-1.5">
            {filters.map((item) => (
              <button key={item.key} className={cx("mui-tab", filter === item.key && "is-active")} onClick={() => setFilter(item.key)}>{item.label}</button>
            ))}
          </div>
          <input className="mui-input min-w-[180px] flex-1 sm:max-w-[320px]" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索任务、方案、批次或错误…" aria-label="搜索当前任务列表" />
        </div>
        <div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>当前筛选载入 {tasks.length} 条 · 匹配 {visibleTasks.length} 条 · 每 2.5 秒自动同步</div>
        {variantFilter && (
          <button
            type="button"
            className="ml-2 inline-flex items-center gap-1 text-[10px]"
            style={{ color: "var(--color-accent)" }}
            onClick={() => setVariantFilter("")}
            data-testid="task-variant-filter"
          >
            {variantFilterLabel(visibleTasks.length)} · 清除
          </button>
        )}
      </section>

      {error && <ErrorBanner onClose={() => setError(null)} helpArticleId="troubleshooting-render-failed">{error}</ErrorBanner>}

      {projectId && <ProjectDeliverySummaryCard projectId={projectId} renderFailed={taskSummary.failed} />}

      {visibleTasks.length === 0 ? (
        <Panel padded>
          <div className="mui-empty">
            <ListChecks size={24} strokeWidth={1.5} style={{ opacity: 0.55 }} />
            <div className="text-[12px] font-medium">{query.trim() ? "没有匹配的任务" : "当前筛选下暂无任务"}</div>
            <div className="text-[11px] max-w-[320px]">{query.trim() ? "试试任务名称、方案、批次、任务 ID 或错误信息中的其他关键词。" : "从「剪辑片段」或「组合编排」启动渲染后，任务会出现在这里。"}</div>
          </div>
        </Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,440px)]">
          <div className="space-y-2 min-w-0" data-testid="task-list">
            {visibleTasks.map((task) => {
              const selected = selectedId === task.id;
              return (
                <button
                  key={task.id}
                  className="mui-task-row w-full text-left px-4 py-3"
                  style={{
                    background: selected ? "var(--color-surface-raised)" : "var(--color-surface)",
                    border: `1px solid ${selected ? "var(--color-primary)" : "var(--color-border)"}`,
                  }}
                  onClick={() => setSelectedId(task.id)}
                >
                  <div className="flex items-center justify-between gap-3 mb-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[11px] px-1.5 py-0.5 rounded flex-shrink-0"
                        style={{ background: "var(--color-surface-raised)", color: task.batch_id ? "var(--color-accent)" : "var(--color-text-muted)" }}>
                        {task.batch_id ? "批量成片" : "单片段"}
                      </span>
                      <span className="text-sm font-medium truncate">{taskTitle(task)}</span>
                    </div>
                    <StatusBadge status={task.status} />
                  </div>
                  <div className="flex items-center gap-3 text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                    <span>{formatTime(task.created_at)}</span>
                    <span>{task.progress_stage} · {task.progress_percent.toFixed(0)}%</span>
                    <span>{task.event_count} 条日志</span>
                    {task.qa_status && <span>QA: {task.qa_status}</span>}
                  </div>
                  {activeStatuses.includes(task.status) && (
                    <div className="mt-2 h-1 rounded-full overflow-hidden" style={{ background: "var(--color-border)" }}>
                      <div className="h-full rounded-full" style={{ width: `${task.progress_percent}%`, background: "var(--color-primary)" }} />
                    </div>
                  )}
                  {task.error_message && (
                    <div className="mt-1 text-[11px] truncate" style={{ color: "var(--color-error)" }}>
                      {task.error_code}: {task.error_message}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          <div className="mui-task-detail mui-task-inspector p-4 min-w-0" data-testid="task-detail" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
            {!current ? (
              <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>选择左侧任务查看详情。</p>
            ) : (
              <>
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="min-w-0">
                    <div className="font-medium text-sm break-words">{taskTitle(current)}</div>
                    <div className="text-[11px] mt-1" style={{ color: "var(--color-text-muted)" }}>
                      {current.batch_id ? "批量成片" : "单片段渲染"} · {formatTime(current.created_at)}
                    </div>
                  </div>
                  <StatusBadge status={current.status} />
                </div>

                <div className="text-xs space-y-1 mb-3" style={{ color: "var(--color-text-muted)" }}>
                  <div className="break-all">输出：{current.output_path}</div>
                  {current.asset_path && <div className="break-all">素材：{current.asset_path}</div>}
                  <div>阶段：{current.progress_stage} · {current.progress_percent.toFixed(1)}%</div>
                  {current.approval_decision && <div>交付决策：{current.approval_decision}</div>}
                </div>
                <section className="mui-task-provenance mb-3 rounded-lg border p-3 space-y-2" style={{borderColor:"var(--color-border)",background:"var(--color-surface-raised)"}}>
                  <div className="text-[11px] font-semibold" style={{color:"var(--color-text)"}}>任务来源与交付产物</div>
                  <div className="grid grid-cols-2 gap-2 text-[10px]" style={{color:"var(--color-text-muted)"}}>
                    <div><span style={{color:"var(--color-text-dim)"}}>来源类型</span><div className="mt-0.5">{current.batch_id ? "批量方案渲染" : "单片段渲染"}</div></div>
                    <div><span style={{color:"var(--color-text-dim)"}}>片段记录</span><div className="mt-0.5 break-all">{current.clip_id || "—"}</div></div>
                    {current.batch_id && <div><span style={{color:"var(--color-text-dim)"}}>批次 ID</span><div className="mt-0.5 break-all">{current.batch_id}</div></div>}
                    {current.variant_id && <div><span style={{color:"var(--color-text-dim)"}}>方案 ID</span><div className="mt-0.5 break-all">{current.variant_id}</div></div>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {detail?.workflowLink ? <button className="mui-btn !py-1 !text-[11px]" onClick={() => navigate(`/project/${projectId}/workflow?workflowRunId=${detail.workflowLink!.workflowRunId}`)}><FolderOpen size={12}/>来源工作流：{detail.workflowLink.run.title || detail.workflowLink.workflowRunId.slice(0,8)} / 阶段 {detail.workflowLink.stageKey}</button> : <span className="text-[10px]" style={{color:"var(--color-text-dim)"}}>历史任务（无工作流阶段关联）</span>}
                    {(current.variant_id || current.batch_id) && <button className="mui-btn !py-1 !text-[11px]" onClick={() => navigate(`/project/${projectId}/composition`)}><FolderOpen size={12}/>查看组合编排来源</button>}
                    {current.status === "completed" && current.output_path && <button className="mui-btn !py-1 !text-[11px]" onClick={() => window.muxi.shell.showItemInFolder(current.output_path)}><FolderOpen size={12}/>定位产物文件</button>}
                  </div>
                </section>

                {detail?.resources && (
                  <div className="mui-task-resources mb-3 px-3 py-2 rounded text-[11px]" data-testid="task-resources"
                    style={{ background: "var(--color-surface-raised)" }}>
                    <div className="font-medium mb-1" style={{ color: "var(--color-text)" }}>资源估算</div>
                    <div style={{ color: "var(--color-text-muted)" }}>
                      CPU {detail.resources.cpuCoreSecondsMin}–{detail.resources.cpuCoreSecondsMax} 核·秒 ·
                      内存 {detail.resources.memoryMbMin}–{detail.resources.memoryMbMax} MB ·
                      磁盘约 {detail.resources.diskMb} MB · 建议并发 {detail.resources.recommendedConcurrency}
                    </div>
                    <div className="mt-1" style={{ color: "var(--color-text-muted)" }}>
                      {detail.resources.baseline}；{detail.resources.assumptions.join("；")}
                    </div>
                  </div>
                )}

                {current.error_message && (
                  <div className="mb-3 px-3 py-2 rounded text-xs flex gap-2" style={{ background: "var(--color-surface-raised)", color: "var(--color-error)" }}>
                    <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
                    <span>
                      {current.error_code}: {current.error_message}
                      {(() => {
                        const advice = renderErrorLine(current.error_message ?? "");
                        if (!advice) return null;
                        return (
                          <span data-testid="render-error-advice" className="mt-1 block" style={{ color: "var(--color-text-dim)" }}>
                            {advice}
                          </span>
                        );
                      })()}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 mb-4">
                  {["queued", "running", "qa_checking"].includes(current.status) && (
                    <>
                      <button disabled={loading} className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-warning)" }}
                        onClick={() => runAction("pause")}><Pause size={12} /> 暂停</button>
                      <button disabled={loading} className="mui-btn mui-btn-danger !py-1 !text-[11px]"
                        onClick={() => requestAction("cancel")}><Ban size={12} /> 取消</button>
                    </>
                  )}
                  {current.status === "paused" && (
                    <>
                      <button disabled={loading} className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-mint)" }}
                        onClick={() => runAction("resume")}><PlayCircle size={12} /> 继续</button>
                      <button disabled={loading} className="mui-btn mui-btn-danger !py-1 !text-[11px]"
                        onClick={() => requestAction("cancel")}><XCircle size={12} /> 取消</button>
                    </>
                  )}
                  {retryStatuses.includes(current.status) && (
                    <button disabled={loading} className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-warning)" }}
                      onClick={() => runAction("retry")}><RotateCcw size={12} /> 重试</button>
                  )}
                  {current.variant_id && (
                    <button className="mui-btn !py-1 !text-[11px]" onClick={() => navigate(`/project/${projectId}/composition`)}>
                      <FolderOpen size={12} /> 返回组合编排
                    </button>
                  )}
                  {current.status === "completed" && (
                    <>
                      <button className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-mint)" }}
                        onClick={() => window.muxi.shell.showItemInFolder(current.output_path)}>
                        <FolderOpen size={12} /> 打开文件位置
                      </button>
                      <button className="mui-btn !py-1 !text-[11px]" onClick={() => navigate(`/project/${projectId}/export?renderJobId=${encodeURIComponent(current.id)}`)}>
                        查看导出资格
                      </button>
                    </>
                  )}
                </div>

                <div className="mb-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium">QA 结果</span>
                    {detail?.qa && <StatusBadge status={detail.qa.overall_status} />}
                  </div>
                  {!detail?.qa ? (
                    <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>该任务尚无 QA 报告。</p>
                  ) : (
                    <div className="space-y-1.5">
                      {detail.qa.checks.map((check) => (
                        <div key={check.checkId} className="px-2.5 py-2 rounded text-[11px]"
                          style={{ background: "var(--color-surface-raised)" }}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium">{check.checkId}</span>
                            <StatusBadge status={check.status} />
                          </div>
                          <div style={{ color: "var(--color-text-muted)" }}>
                            {check.observedValue}{check.expectedRange ? ` / 预期 ${check.expectedRange}` : ""}
                          </div>
                          {check.message && <div className="mt-0.5">{check.message}</div>}
                          {check.recommendedAction && (
                            <div className="mt-0.5" style={{ color: "var(--color-warning)" }}>建议：{check.recommendedAction}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mb-4" data-testid="task-approval">
                  <div className="text-xs font-medium mb-2">人工交付审核</div>
                  {(detail?.approvals ?? []).length > 0 ? (
                    <div className="space-y-1.5 mb-2">
                      {(detail?.approvals ?? []).map((approval) => (
                        <div key={approval.id} className="px-2.5 py-2 rounded text-[11px]" style={{ background: "var(--color-surface-raised)", opacity: approval.invalidated_at ? 0.7 : 1 }}>
                          <div className="flex items-center justify-between gap-2">
                            <span style={{ color: approval.invalidated_at ? "var(--color-text-muted)" : approval.decision === "approved" ? "var(--color-mint)" : "var(--color-warning)" }}>
                              {approval.invalidated_at ? "已失效" : approval.decision === "approved" ? "已批准交付" : "已退回修改"}
                            </span>
                            <span style={{ color: "var(--color-text-muted)" }}>{formatTime(approval.created_at)}</span>
                          </div>
                          <div style={{ color: "var(--color-text-muted)" }}>
                            审核人：{approval.reviewer_label || "未记录"}
                            {approval.reason ? ` · 理由：${approval.reason}` : ""}
                          </div>
                          {approval.invalidated_at && (
                            <div style={{ color: "var(--color-warning)" }}>
                              失效原因：{approval.invalidated_reason || "渲染或 QA 已变化，需重新审批"}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] mb-2" style={{ color: "var(--color-text-muted)" }}>尚无人工审核记录。</p>
                  )}
                  {current.status === "completed" ? (
                    <div className="space-y-2">
                      <div>
                        <label htmlFor="reviewer-label" className="block text-[11px] mb-1" style={{ color: "var(--color-text-muted)" }}>审核人</label>
                        <input
                          id="reviewer-label"
                          className="mui-input !py-1.5 !text-xs"
                          value={reviewerLabel}
                          maxLength={80}
                          onChange={(event) => setReviewerLabel(event.target.value)}
                        />
                      </div>
                      <div>
                        <label htmlFor="review-reason" className="block text-[11px] mb-1" style={{ color: "var(--color-text-muted)" }}>
                          审批理由（QA 警告时批准必填）
                        </label>
                        <input
                          id="review-reason"
                          className="mui-input !py-1.5 !text-xs"
                          value={reviewReason}
                          maxLength={500}
                          placeholder="例如：字幕贴边已人工确认可接受"
                          onChange={(event) => setReviewReason(event.target.value)}
                        />
                      </div>
                      <div className="flex gap-2">
                        <button disabled={loading} className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-mint)" }}
                          onClick={() => submitApproval("approved")}>批准交付</button>
                        <button disabled={loading} className="mui-btn !py-1 !text-[11px]" style={{ color: "var(--color-warning)" }}
                          onClick={() => submitApproval("rejected")}>退回修改</button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                      {current.status === "qa_failed" ? "QA 存在阻断项，不能批准交付。" : "任务完成后可进行人工批准。"}
                    </p>
                  )}
                </div>

                <div>
                  <div className="text-xs font-medium mb-2">事件日志（{detail?.events.length ?? current.event_count}）</div>
                  <div className="max-h-64 overflow-auto space-y-1 pr-1">
                    {(detail?.events ?? []).map((event) => (
                      <div key={event.id} className="text-[11px] px-2 py-1.5 rounded" style={{ background: "var(--color-surface-raised)" }}>
                        <div className="flex items-center justify-between gap-2" style={{ color: "var(--color-text-muted)" }}>
                          <span>#{event.sequence} {event.event_type}{event.stage ? ` / ${event.stage}` : ""}</span>
                          <span>{formatTime(event.created_at)}</span>
                        </div>
                        {event.message && <div className="mt-0.5 break-words">{event.message}</div>}
                      </div>
                    ))}
                    {detail && detail.events.length === 0 && (
                      <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>暂无事件记录。</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {cancelConfirm && (
        <ConfirmDialog
          open
          onCancel={() => { if (!cancelBusy) setCancelConfirm(false); }}
          onConfirm={() => void confirmCancelAction()}
          busy={cancelBusy}
          title="取消任务"
          confirmLabel="取消任务"
          busyLabel="取消中…"
          description="确定取消该任务吗？未完成的渲染会停止，已生成的临时文件将被清理；任务可重试重新发起。已完成的任务不受影响。"
        />
      )}
    </div>
  );
}