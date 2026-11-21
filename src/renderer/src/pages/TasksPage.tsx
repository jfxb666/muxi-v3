import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import {
  AlertTriangle, Ban, FolderOpen, ListChecks, Pause, PlayCircle, RefreshCw, RotateCcw, XCircle,
} from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";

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

function taskTitle(task: TaskRow): string {
  if (task.variant_title) return `${task.variant_title}${task.batch_name ? ` · ${task.batch_name}` : ""}`;
  return task.clip_name || `片段 ${task.clip_id.slice(0, 8)}`;
}

export function TasksPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reviewerLabel, setReviewerLabel] = useState("本地用户");
  const [reviewReason, setReviewReason] = useState("");

  const loadList = useCallback(async () => {
    if (!projectId) return;
    const res = (await window.muxi.tasks.list({ projectId, filter, limit: 200 })) as IpcResult;
    if (!res.ok) {
      setError(res.error || "加载任务失败");
      return;
    }
    setError(null);
    const list = (res.data as TaskRow[]) || [];
    setTasks(list);
    setSelectedId((current) => (current && list.some((task) => task.id === current) ? current : (list[0]?.id ?? null)));
  }, [projectId, filter]);

  const loadDetail = useCallback(async (taskId: string) => {
    const res = (await window.muxi.tasks.detail({ taskId })) as IpcResult;
    if (!res.ok) {
      setError(res.error || "加载任务详情失败");
      setDetail(null);
      return;
    }
    setDetail(res.data as TaskDetail);
  }, []);

  useEffect(() => {
    loadList();
    const timer = setInterval(loadList, 2500);
    return () => clearInterval(timer);
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    loadDetail(selectedId);
    const timer = setInterval(() => loadDetail(selectedId), 2500);
    return () => clearInterval(timer);
  }, [selectedId, loadDetail]);

  const hasActive = useMemo(() => tasks.some((task) => activeStatuses.includes(task.status)), [tasks]);

  const runAction = async (action: "pause" | "resume" | "cancel" | "retry") => {
    if (!selectedId) return;
    setLoading(true);
    setError(null);
    const api = window.muxi.render;
    const res = (action === "pause" ? await api.pause({ jobId: selectedId })
      : action === "resume" ? await api.resume({ jobId: selectedId })
      : action === "cancel" ? await api.cancel({ jobId: selectedId })
      : await api.retry({ jobId: selectedId })) as IpcResult;
    if (!res.ok) setError(res.error || "操作失败");
    await loadList();
    await loadDetail(selectedId);
    setLoading(false);
  };

  const submitApproval = async (decision: "approved" | "rejected") => {
    if (!selectedId) return;
    if (decision === "approved" && detail?.qa?.overall_status !== "passed" && !reviewReason.trim()) {
      setError("QA 未完全通过，批准前请填写接受理由");
      return;
    }
    setLoading(true);
    setError(null);
    const res = (await window.muxi.approvals.create({
      renderJobId: selectedId,
      decision,
      reason: reviewReason.trim() || undefined,
      reviewerLabel: reviewerLabel.trim() || undefined,
    })) as IpcResult;
    setLoading(false);
    if (!res.ok) {
      setError(res.error || "审批失败");
      return;
    }
    setReviewReason("");
    await loadList();
    await loadDetail(selectedId);
  };

  const current = detail?.task ?? tasks.find((task) => task.id === selectedId) ?? null;

  return (
    <div className="mui-standalone-page">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2"><ListChecks size={20} /> 任务中心</h1>
          <p className="text-xs mt-1" style={{ color: "var(--color-text-muted)" }}>
            单片段与批量成片共用同一队列；任务详情包含 QA 结果与完整事件日志。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hasActive && <span className="text-xs" style={{ color: "var(--color-warning)" }}>有任务进行中</span>}
          <button className="flex items-center gap-1.5 px-3 py-1.5 rounded text-sm" style={{ color: "var(--color-text-muted)" }}
            onClick={() => { loadList(); if (selectedId) loadDetail(selectedId); }}>
            <RefreshCw size={14} /> 刷新
          </button>
        </div>
      </div>

      <div className="flex gap-2 mb-4">
        {filters.map((item) => (
          <button
            key={item.key}
            className="px-3 py-1.5 rounded text-xs"
            style={{
              background: filter === item.key ? "var(--color-primary-strong)" : "var(--color-surface)",
              color: filter === item.key ? "white" : "var(--color-text-muted)",
              border: "1px solid var(--color-border)",
            }}
            onClick={() => setFilter(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-4 px-4 py-3 rounded text-sm" style={{ background: "var(--color-error)", color: "white" }}>
          {error}
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="text-center py-16" style={{ color: "var(--color-text-muted)" }}>
          <p className="mb-2">当前筛选下暂无任务</p>
          <p className="text-sm">从“剪辑片段”或“组合编排”启动渲染后，任务会出现在这里。</p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_440px]">
          <div className="space-y-2" data-testid="task-list">
            {tasks.map((task) => {
              const selected = selectedId === task.id;
              return (
                <button
                  key={task.id}
                  className="mui-task-row w-full text-left px-4 py-3 rounded-lg"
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

          <div className="mui-task-detail rounded-lg p-4 h-fit" data-testid="task-detail" style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)" }}>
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
                    <span>{current.error_code}: {current.error_message}</span>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 mb-4">
                  {["queued", "running", "qa_checking"].includes(current.status) && (
                    <>
                      <button disabled={loading} className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                        style={{ color: "var(--color-warning)", border: "1px solid var(--color-warning)" }}
                        onClick={() => runAction("pause")}><Pause size={12} /> 暂停</button>
                      <button disabled={loading} className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                        style={{ color: "var(--color-error)", border: "1px solid var(--color-error)" }}
                        onClick={() => runAction("cancel")}><Ban size={12} /> 取消</button>
                    </>
                  )}
                  {current.status === "paused" && (
                    <>
                      <button disabled={loading} className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                        style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                        onClick={() => runAction("resume")}><PlayCircle size={12} /> 继续</button>
                      <button disabled={loading} className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                        style={{ color: "var(--color-error)", border: "1px solid var(--color-error)" }}
                        onClick={() => runAction("cancel")}><XCircle size={12} /> 取消</button>
                    </>
                  )}
                  {retryStatuses.includes(current.status) && (
                    <button disabled={loading} className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                      style={{ color: "var(--color-warning)", border: "1px solid var(--color-warning)" }}
                      onClick={() => runAction("retry")}><RotateCcw size={12} /> 重试</button>
                  )}
                  {current.status === "completed" && (
                    <button className="flex items-center gap-1 text-xs px-2 py-1 rounded"
                      style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                      onClick={() => window.muxi.shell.showItemInFolder(current.output_path)}>
                      <FolderOpen size={12} /> 打开文件位置
                    </button>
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
                          className="w-full px-2.5 py-1.5 rounded text-xs outline-none"
                          style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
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
                          className="w-full px-2.5 py-1.5 rounded text-xs outline-none"
                          style={{ background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}
                          value={reviewReason}
                          maxLength={500}
                          placeholder="例如：字幕贴边已人工确认可接受"
                          onChange={(event) => setReviewReason(event.target.value)}
                        />
                      </div>
                      <div className="flex gap-2">
                        <button disabled={loading} className="text-xs px-2 py-1 rounded"
                          style={{ color: "var(--color-mint)", border: "1px solid var(--color-mint)" }}
                          onClick={() => submitApproval("approved")}>批准交付</button>
                        <button disabled={loading} className="text-xs px-2 py-1 rounded"
                          style={{ color: "var(--color-warning)", border: "1px solid var(--color-warning)" }}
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
    </div>
  );
}
