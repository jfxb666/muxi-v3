import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowRight, Bot, CheckCircle2, FolderOpen, Loader2, RefreshCw,
  ScanSearch, Send, Settings2, Sparkles, Workflow, Film, ShieldCheck,
} from "lucide-react";
import { Button, Chip, PageHeader, useConfirmRequest } from "../components/ui";
import { nextStepAction, productionStages, stageReadiness, workflowProgress, STAGE_PAGE_ROUTES, type AssistantOverview } from "../lib/next-step";
import { formatWorkflowStageDuration } from "../lib/workflow-duration";
import { trimChatHistory } from "../lib/chat-history";

type AgentRoute =
  | "projects" | "assets" | "analysis" | "candidates"
  | "composition" | "tasks" | "export" | "settings" | "none";
type AgentAction = "scan_assets" | "prepare_local_evidence" | "start_short_drama_workflow" | "none";
type AgentReply = {
  reply: string;
  nextRoute: AgentRoute;
  suggestedAction: AgentAction;
  actionReason: string;
  providerReady: boolean;
  run?: AgentRunSnapshot | null;
  workflowRun?: { id: string; status: string } | null;
  proposal?: { kind: "scan_assets" | "prepare_local_evidence" | "short_drama_batch_edit"; label: string; blockedReason?: string } | null;
};
type IpcResult<T = unknown> = { ok: boolean; data?: T; error?: string };
type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  suggestion?: AgentReply;
};
interface ProjectOverview extends AssistantOverview {
  id: string;
  name: string;
  root_status: string;
  rights_confirmed_at: string | null;
}
interface WorkflowMaintenanceStage {
  runId: string; stageId: string; status: string; attempt: number;
  startedAt: string | null; finishedAt: string | null; dependencies: string[];
  error: string | null; validation: { status?: string; summary?: string; checks?: Array<{ id: string; passed: boolean; message: string; evidenceRefs?: string[] }> } | null;
  artifacts: Array<{ key: string; uri: string; sha256: string | null; sizeBytes: number | null; mediaType: string; sourceFingerprint: string | null; stageConfigHash: string | null; producerVersion: string | null; metadata: Record<string, unknown> }>;
}
interface WorkflowMaintenanceData { artifactCount: number; referencedBytes: number; reusedArtifactCount: number; stages: WorkflowMaintenanceStage[]; }
interface WorkflowMaintenanceSnapshot extends WorkflowMaintenanceData { projectId: string; }
interface WorkflowRunStageSnapshot {
  id: string; title: string; dependsOn: string[];
  status: "pending" | "ready" | "running" | "completed" | "failed" | "blocked" | "skipped";
  attempt: number; startedAt: string | null; finishedAt: string | null; error: string | null;
  validation: { status?: string; summary?: string } | null;
  artifacts: Array<{ key: string; uri: string; mediaType: string; sha256?: string; sizeBytes?: number; metadata?: Record<string, unknown> }>;
}
interface WorkflowRunSnapshot {
  id: string; projectId: string; title: string; status: string; createdAt: string; updatedAt: string;
  currentStageId: string | null; stages: WorkflowRunStageSnapshot[];
}
interface WorkflowEventSnapshot {
  sequence: number; type: string; stageId: string | null; message: string; createdAt: string; payload?: unknown;
}
interface ArtifactGcPreview { scanned: number; orphaned: number; removed: number; bytes: number; digest: string; token: string; expiresAt: string; }
interface ArtifactGcRunResult { status: "deleted" | "partial" | "stale-preview" | "expired-preview"; scanned: number; orphaned: number; removed: number; failed: number; bytes: number; reclaimedBytes: number; preview: ArtifactGcPreview | null; }
const WORKFLOW_STAGE_LABELS: Record<string, string> = { pending:"待执行",ready:"就绪",running:"执行中",completed:"已完成",failed:"失败",blocked:"已阻止",skipped:"已跳过" };
function formatBytes(value:number):string { if(!Number.isFinite(value)||value<=0)return "0 B";const units=["B","KB","MB","GB"];let size=value,index=0;while(size>=1024&&index<units.length-1){size/=1024;index++;}return size.toFixed(index?1:0)+" "+units[index]; }

interface AgentRunSnapshot {
  id: string;
  projectId: string;
  tool: "scan_project" | "prepare_local_evidence";
  status: "queued" | "running" | "completed" | "completed_with_errors" | "cancelled" | "failed";
  progress: number;
  currentStep: string;
  result?: Record<string, number>;
  error?: string;
  events: Array<{ id: string; at: string; type: string; message: string; progress?: number }>;
}

const QUICK_PROMPTS = [
  "带我完成第一条成片",
  "扫描并整理这个项目里的视频",
  "分析素材，帮我寻找高光片段",
  "告诉我项目现在卡在哪里",
];

const ROUTE_LABELS: Record<AgentRoute, string> = {
  projects: "项目总览",
  assets: "素材管理",
  analysis: "AI 识别",
  candidates: "高光审核",
  composition: "组合编排",
  tasks: "任务中心",
  export: "导出成片",
  settings: "设置",
  none: "当前页面",
};

const RUN_STATUS_LABELS: Record<AgentRunSnapshot["status"], string> = {
  queued: "排队中",
  running: "执行中",
  completed: "已完成",
  completed_with_errors: "部分失败",
  cancelled: "已停止",
  failed: "失败",
};

const RUN_RESULT_LABELS: Record<string, string> = {
  discovered: "发现",
  imported: "新增",
  updated: "更新",
  skipped: "跳过",
  failed: "失败",
  sceneDone: "场景证据就绪",
  sceneFallback: "场景检测回退",
  sceneFrameWarnings: "关键帧失败",
  transcriptDone: "新转写",
  transcriptCached: "缓存转写",
  transcriptNoSegments: "无有效对白",
  skippedNoAudio: "无音轨",
  skippedAsrUnavailable: "ASR 未就绪",
  total: "素材总数",
};

function makeMessage(role: ChatMessage["role"], text: string, suggestion?: AgentReply): ChatMessage {
  return { id: crypto.randomUUID(), role, text, suggestion };
}

export function AgentPage() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [activeTaskCount, setActiveTaskCount] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    makeMessage(
      "assistant",
      "你好，我是小幕。你不需要先学会所有页面，直接告诉我想完成什么就好。我会先看项目进度，再安排下一步。你明确要求扫描或本地分析时，我可以自动执行这些低风险本地任务；云端费用、人工审核和最终交付仍由你把关。"
    ),
  ]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const [agentRun, setAgentRun] = useState<AgentRunSnapshot | null>(null);
  const [workflowMaintenance, setWorkflowMaintenance] = useState<WorkflowMaintenanceSnapshot | null>(null);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunSnapshot[]>([]);
  const [selectedWorkflowRunId, setSelectedWorkflowRunId] = useState("");
  const [workflowEvents, setWorkflowEvents] = useState<WorkflowEventSnapshot[]>([]);
  const [gcPreview, setGcPreview] = useState<{ projectId: string; preview: ArtifactGcPreview } | null>(null);
  const maintenanceLoadSequence = useRef(0);
  const workflowLoadSequence = useRef(0);
  const reportedAgentRunRef = useRef("");
  const overviewLoadSequence = useRef(0);
  const runPollSequence = useRef(0);
  const chatRequestSequence = useRef(0);
  const activeProjectIdRef = useRef(projectId);
  activeProjectIdRef.current = projectId;
  const activeWorkflowMaintenance = workflowMaintenance?.projectId === projectId ? workflowMaintenance : null;
  const activeGcPreview = gcPreview?.projectId === projectId ? gcPreview.preview : null;
  const { confirm, dialog } = useConfirmRequest();
  const [maintenanceBusy, setMaintenanceBusy] = useState(false);
  const [workflowCreateBusy, setWorkflowCreateBusy] = useState(false);
  const [maintenanceNotice, setMaintenanceNotice] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [selectedWorkflowRun, setSelectedWorkflowRun] = useState("");

  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadOverview = async (targetProjectId = projectId) => {
    if (!targetProjectId || targetProjectId !== activeProjectIdRef.current) { setActiveTaskCount(null); return; }
    const requestSequence = ++overviewLoadSequence.current;
    const [result, tasksRaw] = await Promise.all([
      window.muxi.projects.overviews() as Promise<IpcResult<ProjectOverview[]>>,
      window.muxi.tasks.list({ projectId: targetProjectId, filter: "active", limit: 500 }).catch(() => null),
    ]);
    if (requestSequence !== overviewLoadSequence.current || activeProjectIdRef.current !== targetProjectId) return;
    const tasksResult = tasksRaw as IpcResult<Array<{ status: string }>> | null;
    setActiveTaskCount(tasksResult?.ok ? tasksResult.data?.length ?? 0 : null);
    if (result.ok && result.data) {
      setOverview(result.data.find((row) => row.id === targetProjectId) || null);
      const runsResult = (await window.muxi.ai.listRuns({ projectId: targetProjectId })) as IpcResult<AgentRunSnapshot[]>;
      if (requestSequence !== overviewLoadSequence.current || activeProjectIdRef.current !== targetProjectId) return;
      if (runsResult.ok && runsResult.data) {
        setAgentRun((current) => {
          if (current && current.projectId === targetProjectId && ["queued", "running"].includes(current.status)) return current;
          return runsResult.data!.find((run) => run.projectId === targetProjectId && ["queued", "running"].includes(run.status))
            || runsResult.data!.find((run) => run.projectId === targetProjectId) || null;
        });
      }
    } else {
      setError(result.error || "无法读取项目状态");
    }
  };


  const loadWorkflowMaintenance = async (targetProjectId = projectId) => {
    if (!targetProjectId || targetProjectId !== activeProjectIdRef.current) return;
    const requestSequence = ++maintenanceLoadSequence.current;
    const [summaryRaw, previewRaw, runsRaw] = await Promise.all([
      window.muxi.workflows.maintenanceSummary({ projectId: targetProjectId }),
      window.muxi.workflows.artifactGcPreview(),
      window.muxi.workflows.list({ projectId: targetProjectId })
    ]);
    if (requestSequence !== maintenanceLoadSequence.current || targetProjectId !== activeProjectIdRef.current) return;
    const summary = summaryRaw as IpcResult<WorkflowMaintenanceData>;
    const preview = previewRaw as IpcResult<ArtifactGcPreview>;
    const runsResult = runsRaw as IpcResult<WorkflowRunSnapshot[]>;
    const runs = runsResult.ok ? (runsResult.data || []).filter(run => run.projectId === targetProjectId) : [];
    setWorkflowRuns(runs);
    setSelectedWorkflowRunId(current => current && runs.some(run => run.id === current) ? current : runs[0]?.id || "");
    if (!runsResult.ok) setError(runsResult.error || "无法读取工作流运行记录");
    if (summary.ok && summary.data) {
      setWorkflowMaintenance({ ...summary.data, projectId: targetProjectId });
      setSelectedWorkflowRun(current => current && summary.data!.stages.some(stage => stage.runId === current)
        ? current
        : summary.data!.stages[0]?.runId || "");
    } else {
      setWorkflowMaintenance(null);
      if (!summary.ok) setError(summary.error || "无法读取工作流维护信息");
    }
    setGcPreview(preview.ok && preview.data ? { projectId: targetProjectId, preview: preview.data } : null);
  };
  // C-01：确认弹窗改用共享 ConfirmDialog，原生 window.confirm 在深色主题下样式与可读性都不受控。
  const invalidateWorkflowStage = async (runId:string,stageId:string) => {
    const reason = window.prompt("请输入重新执行原因", "阶段输入或配置发生变化");
    if (!reason?.trim()) return;
    setMaintenanceBusy(true);
    let preview: { affectedStageIds: string[]; token: string } | null = null;
    try {
      const previewRaw = await window.muxi.workflows.previewInvalidateStage({ runId, stageId });
      const parsed = previewRaw as IpcResult<{ affectedStageIds: string[]; token: string; expiresAt: string }>;
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error || "无法读取阶段失效范围");
      preview = { affectedStageIds: parsed.data.affectedStageIds, token: parsed.data.token };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "阶段失效操作失败");
    } finally {
      setMaintenanceBusy(false);
    }
    if (!preview) return;
    const { affectedStageIds, token } = preview;
    confirm({
      title: "失效并重新执行阶段",
      confirmLabel: "失效这些阶段",
      description: <>将使以下阶段失效并等待重新执行：{affectedStageIds.join(" → ")}。原产物文件会保留到缓存回收期。</>,
      run: async () => {
        setMaintenanceBusy(true);
        try {
          const raw = await window.muxi.workflows.invalidateStage({ runId, stageId, reason: reason.trim(), previewToken: token });
          const result = raw as IpcResult<string[]>;
          if (!result.ok) throw new Error(result.error || "阶段失效操作失败");
          await loadWorkflowMaintenance();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "阶段失效操作失败");
        } finally {
          setMaintenanceBusy(false);
        }
      },
    });
  };
  const runArtifactGc = async () => {
    const preview = activeGcPreview;
    if (!preview || preview.orphaned === 0 || !preview.token) return;
    const token = preview.token;
    confirm({
      title: "清理无引用缓存",
      confirmLabel: "清理缓存",
      description: <>将清理 {preview.orphaned} 个超过 24 小时且无引用的缓存文件，预计释放 {formatBytes(preview.bytes)}。此操作不可撤销，缓存对象需要重新生成。</>,
      run: async () => {
        setMaintenanceBusy(true);
        setMaintenanceNotice(null);
        try {
          const raw = await window.muxi.workflows.artifactGcRun({ confirm: true, token });
          const result = raw as IpcResult<ArtifactGcRunResult>;
          if (!result.ok || !result.data) throw new Error(result.error || "缓存清理失败");
          const data = result.data;
          if (data.status === "deleted") {
            setMaintenanceNotice("已清理 " + data.removed + " 个对象，实际释放 " + formatBytes(data.reclaimedBytes) + "。");
          } else if (data.status === "partial") {
            setMaintenanceNotice("缓存清理部分完成：已删除 " + data.removed + " 个对象，另有 " + data.failed + " 个对象删除失败；实际释放 " + formatBytes(data.reclaimedBytes) + "。");
          } else if (data.status === "stale-preview") {
            setMaintenanceNotice("缓存对象集合在确认前发生变化（预览 " + preview.orphaned + " 个 / " + formatBytes(preview.bytes) + "，当前 " + data.orphaned + " 个 / " + formatBytes(data.bytes) + "），本次未删除任何文件，请按新预览重新确认。");
          } else {
            setMaintenanceNotice("预览已过期或被使用过，本次未删除任何文件，请按最新预览重新确认。");
          }
          await loadWorkflowMaintenance();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "缓存清理失败");
        } finally {
          setMaintenanceBusy(false);
        }
      },
    });
  };

  useEffect(() => {
    overviewLoadSequence.current += 1;
    runPollSequence.current += 1;
    chatRequestSequence.current += 1;
    setOverview(null);
    setActiveTaskCount(null);
    setAgentRun(null);
    setWorkflowRuns([]);
    setSelectedWorkflowRunId("");
    setWorkflowEvents([]);
    reportedAgentRunRef.current = "";
    setMessages([makeMessage("assistant", "你好，我是小幕。你不需要先学会所有页面，直接告诉我想完成什么就好。我会先看项目进度，再安排下一步。你明确要求扫描或本地分析时，我可以自动执行这些低风险本地任务；云端费用、人工审核和最终交付仍由你把关。")]);
    setDraft("");
    setSending(false);
    setScanBusy(false);
    setLocalBusy(false);
    setError(null);
    void loadOverview(projectId);
    return () => {
      overviewLoadSequence.current += 1;
      runPollSequence.current += 1;
      chatRequestSequence.current += 1;
    };
  }, [projectId]);
  useEffect(() => {
    setWorkflowMaintenance(null);
    setWorkflowRuns([]);
    setSelectedWorkflowRunId("");
    setWorkflowEvents([]);
    setGcPreview(null);
    setSelectedWorkflowRun("");
    setMaintenanceNotice(null);
    void loadWorkflowMaintenance(projectId);
    return () => { maintenanceLoadSequence.current += 1; };
  }, [projectId]);

  useEffect(() => {
    if (!selectedWorkflowRunId || !workflowRuns.some(run => run.id === selectedWorkflowRunId && run.projectId === projectId)) {
      setWorkflowEvents([]);
      return;
    }
    let cancelled = false;
    const loadEvents = async () => {
      const sequence = ++workflowLoadSequence.current;
      try {
        const raw = await window.muxi.workflows.events({ runId: selectedWorkflowRunId });
        const result = raw as IpcResult<WorkflowEventSnapshot[]>;
        if (!cancelled && sequence === workflowLoadSequence.current && activeProjectIdRef.current === projectId &&
          result.ok) setWorkflowEvents(result.data || []);
      } catch { /* transient polling errors keep the last confirmed event snapshot */ }
    };
    void loadEvents();
    return () => { cancelled = true; workflowLoadSequence.current += 1; };
  }, [selectedWorkflowRunId, projectId, workflowRuns]);

  useEffect(() => {
    if (!workflowRuns.some(run => ["queued", "running", "paused"].includes(run.status))) return;
    const targetProjectId = projectId;
    const timer = window.setInterval(() => {
      void window.muxi.workflows.list({ projectId: targetProjectId }).then(raw => {
        const result = raw as IpcResult<WorkflowRunSnapshot[]>;
        if (activeProjectIdRef.current !== targetProjectId || !result.ok) return;
        const next = (result.data || []).filter(run => run.projectId === targetProjectId);
        setWorkflowRuns(next);
      }).catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [workflowRuns.some(run => ["queued", "running", "paused"].includes(run.status)), projectId]);

  // A local tick keeps running-stage durations moving without re-reading SQLite.
  // It only exists while a stage runs and is torn down on project switch/unmount.
  const maintenanceHasRunningStage = Boolean(activeWorkflowMaintenance?.stages.some((stage) => stage.status === "running"));
  useEffect(() => {
    if (!maintenanceHasRunningStage) return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [maintenanceHasRunningStage, projectId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, sending]);

  useEffect(() => {
    if (!agentRun || agentRun.projectId !== projectId || !["queued", "running"].includes(agentRun.status)) return;
    const targetProjectId = projectId;
    const targetRunId = agentRun.id;
    const pollSequence = ++runPollSequence.current;
    const timer = window.setInterval(() => {
      void window.muxi.ai.getRun({ runId: targetRunId }).then((raw) => {
        const result = raw as IpcResult<AgentRunSnapshot>;
        if (pollSequence !== runPollSequence.current || activeProjectIdRef.current !== targetProjectId) return;
        if (result.ok && result.data && result.data.id === targetRunId && result.data.projectId === targetProjectId) {
          setAgentRun((current) => current?.id === targetRunId && current.projectId === targetProjectId ? result.data! : current);
          if (!["queued", "running"].includes(result.data.status)) void loadOverview(targetProjectId);
        }
      }).catch(() => undefined);
    }, 800);
    return () => {
      window.clearInterval(timer);
      runPollSequence.current += 1;
    };
  }, [agentRun?.id, agentRun?.projectId, agentRun?.status, projectId]);

  const stages = useMemo(() => overview ? productionStages(overview) : [], [overview]);
  const nextStep = useMemo(() => nextStepAction(overview), [overview]);

  const routeTo = (route: AgentRoute) => {
    if (route === "none") return;
    if (route === "projects") {
      navigate("/projects");
      return;
    }
    if (route === "settings") {
      navigate("/settings");
      return;
    }
    if (projectId) navigate("/project/" + projectId + "/" + route);
  };

  const addAssistantMessage = (text: string, suggestion?: AgentReply) => {
    setMessages((current) => [...current, makeMessage("assistant", text, suggestion)]);
  };

  useEffect(() => {
    if (!agentRun || agentRun.projectId !== projectId ||
      ["queued", "running"].includes(agentRun.status)) return;
    const reportKey = agentRun.id + ":" + agentRun.status;
    if (reportedAgentRunRef.current === reportKey) return;
    reportedAgentRunRef.current = reportKey;
    const toolLabel = agentRun.tool === "scan_project" ? "本地素材扫描" : "本地场景与语音证据处理";
    const resultSummary = agentRun.result
      ? Object.entries(agentRun.result).map(([key, value]) => (RUN_RESULT_LABELS[key] || key) + " " + value).join("、")
      : "";
    const statusText = agentRun.status === "completed" ? "已完成"
      : agentRun.status === "completed_with_errors" ? "部分完成，存在失败项"
      : agentRun.status === "cancelled" ? "已停止" : "执行失败";
    const nextRoute: AgentRoute = agentRun.tool === "scan_project" ? "assets" : "analysis";
    const nextLabel = ROUTE_LABELS[nextRoute];
    const detail = toolLabel + statusText + "。" +
      (resultSummary ? "真实执行结果：" + resultSummary + "。" : "") +
      (agentRun.error ? "错误信息：" + agentRun.error + "。" : "") +
      (agentRun.status === "completed" || agentRun.status === "completed_with_errors"
        ? "建议下一步打开" + nextLabel + "检查本次产出。"
        : "请先检查错误原因，再决定是否重新执行。");
    addAssistantMessage(detail, {
      reply: detail, nextRoute, suggestedAction: "none",
      actionReason: "根据本次任务类型打开" + nextLabel + "，继续处理当前项目。",
      providerReady: true, run: agentRun
    });
    if (agentRun.status === "completed" || agentRun.status === "completed_with_errors") {
      void loadOverview(projectId);
      void loadWorkflowMaintenance(projectId);
    }
  }, [agentRun, projectId]);

  const sendMessage = async (override?: string) => {
    const text = (override ?? draft).trim();
    if (!text || sending || !projectId) return;
    const requestProjectId = projectId;
    const requestSequence = ++chatRequestSequence.current;
    const history = trimChatHistory(messages.map((item) => ({ role: item.role, content: item.text })));
    setMessages((current) => [...current, makeMessage("user", text)]);
    setDraft("");
    setError(null);
    setSending(true);
    try {
      const result = (await window.muxi.ai.agentChat({
        projectId,
        message: text,
        history,
      })) as IpcResult<AgentReply>;
      if (requestSequence !== chatRequestSequence.current || activeProjectIdRef.current !== requestProjectId) return;
      if (!result.ok || !result.data) {
        const detail = result.error || "小幕暂时无法回复，请检查模型设置或网络连接。";
        setError(detail);
        addAssistantMessage(detail);
        return;
      }
      addAssistantMessage(result.data.reply, result.data);
      if (result.data.run) setAgentRun(result.data.run);
      if (result.data.proposal?.blockedReason) setError(result.data.proposal.blockedReason);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "小幕暂时无法回复。";
      setError(detail);
      addAssistantMessage(detail);
    } finally {
      if (requestSequence === chatRequestSequence.current && activeProjectIdRef.current === requestProjectId) setSending(false);
    }
  };

  const startAgentTool = async (tool: AgentRunSnapshot["tool"]) => {
    if (!projectId || !overview?.rights_confirmed_at || !["available", "empty"].includes(overview.root_status) || scanBusy || localBusy ||
      (agentRun && ["queued", "running"].includes(agentRun.status))) return;
    setScanBusy(tool === "scan_project");
    setLocalBusy(tool === "prepare_local_evidence");
    setError(null);
    try {
      const result = (await window.muxi.ai.startRun({
        projectId,
        tool,
        approved: true,
      })) as IpcResult<AgentRunSnapshot>;
      if (activeProjectIdRef.current !== projectId) return;
      if (!result.ok || !result.data) throw new Error(result.error || "Agent 任务启动失败");
      if (result.data.projectId !== projectId) throw new Error("任务返回的项目与当前项目不一致，已拒绝显示。");
      setAgentRun(result.data);
      addAssistantMessage(tool === "scan_project"
        ? "已按安全自主模式启动本地增量扫描。我会持续跟踪进度；你可以随时停止。"
        : "已按安全自主模式启动本地场景切分与可用的语音转写。处理在本机完成，你可以随时停止。");
    } catch (cause) {
      if (activeProjectIdRef.current !== projectId) return;
      const detail = cause instanceof Error ? cause.message : "Agent 任务启动失败";
      setError(detail);
      addAssistantMessage(detail);
    } finally {
      setScanBusy(false);
      setLocalBusy(false);
    }
  };

  const createProductionWorkflow = async () => {
    if (!projectId || !overview?.rights_confirmed_at || workflowCreateBusy) return;
    setWorkflowCreateBusy(true);
    setError(null);
    try {
      const raw = await window.muxi.workflows.create({ projectId, workflowId: "short-drama.batch-edit" });
      const result = raw as IpcResult<{ id:string; projectId:string; status:string }>;
      if (!result.ok || !result.data) throw new Error(result.error || "创建工作流失败");
      if (activeProjectIdRef.current !== projectId) return;
      if (result.data.projectId !== projectId) throw new Error("工作流返回的项目与当前项目不一致，已拒绝跳转。");
      navigate("/project/" + projectId + "/workflow?workflowRunId=" + encodeURIComponent(result.data.id));
    } catch (cause) {
      if (activeProjectIdRef.current !== projectId) return;
      setError(cause instanceof Error ? cause.message : "创建工作流失败");
    } finally {
      setWorkflowCreateBusy(false);
    }
  };

  const retryWorkflowStage = async (runId:string,stageId:string) => {
    if (maintenanceBusy) return;
    confirm({
      title: "重新排队失败阶段",
      confirmLabel: "重新排队",
      description: "将失败阶段重新排队。调度器会自动推进无需额外审批的阶段，并在下一个高风险阶段停下等待你确认。",
      run: async () => {
        setMaintenanceBusy(true);
        try {
          const raw = await window.muxi.workflows.retryStage({ runId, stageId });
          const result = raw as IpcResult<{projectId:string}>;
          if (activeProjectIdRef.current !== projectId) return;
          if (!result.ok || !result.data) throw new Error(result.error || "阶段重新排队失败");
          if (result.data.projectId !== projectId) throw new Error("工作流与当前项目不一致");
          await loadWorkflowMaintenance();
          setMaintenanceNotice("阶段已重新排队。依赖调度器会推进安全阶段；高风险阶段需要在工作流详情中逐阶段批准。");
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "阶段重新排队失败");
        } finally {
          setMaintenanceBusy(false);
        }
      },
    });
  };

  const dispatchWorkflowRun = async (runId: string) => {
    if (maintenanceBusy || !projectId) return;
    setMaintenanceBusy(true);
    setError(null);
    try {
      const raw = await window.muxi.workflows.dispatch({ projectId, runId });
      if (activeProjectIdRef.current !== projectId) return;
      const result = raw as IpcResult<WorkflowRunSnapshot>;
      if (!result.ok || !result.data) throw new Error(result.error || "工作流调度失败");
      if (result.data.projectId !== projectId || result.data.id !== runId) throw new Error("工作流运行与当前项目不一致，已拒绝更新。");
      await loadWorkflowMaintenance(projectId);
      setMaintenanceNotice("已继续调度安全阶段；遇到需要人工批准的阶段时会暂停等待确认。");
    } catch (cause) {
      if (activeProjectIdRef.current === projectId) setError(cause instanceof Error ? cause.message : "工作流调度失败");
    } finally {
      setMaintenanceBusy(false);
    }
  };

  const startLocalScan = () => startAgentTool("scan_project");
  const prepareLocalEvidence = () => startAgentTool("prepare_local_evidence");

  const cancelAgentRun = async () => {
    if (!agentRun || !["queued", "running"].includes(agentRun.status)) return;
    try {
      const result = (await window.muxi.ai.cancelRun({ runId: agentRun.id })) as IpcResult<AgentRunSnapshot>;
      if (activeProjectIdRef.current !== agentRun.projectId) return;
      if (result.ok && result.data && result.data.id === agentRun.id && result.data.projectId === agentRun.projectId) setAgentRun(result.data);
      else setError(result.error || "停止任务请求失败");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "停止任务请求失败");
    }
  };

  const agentRunActive = Boolean(agentRun && ["queued", "running"].includes(agentRun.status));
  const projectDirectoryUsable = Boolean(overview && ["available", "empty"].includes(overview.root_status));
  const localToolsReady = Boolean(overview?.rights_confirmed_at && projectDirectoryUsable);
  const progress = overview ? workflowProgress(overview) : null;
  const projectStats = overview ? [
    ["素材", overview.asset_count],
    ["已识别", overview.analyzed_count],
    ["待审核", overview.pending_candidates],
    ["已批准", overview.approved_candidates],
    ["已渲染", overview.completed_renders],
    ["已导出", overview.export_count],
  ] as Array<[string, number]> : [];

  return (
    <div className="mui-agent-page h-full min-h-0 overflow-y-auto p-5 lg:p-7 space-y-5">
      <PageHeader
        icon={Sparkles}
        eyebrow="AI 创作工作区"
        title="和小幕一起完成创作"
        subtitle="先理解项目，再提出计划；执行过程持续可见，涉及云端费用、素材审核和最终交付时由你确认。"
        actions={<Chip tone="mint">本机素材 · 人工把关</Chip>}
      />

      {overview && (
        <section className="mui-agent-context rounded-xl border p-4 lg:p-5 space-y-3" style={{borderColor:"var(--color-border)",background:"linear-gradient(120deg, var(--color-surface-raised), var(--color-surface))"}}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[10px] font-semibold tracking-[0.12em]" style={{color:"var(--color-cyan)"}}>共享项目上下文</div>
              <h2 className="mt-1 truncate text-base font-semibold">{overview.name}</h2>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]" style={{color:"var(--color-text-muted)"}}>
                <Chip tone={["available","empty"].includes(overview.root_status)?"mint":"warning"}>{["available","empty"].includes(overview.root_status)?"项目目录可用":"项目目录需检查"}</Chip>
                <Chip tone={overview.rights_confirmed_at?"mint":"warning"}>{overview.rights_confirmed_at?"素材授权已记录":"尚未记录素材授权"}</Chip>
                <span>工作流与 Agent 共用此项目的素材、任务和产物</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="default" icon={Workflow} onClick={()=>navigate("/project/"+projectId+"/workflow")}>查看生产工作流</Button>
              <Button size="sm" variant="ghost" icon={FolderOpen} onClick={()=>navigate("/project/"+projectId+"/tasks")}>任务记录</Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
            {[...projectStats.slice(0,4), ["进行中任务", activeTaskCount === null ? "—" : activeTaskCount] as [string, string | number]].map(([label,value])=><div key={label} className="rounded-lg border px-3 py-2" style={{borderColor:"var(--workspace-border)",background:"var(--glass-bg-soft)"}}>
              <div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>{label}</div>
              <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
            </div>)}
          </div>
        </section>
      )}

      <div className="mui-agent-layout grid grid-cols-1 xl:grid-cols-[minmax(0,1.55fr)_minmax(270px,0.85fr)] gap-4">
        <section className="mui-panel mui-agent-chat-panel p-4 lg:p-5 space-y-4 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl grid place-items-center flex-shrink-0"
                style={{ background: "var(--step-dot-bg)", border: "1px solid var(--step-dot-border)" }}>
                <Bot size={20} style={{ color: "var(--color-primary-soft)" }} />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">和小幕对话</h2>
                <p className="text-xs mt-1" style={{ color: "var(--color-text-dim)" }}>
                  {overview ? "当前项目：" + overview.name : "正在读取项目状态…"}
                </p>
              </div>
            </div>
            <Button variant="ghost" size="sm" icon={RefreshCw} onClick={() => void loadOverview()}>
              刷新状态
            </Button>
          </div>

          <div className="mui-agent-privacy rounded-xl border p-3 flex items-start gap-2.5"
            style={{ borderColor: "var(--workspace-border)", background: "rgba(232,201,122,0.06)" }}>
            <ShieldCheck size={15} className="mt-0.5 flex-shrink-0" style={{ color: "var(--color-cyan)" }} />
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--color-text-muted)" }}>
              普通问答会调用已配置的模型服务，可能产生 API 费用；明确的本地扫描、场景切分或转写指令由主进程本地判断，不发送到聊天模型。普通问答只发送当前用户文字、最近几轮用户文字和项目安全统计，不包含本机路径、素材文件名、视频、音频、缩略图或对白。素材云端分析仍需先预览发送范围和预计费用，再由你明确确认。
            </p>
          </div>

          <div className="mui-agent-transcript min-h-[320px] max-h-[48vh] overflow-y-auto rounded-xl p-3 space-y-3"
            style={{ background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)" }}
            aria-live="polite" aria-label="与小幕的对话记录">
            {messages.map((message) => (
              <div key={message.id} className={"flex " + (message.role === "user" ? "justify-end" : "justify-start")}>
                <div className="max-w-[92%] min-w-0 space-y-2">
                  <div className={"mui-agent-bubble rounded-2xl px-3.5 py-3 text-xs leading-relaxed whitespace-pre-wrap " +
                    (message.role === "user" ? "mui-agent-bubble-user rounded-br-sm" : "mui-agent-bubble-assistant rounded-bl-sm")}
                    style={message.role === "user"
                      ? { background: "linear-gradient(135deg, var(--color-primary-strong), var(--color-primary))", color: "#fff" }
                      : { background: "var(--glass-bg-soft)", border: "1px solid var(--color-border)", color: "var(--color-text)" }}>
                    {message.text}
                  </div>
                  {message.suggestion && (
                    <div className="mui-card-flat mui-agent-action-card p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2"><span className="mui-eyebrow">行动计划</span><Chip tone={message.suggestion.suggestedAction==="none"?"neutral":"warning"}>{message.suggestion.suggestedAction==="none"?"建议与导航":message.suggestion.proposal?.blockedReason?"条件不满足，未执行":"等待你的确认"}</Chip></div>
                      {message.suggestion.suggestedAction === "scan_assets" && !message.suggestion.run && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                            {message.suggestion.actionReason || "你确认后，将在本机对项目目录执行增量扫描。"}
                            <span className="mt-1 block text-[10px]" style={{color:"var(--color-text-dim)"}}>执行范围：读取项目目录并更新本地素材索引；不会上传媒体文件。</span>
                            {message.suggestion.proposal?.blockedReason && <span className="mt-1 block text-[10px]" style={{color:"var(--color-danger)"}}>{message.suggestion.proposal.blockedReason}</span>}
                          </span>
                          <Button size="sm" icon={ScanSearch} loading={scanBusy} disabled={agentRunActive || !localToolsReady || Boolean(message.suggestion.proposal?.blockedReason)} onClick={() => void startLocalScan()}>
                            确认启动扫描
                          </Button>
                        </div>
                      )}
                      {message.suggestion.suggestedAction === "start_short_drama_workflow" && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                            {message.suggestion.actionReason || "你确认后，将创建短剧批量剪辑工作流并交给调度器执行。"}
                            <span className="mt-1 block text-[10px]" style={{color:"var(--color-text-dim)"}}>执行范围：读取已登记素材并在本机切分、装配与导出剪映草稿；高风险阶段仍会停下等待你批准。</span>
                            {message.suggestion.proposal?.blockedReason && <span className="mt-1 block text-[10px]" style={{color:"var(--color-danger)"}}>{message.suggestion.proposal.blockedReason}</span>}
                          </span>
                          <Button size="sm" icon={Workflow} loading={workflowCreateBusy} disabled={Boolean(message.suggestion.proposal?.blockedReason)} onClick={() => void createProductionWorkflow()}>
                            确认创建并调度
                          </Button>
                        </div>
                      )}
                      {message.suggestion.suggestedAction === "prepare_local_evidence" && !message.suggestion.run && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>
                            {message.suggestion.actionReason || "你确认后，在本机执行场景切分和可用的语音转写，不上传素材。"}
                            <span className="mt-1 block text-[10px]" style={{color:"var(--color-text-dim)"}}>执行范围：处理已登记且可用的素材，单次最多 500 个；不会发送到云端。</span>
                            {message.suggestion.proposal?.blockedReason && <span className="mt-1 block text-[10px]" style={{color:"var(--color-danger)"}}>{message.suggestion.proposal.blockedReason}</span>}
                          </span>
                          <Button size="sm" icon={Film} loading={localBusy} disabled={agentRunActive || !localToolsReady || Boolean(message.suggestion.proposal?.blockedReason)} onClick={() => void prepareLocalEvidence()}>
                            确认本地分析
                          </Button>
                        </div>
                      )}
                      {message.suggestion.nextRoute !== "none" && (
                        <button
                          className="inline-flex items-center gap-1.5 text-[11px] font-semibold"
                          style={{ color: "var(--color-primary-soft)" }}
                          onClick={() => routeTo(message.suggestion!.nextRoute)}
                        >
                          打开{ROUTE_LABELS[message.suggestion.nextRoute]}
                          <ArrowRight size={12} />
                        </button>
                      )}
                      {!message.suggestion.providerReady && (
                        <p className="text-[10px]" style={{ color: "var(--color-warning)" }}>
                          智能对话模型当前不可用；明确要求的本地白名单任务仍可执行。
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {sending && (
              <div className="flex items-center gap-2 text-xs" style={{ color: "var(--color-text-dim)" }}>
                <Loader2 size={13} className="mui-spinner" />
                小幕正在整理项目状态…
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {error && (
            <div className="rounded-lg border px-3 py-2 text-[11px]"
              style={{ borderColor: "rgba(228,96,78,0.35)", color: "#F0A08A", background: "rgba(228,96,78,0.08)" }}>
              {error}
            </div>
          )}
          {agentRun && (
            <div className="mui-card-flat mui-agent-run-console p-3 space-y-2" aria-live="polite">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold">Agent 执行过程</div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] tabular-nums" style={{ color: "var(--color-text-dim)" }}>{agentRun.progress}% · {RUN_STATUS_LABELS[agentRun.status]}</span>
                  {["queued", "running"].includes(agentRun.status) && (
                    <Button size="sm" variant="danger" onClick={() => void cancelAgentRun()}>停止任务</Button>
                  )}
                </div>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--color-border)" }}>
                <div className="h-full rounded-full" style={{ width: agentRun.progress + "%", background: "var(--color-primary-soft)", transition: "width 180ms ease" }} />
              </div>
              <p className="text-[11px]" style={{ color: "var(--color-text-muted)" }}>{agentRun.currentStep}</p>
              {agentRun.result && (
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(agentRun.result).map(([key, value]) => (
                    <span key={key} className="rounded-md px-2 py-1 text-[10px] tabular-nums"
                      style={{ background: "var(--color-surface-2)", color: "var(--color-text-muted)" }}>
                      {RUN_RESULT_LABELS[key] || key}：{value}
                    </span>
                  ))}
                </div>
              )}
              <div className="max-h-36 overflow-y-auto space-y-1">
                {agentRun.events.slice(-8).map((event) => (
                  <div key={event.id} className="text-[10px] flex gap-2" style={{ color: event.type === "error" ? "var(--color-danger)" : "var(--color-text-dim)" }}>
                    <span className="tabular-nums flex-shrink-0">{new Date(event.at).toLocaleTimeString()}</span>
                    <span>{event.message}</span>
                  </div>
                ))}
              </div>
              {agentRun.error && <p className="text-[11px]" style={{ color: "var(--color-danger)" }}>{agentRun.error}</p>}
              {["failed", "completed_with_errors", "cancelled"].includes(agentRun.status) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[10px]" style={{color:"var(--color-text-dim)"}}>保留本次历史记录；重试会创建一条新的 Agent 运行。</span>
                  <Button size="sm" variant="default" disabled={!localToolsReady || scanBusy || localBusy} onClick={() => void startAgentTool(agentRun.tool)}>重新执行此任务</Button>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                className="mui-chip"
                disabled={sending}
                onClick={() => void sendMessage(prompt)}
              >
                {prompt}
              </button>
            ))}
          </div>

          <form
            className="mui-agent-composer flex items-end gap-2"
            onSubmit={(event) => { event.preventDefault(); void sendMessage(); }}
          >
            <textarea
              className="mui-input min-h-[74px] max-h-36 resize-y"
              placeholder="例如：帮我从这个项目里做一条 60 秒的竖屏短剧混剪……"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              maxLength={2000}
              aria-label="输入你想完成的任务"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void sendMessage();
                }
              }}
            />
            <Button type="submit" variant="primary" icon={Send} disabled={!draft.trim() || sending}>
              发送
            </Button>
          </form>
        </section>

        <aside className="space-y-4 min-w-0">
          <section className="mui-panel mui-agent-side-card p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Workflow size={16} style={{ color: "var(--color-primary-soft)" }} />
              <h2 className="text-sm font-semibold">当前制作进度</h2>
            </div>
            {overview ? (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {stages.map((stage) => (
                    <Chip key={stage.key} tone={stage.state === "done" ? "mint" : stage.state === "active" ? "primary" : "neutral"}>
                      {stage.state === "done" ? "✓ " : stage.state === "active" ? "● " : "○ "}
                      {stage.label}
                    </Chip>
                  ))}
                </div>
                {progress && <div className="mui-agent-stage-readiness space-y-2">
                  <div className="flex items-center justify-between text-[10px]" style={{color:"var(--color-text-dim)"}}>
                    <span>已有产出的生产阶段</span><span className="tabular-nums">{progress.completed}/{progress.total}</span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {stages.map((stage) => <div key={stage.key} className="h-1.5 rounded-full" title={stage.label} style={{background:stage.state==="done"?"var(--color-mint)":"var(--color-border)"}} />)}
                  </div>
                  <div className="space-y-1.5">
                    {stages.map((stage) => {
                      const readiness = stageReadiness(overview, stage.key);
                      return <button key={stage.key} className="w-full rounded-lg px-2.5 py-2 text-left flex items-center justify-between gap-2" style={{background:"var(--color-surface-2)",border:"1px solid var(--color-border)"}} onClick={() => navigate("/project/"+projectId+"/"+STAGE_PAGE_ROUTES[stage.key])}>
                        <span className="text-[11px] font-medium">{stage.label}</span>
                        <span className="text-[10px] text-right" style={{color:readiness.level==="blocked"?"var(--color-danger)":readiness.level==="attention"?"var(--color-warning)":"var(--color-mint)"}}>{readiness.level==="blocked"?"有前置条件":readiness.level==="attention"?"需要留意":"可继续"}</span>
                      </button>;
                    })}
                  </div>
                  <p className="text-[10px]" style={{color:"var(--color-text-dim)"}}>就绪提示来自项目统计；具体校验、QA 和人工批准仍以对应业务页面为准。</p>
                </div>}
                <div className="grid grid-cols-2 gap-2">
                  {projectStats.map(([label, value]) => (
                    <div key={label} className="mui-card-flat px-3 py-2">
                      <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>{label}</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">{value}</div>
                    </div>
                  ))}
                </div>
                {nextStep && (
                  <div className="pt-2 border-t space-y-2" style={{ borderColor: "var(--color-border)" }}>
                    <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>根据当前真实统计，建议先完成这一项</div>
                    <Button variant="primary" icon={ArrowRight} onClick={() => routeTo(nextStep.route)}>{nextStep.label}</Button>
                    <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => navigate("/project/"+projectId+"/workflow")}>查看四阶段交接</Button>
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>尚未读取到项目统计，请刷新或返回项目总览。</p>
            )}
          </section>

          <section className="mui-panel mui-agent-side-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2"><Workflow size={16} style={{color:"var(--color-primary-soft)"}}/><h2 className="text-sm font-semibold">真实工作流运行</h2></div>
              <Button size="sm" variant="ghost" disabled={maintenanceBusy} onClick={()=>void loadWorkflowMaintenance()}><RefreshCw size={12}/>刷新</Button>
            </div>
            {workflowRuns.length === 0 ? (
              <p className="text-xs" style={{color:"var(--color-text-dim)"}}>当前项目暂无工作流运行记录。创建后，Agent 会持续读取真实阶段状态、事件和产物。</p>
            ) : (
              <>
                <label className="block text-[10px]" style={{color:"var(--color-text-dim)"}}>选择运行记录</label>
                <select className="mui-input w-full" value={selectedWorkflowRunId} onChange={event=>setSelectedWorkflowRunId(event.target.value)}>
                  {workflowRuns.map(run=><option key={run.id} value={run.id}>{run.title} · {run.status} · {run.id.slice(0,8)}</option>)}
                </select>
                {(() => {
                  const run = workflowRuns.find(item=>item.id===selectedWorkflowRunId && item.projectId===projectId);
                  if (!run) return <p className="text-xs" style={{color:"var(--color-text-dim)"}}>所选运行不属于当前项目，已隐藏其详情。</p>;
                  const failedStages = run.stages.filter(stage=>stage.status==="failed");
                  return (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[11px] font-semibold">{run.title} · {run.status}</div>
                        <div className="flex flex-wrap gap-1.5">
                          {["queued", "paused"].includes(run.status) && run.stages.some(stage=>["pending","ready"].includes(stage.status)) && !run.stages.some(stage=>["blocked","failed"].includes(stage.status)) &&
                            <Button size="sm" variant="default" disabled={maintenanceBusy} onClick={()=>void dispatchWorkflowRun(run.id)}>继续调度</Button>}
                          <Button size="sm" variant="ghost" onClick={()=>navigate("/project/"+projectId+"/workflow?workflowRunId="+encodeURIComponent(run.id))}>打开完整工作流</Button>
                        </div>
                      </div>
                      {run.stages.map(stage=>{
                        const stageEvents = workflowEvents.filter(event=>event.stageId===stage.id);
                        return (
                        <div key={stage.id} className="mui-card-flat p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold">{stage.title}</div>
                              <div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>阶段任务：{run.id.slice(0,8)}/{stage.id} · {WORKFLOW_STAGE_LABELS[stage.status]||stage.status} · 尝试 {stage.attempt} · {stage.artifacts.length} 个产物</div>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {stage.status==="failed" && <Button size="sm" variant="ghost" disabled={maintenanceBusy} onClick={()=>void retryWorkflowStage(run.id,stage.id)}>重新排队</Button>}
                              {stage.status==="blocked" && stage.error==="该阶段需要用户明确批准后才能执行" && <Button size="sm" variant="default" onClick={()=>navigate("/project/"+projectId+"/workflow?workflowRunId="+encodeURIComponent(run.id))}>前往确认</Button>}
                              {stage.status==="failed" && <Button size="sm" variant="ghost" onClick={()=>navigate("/project/"+projectId+"/tasks")}>查看任务</Button>}
                            </div>
                          </div>
                          {stage.error && <div className="text-[10px]" style={{color:"var(--color-danger)"}}>{stage.error}</div>}
                          {stage.validation && <div className="text-[10px]" style={{color:stage.validation.status==="PASS"?"var(--color-mint)":"var(--color-warning)"}}>验证：{stage.validation.status} · {stage.validation.summary||"验证记录"}</div>}
                          {stage.artifacts.map(artifact=><details key={artifact.key} className="text-[10px]">
                            <summary className="cursor-pointer font-medium">产物：{artifact.key} · {artifact.mediaType}{artifact.sizeBytes!==undefined?" · "+formatBytes(artifact.sizeBytes):""}</summary>
                            <div className="mt-1 space-y-1 break-all" style={{color:"var(--color-text-dim)"}}>
                              <div>URI：{artifact.uri}</div>{artifact.sha256&&<div>SHA-256：{artifact.sha256}</div>}
                            </div>
                          </details>)}
                          <div className="border-t pt-2 space-y-1" style={{borderColor:"var(--color-border)"}}>
                            <div className="text-[10px] font-medium">本阶段任务事件 · {stageEvents.length} 条</div>
                            {stageEvents.slice(-3).map(event=><div key={event.sequence} className="text-[10px]" style={{color:"var(--color-text-dim)"}}>#{event.sequence} · {event.message}</div>)}
                            {stageEvents.length===0&&<div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>暂无阶段级事件。</div>}
                          </div>
                        </div>
                      );})}
                      <div className="border-t pt-2 space-y-1" style={{borderColor:"var(--color-border)"}}>
                        <div className="text-[10px] font-semibold">阶段事件 · {workflowEvents.length} 条</div>
                        <div className="max-h-40 overflow-y-auto space-y-1">
                          {workflowEvents.slice(-20).map(event=><div key={event.sequence} className="rounded-md px-2 py-1.5 text-[10px]" style={{background:"var(--color-surface-2)"}}>
                            <div className="flex flex-wrap justify-between gap-2" style={{color:"var(--color-text-dim)"}}>
                              <span>#{event.sequence} · {event.type}{event.stageId?" / "+event.stageId:""}</span><span>{new Date(event.createdAt).toLocaleString()}</span>
                            </div>
                            <div className="mt-0.5">{event.message}</div>
                          </div>)}
                          {workflowEvents.length===0&&<p className="text-[10px]" style={{color:"var(--color-text-dim)"}}>暂无事件记录。</p>}
                        </div>
                      </div>
                      {failedStages.length>0&&<p className="text-[10px]" style={{color:"var(--color-warning)"}}>有 {failedStages.length} 个失败阶段。重试只会重新排队幂等阶段；需要批准的阶段仍须在工作流页面明确确认。</p>}
                    </div>
                  );
                })()}
              </>
            )}
          </section>

          <section className="mui-panel mui-agent-side-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2"><Workflow size={16} style={{color:"var(--color-primary-soft)"}}/><h2 className="text-sm font-semibold">工作流维护中心</h2></div>
              <Button size="sm" variant="ghost" disabled={maintenanceBusy} onClick={()=>void loadWorkflowMaintenance()}><RefreshCw size={12}/>刷新</Button>
            </div>
            {activeWorkflowMaintenance ? <>
              <div className="grid grid-cols-3 gap-2">
                <div className="mui-card-flat p-2"><div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>产物数量</div><div className="text-base font-semibold tabular-nums">{activeWorkflowMaintenance.artifactCount}</div></div>
                <div className="mui-card-flat p-2"><div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>引用空间</div><div className="text-base font-semibold tabular-nums">{formatBytes(activeWorkflowMaintenance.referencedBytes)}</div></div>
                <div className="mui-card-flat p-2"><div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>已复用产物</div><div className="text-base font-semibold tabular-nums">{activeWorkflowMaintenance.reusedArtifactCount}</div></div>
              </div>
              <div className="flex justify-between text-[10px]" style={{color:"var(--color-text-dim)"}}><span>阶段记录：{activeWorkflowMaintenance.stages.length}</span><span title="已复用产物占比 = 已复用产物引用数 / 产物引用数；这不是缓存命中率，不含 lookup 命中/未命中统计">已复用产物占比：{activeWorkflowMaintenance.artifactCount?Math.round(activeWorkflowMaintenance.reusedArtifactCount/activeWorkflowMaintenance.artifactCount*100):0}%</span></div>
              {activeWorkflowMaintenance.stages.length ? <>
                <label className="block text-[10px]" style={{color:"var(--color-text-dim)"}}>选择工作流运行</label>
                <select className="mui-input w-full" value={selectedWorkflowRun} onChange={event=>setSelectedWorkflowRun(event.target.value)}>
                  {[...new Set(activeWorkflowMaintenance.stages.map(stage=>stage.runId))].map(runId=><option key={runId} value={runId}>{runId.slice(0,8)}</option>)}
                </select>
                <div className="space-y-2">
                  {activeWorkflowMaintenance.stages.filter(stage=>stage.runId===selectedWorkflowRun).map(stage=><div key={stage.runId+":"+stage.stageId} className="mui-card-flat p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2"><div className="min-w-0"><div className="text-xs font-semibold break-all">{stage.stageId}</div><div className="text-[10px] mt-1" style={{color:"var(--color-text-dim)"}}>{WORKFLOW_STAGE_LABELS[stage.status]||stage.status} · 第 {stage.attempt} 次尝试 · 耗时 {formatWorkflowStageDuration(stage,clockNow)}</div></div>
                    <div className="flex flex-wrap gap-1.5">
                      {stage.status === "failed" && <Button size="sm" variant="ghost" disabled={maintenanceBusy} onClick={()=>void retryWorkflowStage(stage.runId,stage.stageId)}>重新排队</Button>}
                      <Button size="sm" variant="ghost" disabled={maintenanceBusy||activeWorkflowMaintenance.stages.some(item=>item.runId===stage.runId&&item.status==="running")} onClick={()=>void invalidateWorkflowStage(stage.runId,stage.stageId)}>失效此阶段及下游</Button>
                    </div></div>
                    <div className="text-[10px]" style={{color:"var(--color-text-muted)"}}>依赖：{stage.dependencies.length?stage.dependencies.join("、"):"无"}</div>
                    {stage.error&&<div className="text-[10px]" style={{color:"var(--color-danger)"}}>错误：{stage.error}</div>}
                    {stage.validation&&<div className="text-[10px]" style={{color:stage.validation.status==="PASS"?"var(--color-mint)":"var(--color-danger)"}}>验证：{stage.validation.status} · {stage.validation.summary||"验证报告"}{stage.validation.checks?.map(check=><div key={check.id}>• {check.passed?"通过":"失败"}：{check.message}</div>)}</div>}
                    {stage.artifacts.map(artifact=><details key={artifact.key} className="text-[10px]"><summary className="cursor-pointer font-medium">产物：{artifact.key} · {formatBytes(artifact.sizeBytes||0)}</summary><div className="mt-1 space-y-1 break-all" style={{color:"var(--color-text-dim)"}}><div>来源指纹：{artifact.sourceFingerprint||"—"}</div><div>配置指纹：{artifact.stageConfigHash||"—"}</div><div>SHA-256：{artifact.sha256||"—"}</div><div>生产版本：{artifact.producerVersion||"—"}</div><div>URI：{artifact.uri}</div></div></details>)}
                  </div>)}
                </div>
              </> : <p className="text-[10px]" style={{color:"var(--color-text-dim)"}}>当前项目还没有持久化工作流运行记录。</p>}
              <div className="border-t pt-3 space-y-2" style={{borderColor:"var(--color-border)"}}>
                <div className="flex items-center justify-between gap-2"><span className="text-xs font-semibold">缓存回收预览（全局缓存）</span><span className="text-[10px]" style={{color:"var(--color-text-dim)"}}>{activeGcPreview?.orphaned||0} 个可回收</span></div>
                <div className="text-[10px]" style={{color:"var(--color-text-muted)"}}>扫描 {activeGcPreview?.scanned||0} 个对象 · 预计释放 {formatBytes(activeGcPreview?.bytes||0)} · 24 小时保留期</div>
                <div className="text-[10px]" style={{color:"var(--color-text-dim)"}}>预览令牌 {activeGcPreview?.token?("有效至 "+new Date(activeGcPreview.expiresAt).toLocaleTimeString()):"尚未生成"} · 确认前会重新校验候选集合</div>
                <Button size="sm" variant="danger" disabled={maintenanceBusy||!activeGcPreview?.orphaned||!activeGcPreview?.token} onClick={()=>void runArtifactGc()}>确认清理无引用缓存</Button>
                <p className="text-[10px]" style={{color:"var(--color-text-dim)"}}>清理范围为本机所有项目；只删除超过保留期且没有数据库引用的对象文件。</p>
                {maintenanceNotice&&<p className="text-[10px]" style={{color:"var(--color-mint)"}}>{maintenanceNotice}</p>}
              </div>
            </> : <p className="text-xs" style={{color:"var(--color-text-dim)"}}>正在读取工作流维护信息…</p>}
          </section>

          <section className="mui-panel mui-agent-side-card p-4 space-y-3">
            <div className="flex items-center gap-2">
              <FolderOpen size={16} style={{ color: "var(--color-primary-soft)" }} />
              <h2 className="text-sm font-semibold">一键本地工作流</h2>
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--color-text-muted)" }}>
              这两个操作只使用本机文件与已有服务。它们不会调用云端模型，也不会产生 API 费用。
            </p>
            <div className="rounded-lg border p-3 space-y-2" style={{borderColor:"rgba(240,166,60,0.24)",background:"rgba(240,166,60,0.07)"}}>
              <div className="text-xs font-semibold">从 Agent 交接到生产工作流</div>
              <p className="text-[10px] leading-relaxed" style={{color:"var(--color-text-muted)"}}>创建绑定当前项目的持久化运行记录，并自动调度无需额外审批的阶段。当前已接入本地素材盘点、场景/对白时间轴、音频停顿索引、剧情分析、批次组合求解、音频落点建议、独立校验、剪映原生草稿导出（环境与门禁满足时）及人工验收清单；每个高风险阶段仍需单独批准。原生草稿兼容性和最终剪辑软件导入仍须人工验收。</p>
              <Button size="sm" variant="primary" icon={Workflow} loading={workflowCreateBusy} disabled={workflowCreateBusy||!overview?.rights_confirmed_at} onClick={()=>void createProductionWorkflow()}>创建工作流任务</Button>
              {!overview?.rights_confirmed_at && <p className="text-[10px]" style={{color:"var(--color-warning)"}}>先确认当前项目的素材授权，才能创建工作流。</p>}
            </div>
            <Button variant="default" icon={ScanSearch} disabled={scanBusy || agentRunActive || !localToolsReady} loading={scanBusy} onClick={() => void startLocalScan()}>
              扫描 / 更新素材库
            </Button>
            <Button variant="default" icon={Film} disabled={localBusy || agentRunActive || !overview?.assets_ready || overview.assets_ready > 500 || !localToolsReady} loading={localBusy} onClick={() => void prepareLocalEvidence()}>
              本地分析全部可用素材
            </Button>
            {!localToolsReady && <div className="rounded-lg border px-3 py-2 text-[10px] leading-relaxed" style={{borderColor:"rgba(217,178,94,0.3)",background:"rgba(217,178,94,0.07)",color:"var(--color-warning)"}}>{!overview?.rights_confirmed_at?"请先在项目设置中确认素材授权。":"项目目录当前不可用，请检查目录位置和读取权限。"}</div>}
            <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
              单次 Agent 本地证据准备最多处理 500 个可用素材；云端分析仍需单独预览并确认。
            </div>
            <div className="text-[10px]" style={{ color: "var(--color-text-dim)" }}>
              扫描与分析会在你点击时开始。云端高光分析、人工审核、渲染与导出仍需要单独确认。
            </div>
          </section>

          <section className="mui-panel p-4 space-y-2">
            <div className="flex items-center gap-2">
              <Settings2 size={16} style={{ color: "var(--color-primary-soft)" }} />
              <h2 className="text-sm font-semibold">新手只需记住三件事</h2>
            </div>
            <ol className="space-y-2 text-[11px] leading-relaxed list-decimal pl-4" style={{ color: "var(--color-text-muted)" }}>
              <li>告诉小幕你想做什么，它会解释当前状态和下一步。</li>
              <li>本地扫描与本地分析可以一键执行；云端模型请求会先显示内容和预计费用。</li>
              <li>高光是否保留、成片是否合格以及最终导出，都由你决定。</li>
            </ol>
          </section>

          <section className="mui-panel p-4 space-y-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 size={16} style={{ color: "var(--color-mint)" }} />
              <h2 className="text-sm font-semibold">原有功能完整保留</h2>
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--color-text-muted)" }}>
              这是新增的统一入口。素材管理、AI 识别、高光审核、组合编排、任务中心、报告和导出等原页面与业务逻辑都保留，想精细控制时仍可进入原页面。
            </p>
          </section>
        </aside>
      </div>
      {dialog}
    </div>
  );
}
