import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, CheckCircle2, Code2, Clapperboard, FolderOpen, Layers, PanelRight, Plus, RefreshCw, Save, Sparkles, X } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader, useConfirmRequest } from "../components/ui";
import { AgentStarterGuide } from "../components/AgentStarterGuide";
import { buildStarterGuideSteps, STARTER_QUESTIONS } from "../lib/agent-starter-guide";
import { trimChatHistory } from "../lib/chat-history";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };
type Provider = { id: string; display_name: string; enabled: number; hasKey: boolean; default_model: string };
type Model = { provider_id: string; model_id: string; display_name: string | null; source: string };
type Binding = { providerId: string; model: string };
type ProjectOption = { id: string; name: string };
type AgentRun = { id: string; projectId?: string; tool?: string; createdAt?: string; status: string; progress: number; currentStep: string; events: Array<{ id: string; type: string; message: string; at: string }>; error?: string };
type ChatLine = { role: "user" | "assistant"; content: string };
type ConversationScope = "production_portfolio" | "production_project" | "developer";
type PortfolioKnowledgeHit = {
  kind: "entity" | "event" | "relation" | "thread";
  projectId: string; projectName: string; title: string; summary: string;
  episodeOrder: number | null; sourceStartMs: number | null; sourceEndMs: number | null; updatedAt: string;
};
type AgentActivity = { id: string; type: "production_agent" | "workflow" | "developer"; projectName: string | null; contextName: string | null; label: string; status: string; detail: string; createdAt: string };
type AgentUsageSummary = {
  days: number; calls: number; promptTokens: number; completionTokens: number;
  estimatedCostUsd: number | null; unpricedCalls: number;
  byRole: Array<{ scope: ConversationScope; role: string; providerId: string; model: string; calls: number; promptTokens: number; completionTokens: number; estimatedCostUsd: number | null; unpricedCalls: number }>;
};
type AgentAction = {
  id: string; projectId: string; runId: string; tool: "scan_project" | "prepare_local_evidence";
  status: "applied" | "undone"; title: string; detail: string; summary: Record<string, number>;
  createdAt: string; undoneAt: string | null;
};
type AgentUndoPlan = {
  actionId: string; undoable: boolean; blockers: string[];
  counts: { assets: number; evidence: number };
  skipped: { assets: number; evidence: number };
  note: string;
};
type AgentUndoResult = { actionId: string; deletedAssets: number; deletedEvidence: number; skippedAssets: number; skippedEvidence: number };
type AgentToolMetrics = {
  days: number; calls: number; okCalls: number; rejectedCalls: number; errorCalls: number; avgDurationMs: number;
  byTool: Array<{ tool: string; calls: number; okCalls: number; rejectedCalls: number; errorCalls: number; avgDurationMs: number; lastUsedAt: string }>;
};
type DeveloperWorkspace = { path: string | null; configured: boolean; pendingPatchCount: number; files?: string[] };
type DeveloperPatch = { id: string; createdAt: string; files: Array<{ path: string; reason: string; content: string; previousContent: string | null }> };
type DeveloperCheck = { command: "typecheck" | "test" | "build"; ok: boolean; cancelled: boolean; exitCode: number | null; stdout: string; stderr: string; durationMs: number };
type DeveloperAudit = { id: string; action: string; workspace: string; details: unknown; createdAt: string };
type RoleKey = "agent_production_primary" | "agent_production_vision" | "agent_production_fast" | "agent_developer_primary" | "agent_developer_code" | "agent_developer_fast";
type RoleMeta = { key: RoleKey; label: string; description: string };
const PRODUCTION: RoleMeta[] = [
  { key: "agent_production_primary", label: "主模型", description: "任务理解、生产规划与工具调度" },
  { key: "agent_production_vision", label: "视觉模型", description: "关键帧、图片与视觉证据理解" },
  { key: "agent_production_fast", label: "快速模型", description: "分类、摘要和轻量任务" },
];
const DEVELOPMENT: RoleMeta[] = [
  { key: "agent_developer_primary", label: "主模型", description: "代码库理解、任务拆解与技术决策" },
  { key: "agent_developer_code", label: "代码模型", description: "代码生成、修改建议与审查" },
  { key: "agent_developer_fast", label: "快速模型", description: "快速检索、摘要与简单检查" },
];
/** 上手引导收起后不再出现。只是 UI 偏好，换一台电脑重新看一遍反而是对的。 */
const STARTER_GUIDE_DISMISS_KEY = "muxi.agent.starterGuide.dismissed";

export function AgentWorkbenchPage() {
  const { confirm, dialog } = useConfirmRequest();
  const [mode, setMode] = useState<"production" | "development">("production");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Record<string, Model[]>>({});
  const [bindings, setBindings] = useState<Partial<Record<RoleKey, Binding>>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [chatLines, setChatLines] = useState<ChatLine[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [proposal, setProposal] = useState<{ kind: "scan_assets" | "prepare_local_evidence" | "short_drama_batch_edit"; label: string; blockedReason?: string } | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [activeWorkflowRunId, setActiveWorkflowRunId] = useState<string | null>(null);
  const [agentActivity, setAgentActivity] = useState<AgentActivity[]>([]);
  const [agentUsage, setAgentUsage] = useState<AgentUsageSummary | null>(null);
  const [agentActions, setAgentActions] = useState<AgentAction[]>([]);
  const [toolMetrics, setToolMetrics] = useState<AgentToolMetrics | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [knowledgeQuery, setKnowledgeQuery] = useState("");
  const [knowledgeHits, setKnowledgeHits] = useState<PortfolioKnowledgeHit[]>([]);
  const [knowledgeBusy, setKnowledgeBusy] = useState(false);
  const [developerWorkspace, setDeveloperWorkspace] = useState<DeveloperWorkspace | null>(null);
  const [developerFiles, setDeveloperFiles] = useState<string[]>([]);
  const [developerInput, setDeveloperInput] = useState("");
  const [developerChat, setDeveloperChat] = useState<ChatLine[]>([]);
  const [developerBusy, setDeveloperBusy] = useState(false);
  const [developerPatch, setDeveloperPatch] = useState<DeveloperPatch | null>(null);
  const [developerCheck, setDeveloperCheck] = useState<DeveloperCheck | null>(null);
  const [developerCheckRunning, setDeveloperCheckRunning] = useState(false);
  const [developerAudit, setDeveloperAudit] = useState<DeveloperAudit[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [guideDismissed, setGuideDismissed] = useState(() => {
    try { return window.localStorage.getItem(STARTER_GUIDE_DISMISS_KEY) === "1"; } catch { return false; }
  });
  const sendSequence = useRef(0);
  const roles = mode === "production" ? PRODUCTION : DEVELOPMENT;
  const configuredCount = useMemo(() => roles.filter((role) => { const binding = bindings[role.key]; const provider = providers.find((item) => item.id === binding?.providerId); return !!binding?.model && provider?.enabled === 1 && provider.hasKey; }).length, [roles, bindings, providers]);
  const latestAppliedAction = useMemo(() => agentActions.find((item) => item.status === "applied") ?? null, [agentActions]);
  // 三步引导的勾选完全由真实状态推导：选了具体项目、真的发过消息、回复里真的出现数字。
  // 不存进度，所以刷新页面不会出现"明明没做过却打了勾"。
  const guideSteps = useMemo(
    () => buildStarterGuideSteps({ chatLines, selectedProjectId }),
    [chatLines, selectedProjectId]
  );
  const guideIndex = guideSteps.findIndex((step) => !step.done);

  async function load() {
    setLoading(true);
    setNotice("");
    try {
      const [providerResult, projectResult, ...roleResults] = await Promise.all([
        window.muxi.providers.list() as Promise<Result<Provider[]>>,
        window.muxi.projects.list() as Promise<Result<ProjectOption[]>>,
        ...[...PRODUCTION, ...DEVELOPMENT].map((role) => window.muxi.providers.getRole({ role: role.key }) as Promise<Result<{ providerId: string; model: string } | null>>),
      ]);
      if (!providerResult.ok) throw new Error(providerResult.error);
      const nextProviders = providerResult.data || [];
      setProviders(nextProviders);
      if (projectResult.ok) {
        const nextProjects = projectResult.data || [];
        setProjects(nextProjects);
        setSelectedProjectId((current) => current || "__all__");
      }
      const nextBindings: Partial<Record<RoleKey, Binding>> = {};
      [...PRODUCTION, ...DEVELOPMENT].forEach((role, index) => {
        const result = roleResults[index];
        if (result.ok && result.data) nextBindings[role.key] = result.data;
      });
      setBindings(nextBindings);
      const modelEntries = await Promise.all(nextProviders.map(async (provider) => {
        const result = await window.muxi.providers.models({ providerId: provider.id, refresh: false }) as Result<{ stored?: Model[] }>;
        return [provider.id, result.ok ? result.data.stored || [] : []] as const;
      }));
      setModels(Object.fromEntries(modelEntries));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "加载 Agent 配置失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); void refreshAgentUsage(); void refreshToolMetrics(); }, []);

  // 切换项目时读取该项目最近的写入台账，用于展示"撤销这次写入"。
  useEffect(() => { if (mode === "production") void refreshAgentActions(selectedProjectId); }, [mode, selectedProjectId]);

  useEffect(() => {
    let cancelled = false;
    // Switching project, mode or workspace must not let an in-flight reply land in another conversation.
    sendSequence.current += 1;
    const scope: ConversationScope | null = mode === "development"
      ? developerWorkspace?.configured ? "developer" : null
      : selectedProjectId === "__all__" ? "production_portfolio"
        : selectedProjectId ? "production_project" : null;
    if (!scope) {
      if (mode === "development") setDeveloperChat([]);
      else setChatLines([]);
      return;
    }
    const input: { scope: ConversationScope; projectId?: string } = scope === "production_project"
      ? { scope, projectId: selectedProjectId }
      : { scope };
    void (async () => {
      const result = await window.muxi.agentConversation.get(input) as Result<Array<ChatLine & { createdAt: string }>>;
      if (cancelled) return;
      if (result.ok) {
        const lines = result.data.map(({ role, content }) => ({ role, content }));
        if (scope === "developer") setDeveloperChat(lines);
        else setChatLines(lines);
      } else {
        setNotice(result.error);
      }
    })();
    return () => { cancelled = true; };
  }, [mode, selectedProjectId, developerWorkspace?.path, developerWorkspace?.configured]);
  useEffect(() => {
    void refreshAgentActivity();
    if (mode === "development") void refreshDeveloperWorkspace();
  }, [mode]);

  async function searchPortfolioKnowledge() {
    const query = knowledgeQuery.trim();
    if (!query || knowledgeBusy) return;
    setKnowledgeBusy(true);
    setNotice("");
    try {
      const result = await window.muxi.ai.portfolioKnowledgeSearch({ query, limit: 40 }) as Result<PortfolioKnowledgeHit[]>;
      if (!result.ok) throw new Error(result.error);
      setKnowledgeHits(result.data);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "跨项目剧情知识检索失败");
    } finally {
      setKnowledgeBusy(false);
    }
  }

  async function refreshAgentUsage() {
    const result = await window.muxi.agentUsage.summary({ days: 30 }) as Result<AgentUsageSummary>;
    if (result.ok) setAgentUsage(result.data);
  }

  async function refreshAgentActivity() {
    const result = await window.muxi.agentActivity.list({ limit: 60 }) as Result<AgentActivity[]>;
    if (result.ok) setAgentActivity(result.data);
  }

  async function refreshAgentActions(projectId = selectedProjectId) {
    if (!projectId || projectId === "__all__") { setAgentActions([]); return; }
    const result = await window.muxi.agentActions.list({ projectId, limit: 5 }) as Result<AgentAction[]>;
    if (result.ok) setAgentActions(result.data);
  }

  async function refreshToolMetrics() {
    const result = await window.muxi.agentMetrics.summary({ days: 30 }) as Result<AgentToolMetrics>;
    if (result.ok) setToolMetrics(result.data);
  }

  /**
   * 撤销 Agent 的一次真实写入：先做只读影响预览，再要求用户确认。
   * 预览判断不可撤销时只提示原因，不弹确认框。
   */
  async function undoAgentAction(action: AgentAction) {
    if (undoBusy) return;
    setUndoBusy(true);
    setNotice("");
    try {
      const planResult = await window.muxi.agentActions.planUndo({ actionId: action.id }) as Result<AgentUndoPlan>;
      if (!planResult.ok) throw new Error(planResult.error);
      const plan = planResult.data;
      if (!plan.undoable) {
        setNotice(plan.blockers.join("；"));
        return;
      }
      const skipped = plan.skipped.assets + plan.skipped.evidence;
      confirm({
        title: "撤销这次本机写入",
        description: [
          `${action.title}。将删除 ${plan.counts.assets} 个素材记录、${plan.counts.evidence} 条证据记录。`,
          skipped > 0 ? `另有 ${skipped} 条已被后续步骤引用，会跳过不删。` : "",
          plan.note,
          "撤销后无法恢复。",
        ].filter(Boolean).join(" "),
        confirmLabel: "确认撤销",
        tone: "danger",
        run: async () => {
          const result = await window.muxi.agentActions.applyUndo({
            actionId: action.id,
            confirm: "确认撤销本次写入",
          }) as Result<AgentUndoResult>;
          if (!result.ok) { setNotice(result.error); return; }
          setNotice(`已撤销：删除 ${result.data.deletedAssets} 个素材记录、${result.data.deletedEvidence} 条证据记录。`);
          await refreshAgentActions(action.projectId);
          void refreshAgentActivity();
        },
      });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "撤销失败");
    } finally {
      setUndoBusy(false);
    }
  }

  async function refreshDeveloperWorkspace() {
    const [workspaceResult, auditResult] = await Promise.all([
      window.muxi.developerAgent.workspace() as Promise<Result<DeveloperWorkspace>>,
      window.muxi.developerAgent.audit() as Promise<Result<DeveloperAudit[]>>,
    ]);
    if (workspaceResult.ok) {
      setDeveloperWorkspace(workspaceResult.data);
      setDeveloperFiles(workspaceResult.data.files || []);
    }
    if (auditResult.ok) setDeveloperAudit(auditResult.data);
    void refreshAgentActivity();
  }

  async function clearCurrentConversation() {
    const scope: ConversationScope | null = mode === "development"
      ? developerWorkspace?.configured ? "developer" : null
      : selectedProjectId === "__all__" ? "production_portfolio"
        : selectedProjectId ? "production_project" : null;
    if (!scope) return;
    // C-01：确认弹窗改用共享 ConfirmDialog，原生 window.confirm 的样式与焦点管理都不可控。
    confirm({
      title: "清空本机对话记录",
      confirmLabel: "清空对话",
      description: "清空当前角色与当前项目/工作区的本机对话记录？此操作不可撤销，但不会影响项目数据与已有产物。",
      run: async () => {
        const input = scope === "production_project"
          ? { scope, projectId: selectedProjectId }
          : { scope };
        const result = await window.muxi.agentConversation.clear(input) as Result<{ cleared: boolean }>;
        if (!result.ok) { setNotice(result.error); return; }
        if (scope === "developer") setDeveloperChat([]);
        else setChatLines([]);
        setNotice(result.data.cleared ? "当前对话记录已从本机数据库清空" : "当前没有可清空的对话记录");
      },
    });
  }

  async function chooseDeveloperWorkspace() {
    setDeveloperBusy(true);
    setNotice("");
    try {
      const result = await window.muxi.developerAgent.selectWorkspace() as Result<{ path: string; fileCount: number } | null>;
      if (!result.ok) throw new Error(result.error);
      if (!result.data) return;
      setDeveloperChat([]);
      setDeveloperPatch(null);
      setDeveloperCheck(null);
      await refreshDeveloperWorkspace();
      setNotice("代码工作区已连接，可开始让 Agent 理解代码库");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "选择代码工作区失败");
    } finally {
      setDeveloperBusy(false);
    }
  }

  async function sendDeveloperMessage() {
    const message = developerInput.trim();
    if (!message || !developerWorkspace?.configured || developerBusy) return;
    const next = [...developerChat, { role: "user" as const, content: message }];
    const sentAt = ++sendSequence.current;
    setDeveloperChat(next);
    setDeveloperInput("");
    setDeveloperBusy(true);
    setNotice("");
    try {
      const result = await window.muxi.developerAgent.chat({ message, history: trimChatHistory(developerChat) }) as Result<{ reply: string; pendingPatch: { id: string } | null }>;
      if (!result.ok) throw new Error(result.error);
      if (sentAt !== sendSequence.current) return;
      setDeveloperChat((current) => [...current, { role: "assistant", content: result.data.reply }]);
      void refreshAgentUsage();
      void refreshAgentActivity();
      if (result.data.pendingPatch?.id) {
        const patchResult = await window.muxi.developerAgent.getPatch({ patchId: result.data.pendingPatch.id }) as Result<DeveloperPatch>;
        if (patchResult.ok) setDeveloperPatch(patchResult.data);
      }
      await refreshDeveloperWorkspace();
    } catch (error) {
      // The turn was never persisted on failure, so drop the optimistic line instead of leaving a
      // message that looks sent; the text goes back to the input box so nothing is lost.
      if (sentAt === sendSequence.current) {
        setDeveloperChat(developerChat);
        setDeveloperInput((current) => current || message);
      }
      setNotice(error instanceof Error ? error.message : "开发 Agent 请求失败");
    } finally {
      setDeveloperBusy(false);
    }
  }

  async function applyDeveloperPatch() {
    if (!developerPatch || developerBusy) return;
    setDeveloperBusy(true);
    try {
      const result = await window.muxi.developerAgent.applyPatch({ patchId: developerPatch.id }) as Result<{ applied: string[]; cancelled?: boolean }>;
      if (!result.ok) throw new Error(result.error);
      if (result.data.cancelled) { setNotice("已取消应用，补丁仍保留在待审查列表中"); return; }
      setNotice("补丁已应用：" + result.data.applied.join("、"));
      setDeveloperPatch(null);
      await refreshDeveloperWorkspace();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "补丁应用失败");
    } finally {
      setDeveloperBusy(false);
    }
  }

  async function discardDeveloperPatch() {
    if (!developerPatch || developerBusy) return;
    const result = await window.muxi.developerAgent.discardPatch({ patchId: developerPatch.id }) as Result<{ discarded: boolean }>;
    if (!result.ok) setNotice(result.error);
    else {
      setDeveloperPatch(null);
      setNotice(result.data.discarded ? "待审查补丁已丢弃" : "补丁已过期或不存在");
    }
  }

  async function runDeveloperCheck(command: "typecheck" | "test" | "build") {
    if (!developerWorkspace?.configured || developerBusy) return;
    setDeveloperBusy(true);
    setDeveloperCheckRunning(true);
    setDeveloperCheck(null);
    setNotice("正在执行固定验证命令：npm run " + command + "（已禁用隐式 pre/post 生命周期脚本）");
    try {
      const result = await window.muxi.developerAgent.runCheck({ command }) as Result<DeveloperCheck>;
      if (!result.ok) throw new Error(result.error);
      setDeveloperCheck(result.data);
      setNotice(result.data.cancelled ? "验证命令已取消" : result.data.ok ? "验证通过：npm run " + command : "验证失败：npm run " + command + "，请检查输出");
      await refreshDeveloperWorkspace();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "验证命令执行失败");
    } finally {
      setDeveloperCheckRunning(false);
      setDeveloperBusy(false);
    }
  }

  async function cancelDeveloperCheck() {
    const result = await window.muxi.developerAgent.cancelCheck() as Result<{ cancelled: boolean }>;
    if (!result.ok) setNotice(result.error);
    else setNotice(result.data.cancelled ? "已发送取消请求，正在终止验证进程树…" : "当前没有正在运行的验证命令");
  }

  useEffect(() => {
    if (mode !== "production" || !activeRun || !["queued", "running"].includes(activeRun.status)) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const result = await window.muxi.ai.getRun({ runId: activeRun.id }) as Result<AgentRun>;
      if (!cancelled && result.ok) {
        setActiveRun(result.data);
        // 任务结束后刷新台账：只有真的写过本机数据，才会出现可撤销记录。
        // 台账在主进程任务收尾时写入，稍等一拍再读，避免读到尚未落库的空结果。
        if (!["queued", "running"].includes(result.data.status)) {
          window.setTimeout(() => { void refreshAgentActions(); }, 400);
        }
      }
    }, 1200);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [mode, activeRun?.id, activeRun?.status]);

  async function sendProductionMessage() {
    const message = chatInput.trim();
    if (!message || !selectedProjectId || chatBusy) return;
    const nextLines = [...chatLines, { role: "user" as const, content: message }];
    const sentAt = ++sendSequence.current;
    setChatLines(nextLines);
    setChatInput("");
    setChatBusy(true);
    setNotice("");
    try {
      if (selectedProjectId === "__all__") {
        const result = await window.muxi.ai.portfolioChat({ message, history: trimChatHistory(chatLines) }) as Result<{ reply: string; providerReady: boolean; projectCount: number }>;
        if (!result.ok) throw new Error(result.error);
        if (sentAt !== sendSequence.current) return;
        setChatLines((current) => [...current, { role: "assistant", content: result.data.reply }]);
        void refreshAgentUsage();
        void refreshAgentActivity();
        setActiveRun(null);
        setNotice("跨项目会话为只读规划，不会启动生产任务；执行时请切换到具体项目。");
      } else {
        const result = await window.muxi.ai.agentChat({ projectId: selectedProjectId, message, history: trimChatHistory(chatLines) }) as Result<{ reply: string; run?: AgentRun | null; workflowRun?: { id: string; status: string } | null; proposal?: { kind: "scan_assets" | "prepare_local_evidence" | "short_drama_batch_edit"; label: string; blockedReason?: string } | null }>;
        if (!result.ok) throw new Error(result.error);
        if (sentAt !== sendSequence.current) return;
        setChatLines((current) => [...current, { role: "assistant", content: result.data.reply }]);
        void refreshAgentUsage();
        void refreshAgentActivity();
        // Chat only proposes: the run starts when the operator confirms the card below.
        setProposal(result.data.proposal ?? null);
        if (result.data.run) setActiveRun(result.data.run);
        if (result.data.workflowRun) setActiveWorkflowRunId(result.data.workflowRun.id);
      }
    } catch (error) {
      if (sentAt === sendSequence.current) {
        setChatLines(chatLines);
        setChatInput((current) => current || message);
      }
      setNotice(error instanceof Error ? error.message : "Agent 请求失败");
    } finally {
      setChatBusy(false);
    }
  }

  async function confirmProposal() {
    if (!proposal || proposalBusy || !selectedProjectId || selectedProjectId === "__all__") return;
    const projectId = selectedProjectId;
    setProposalBusy(true);
    setNotice("");
    try {
      if (proposal.kind === "short_drama_batch_edit") {
        const raw = await window.muxi.workflows.create({ projectId, workflowId: "short-drama.batch-edit" });
        const result = raw as Result<{ id: string; projectId: string }>;
        if (!result.ok) throw new Error(result.error);
        if (result.data.projectId !== projectId) throw new Error("工作流返回的项目与当前项目不一致，已拒绝显示。");
        setActiveWorkflowRunId(result.data.id);
        setNotice("短剧批量剪辑工作流已创建并提交调度；高风险阶段仍会停下等待你批准。");
      } else {
        const raw = await window.muxi.ai.startRun({ projectId, tool: proposal.kind === "scan_assets" ? "scan_project" : "prepare_local_evidence", approved: true });
        const result = raw as Result<AgentRun>;
        if (!result.ok) throw new Error(result.error);
        setActiveRun(result.data);
        setNotice("本地任务已按你的确认启动；进度显示在下方，可随时取消。");
      }
      setProposal(null);
      void refreshAgentActivity();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "任务启动失败");
    } finally {
      setProposalBusy(false);
    }
  }

  async function cancelActiveRun() {
    if (!activeRun) return;
    const result = await window.muxi.ai.cancelRun({ runId: activeRun.id }) as Result<AgentRun>;
    if (result.ok) setActiveRun(result.data);
    else setNotice(result.error);
  }


  async function saveRole(role: RoleMeta) {
    const binding = bindings[role.key];
    if (!binding?.providerId || !binding.model) {
      setNotice("请先选择 Provider 和模型");
      return;
    }
    setBusy(role.key);
    setNotice("");
    try {
      const result = await window.muxi.providers.setRole({ role: role.key, ...binding }) as Result<null>;
      if (!result.ok) throw new Error(result.error);
      setNotice(role.label + "配置已保存");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(null);
    }
  }

  async function refreshModels(providerId: string) {
    setBusy(providerId);
    try {
      const result = await window.muxi.providers.models({ providerId, refresh: true }) as Result<{ stored?: Model[] }>;
      if (!result.ok) throw new Error(result.error);
      setModels((current) => ({ ...current, [providerId]: result.data.stored || [] }));
      setNotice("模型列表已刷新");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "模型列表刷新失败");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mui-page mui-agent-workbench">
      <PageHeader
        icon={Bot}
        eyebrow="Agent 工作台"
        title={mode === "production" ? "生产助手" : "开发工程师"}
        subtitle={mode === "production"
          ? "描述制作目标，小幕基于本机真实状态规划下一步，写入操作均需你确认。"
          : "在指定工作区理解代码、生成待审补丁，并通过固定命令做检查与构建。"}
        actions={(
          <div className="mui-agent-head-actions">
            <div className="mui-agent-mode" role="tablist" aria-label="Agent 角色">
              <button type="button" role="tab" aria-selected={mode === "production"} onClick={() => setMode("production")} className={`mui-agent-mode__btn ${mode === "production" ? "is-active" : ""}`}>
                <Clapperboard size={15} /> 生产助手
              </button>
              <button type="button" role="tab" aria-selected={mode === "development"} onClick={() => setMode("development")} className={`mui-agent-mode__btn ${mode === "development" ? "is-active" : ""}`}>
                <Code2 size={15} /> 开发工程师
              </button>
            </div>
            <button type="button" className="mui-agent-detail-btn" aria-label="查看活动与用量" title="活动与用量" onClick={() => setDetailOpen(true)}>
              <PanelRight size={16} />
            </button>
          </div>
        )}
      />
      <div className={`mui-agent-shell ${mode === "development" ? "is-solo" : ""}`}>
        {mode === "production" && (
          <aside className="mui-agent-rail" aria-label="会话范围">
            <button
              type="button"
              className="mui-agent-new"
              onClick={() => { setChatLines([]); setProposal(null); setActiveRun(null); setActiveWorkflowRunId(null); void clearCurrentConversation(); }}
              disabled={chatBusy}
            >
              <Plus size={15} /> 新建对话
            </button>
            <div className="mui-agent-rail__label">会话范围</div>
            <div className="mui-agent-rail__list">
              <button
                type="button"
                className={`mui-agent-rail__item ${selectedProjectId === "__all__" ? "is-active" : ""}`}
                onClick={() => { setSelectedProjectId("__all__"); setChatLines([]); setActiveRun(null); setActiveWorkflowRunId(null); setProposal(null); }}
              >
                <Layers size={14} /><span>跨项目统筹</span>
              </button>
              {projects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  className={`mui-agent-rail__item ${selectedProjectId === project.id ? "is-active" : ""}`}
                  onClick={() => { setSelectedProjectId(project.id); setChatLines([]); setActiveRun(null); setActiveWorkflowRunId(null); setProposal(null); }}
                >
                  <FolderOpen size={14} /><span>{project.name}</span>
                </button>
              ))}
              {projects.length === 0 && <p className="mui-agent-rail__empty">还没有项目</p>}
            </div>
            <button type="button" className="mui-agent-rail__foot" onClick={() => setDetailOpen(true)}>
              <span className={`mui-agent-dot ${configuredCount === roles.length ? "is-ready" : ""}`} aria-hidden="true" />
              <span>角色 {configuredCount}/{roles.length}</span>
              <span className="mui-agent-rail__foot-link">配置</span>
            </button>
          </aside>
        )}
        <main className="mui-agent-stage">
          <div className="mui-agent-modelbar">
            <span className={`mui-agent-dot ${configuredCount === roles.length ? "is-ready" : ""}`} aria-hidden="true" />
            <span className="mui-agent-modelbar__text">
              {configuredCount === roles.length
                ? `模型已就绪 · ${configuredCount}/${roles.length} 个角色`
                : `模型未就绪 · ${configuredCount}/${roles.length} 个角色`}
            </span>
            <Link className="mui-agent-modelbar__link" to="/settings">管理 Provider 与 API Key</Link>
          </div>

          <details className="mui-agent-config">
            <summary>
              <span>模型绑定</span>
              <span className="mui-agent-config__hint">{roles.map((role) => role.label).join(" · ")}</span>
              <span className="mui-agent-config__chevron" aria-hidden="true">›</span>
            </summary>
            <div className="mui-agent-config__body">
            {loading ? <div className="py-6 text-sm" style={{ color: "var(--color-text-muted)" }}>正在读取模型配置…</div> : roles.map((role) => {
              const binding = bindings[role.key] || { providerId: "", model: "" };
              const availableModels = models[binding.providerId] || [];
              return <div key={role.key} className="rounded-xl p-4 space-y-3" style={{ border: "1px solid var(--color-border)" }}>
                <div><div className="font-medium">{role.label}</div><div className="text-xs mt-1" style={{ color: "var(--color-text-dim)" }}>{role.description}</div></div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="text-sm space-y-1 block">Provider
                    <select className="mui-input w-full" value={binding.providerId} onChange={(event) => setBindings((current) => ({ ...current, [role.key]: { providerId: event.target.value, model: "" } }))}>
                      <option value="">选择服务商</option>
                      {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.display_name}{provider.enabled && provider.hasKey ? "" : "（不可用）"}</option>)}
                    </select>
                  </label>
                  <label className="text-sm space-y-1 block">模型
                    <select className="mui-input w-full" value={binding.model} onChange={(event) => setBindings((current) => ({ ...current, [role.key]: { ...binding, model: event.target.value } }))} disabled={!binding.providerId}>
                      <option value="">选择模型</option>
                      {providers.find((provider) => provider.id === binding.providerId)?.default_model && !availableModels.some((model) => model.model_id === providers.find((provider) => provider.id === binding.providerId)?.default_model) && <option value={providers.find((provider) => provider.id === binding.providerId)!.default_model}>{providers.find((provider) => provider.id === binding.providerId)!.default_model}（Provider 默认）</option>}
                      {availableModels.map((model) => <option key={model.model_id} value={model.model_id}>{model.display_name || model.model_id}</option>)}
                      {binding.model && !availableModels.some((model) => model.model_id === binding.model) && <option value={binding.model}>{binding.model}（已绑定）</option>}
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="mui-btn" disabled={!binding.providerId || busy === binding.providerId} onClick={() => void refreshModels(binding.providerId)}><RefreshCw size={14} />刷新模型</button>
                  <button type="button" className="mui-btn mui-btn-primary" disabled={!binding.providerId || !binding.model || providers.find((provider) => provider.id === binding.providerId)?.enabled !== 1 || !providers.find((provider) => provider.id === binding.providerId)?.hasKey || busy === role.key} onClick={() => void saveRole(role)}><Save size={14} />{busy === role.key ? "保存中…" : "保存绑定"}</button>
                </div>
              </div>;
            })}
            {!loading && providers.length === 0 && <div className="rounded-lg p-4 text-sm" style={{ background: "var(--glass-bg-soft)" }}>尚未配置模型服务商。请先到<Link className="underline mx-1" to="/settings">设置 → AI 服务商</Link>添加 Provider 并保存 API Key。</div>}
            </div>
          </details>

          {notice && <div role="status" className="mui-agent-notice">{notice}</div>}

          {mode === "production" ? <div className="mui-agent-chat">
            <div className="mui-agent-thread" role="log" aria-live="polite" aria-label="对话记录">
              {chatLines.length === 0 ? (
                <div className="mui-agent-empty">
                  <div className="mui-agent-empty__icon"><Sparkles size={20} /></div>
                  <p className="mui-agent-empty__title">今天想做什么？</p>
                  <p className="mui-agent-empty__hint">左侧选择会话范围：跨项目统筹只做只读规划，选具体项目才能执行生产操作。涉及写入或云端的动作都会先让你确认。</p>
                  {guideDismissed && (
                    <div className="mui-agent-suggest">
                      {["这个项目现在卡在哪一步？", "有哪些候选还没审核？", "帮我规划三条连续成片"].map((hint) => (
                        <button key={hint} type="button" className="mui-agent-suggest__chip" onClick={() => setChatInput(hint)}>{hint}</button>
                      ))}
                    </div>
                  )}
                </div>
              ) : chatLines.map((line, index) => (
                <div key={index} className={`mui-agent-msg ${line.role === "user" ? "is-user" : "is-agent"}`}>
                  <span className="mui-agent-msg__bubble">{line.content}</span>
                </div>
              ))}
            </div>
            {selectedProjectId === "__all__" && <details className="mui-agent-knowledge">
              <summary className="mui-agent-knowledge__summary">跨项目剧情知识 · 本机检索</summary>
              <div className="mui-agent-knowledge__body space-y-2">
              <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>仅检索各项目中已由人工确认的人物、关系、事件和剧情线；查询在本机 SQLite 执行，不调用模型、不上传剧情内容。</p>
              <div className="flex gap-2">
                <input className="mui-input min-w-0 flex-1" value={knowledgeQuery} onChange={(event) => setKnowledgeQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void searchPortfolioKnowledge(); }} placeholder="搜索人物、关系、剧情事件…" />
                <button type="button" className="mui-btn" disabled={!knowledgeQuery.trim() || knowledgeBusy} onClick={() => void searchPortfolioKnowledge()}>{knowledgeBusy ? "搜索中…" : "本机搜索"}</button>
              </div>
              {knowledgeHits.length > 0 ? <div className="space-y-2 max-h-56 overflow-y-auto">
                {knowledgeHits.map((hit, index) => <div key={hit.kind + hit.projectId + hit.title + index} className="rounded-lg p-2 text-xs" style={{ border: "1px solid var(--color-border)" }}>
                  <div className="flex justify-between gap-2"><strong>{hit.title}</strong><span style={{ color: "var(--color-text-dim)" }}>{hit.projectName} · {({ entity: "人物/实体", event: "剧情事件", relation: "人物关系", thread: "剧情线" } as const)[hit.kind]}</span></div>
                  {hit.summary && <p className="mt-1 whitespace-pre-wrap">{hit.summary}</p>}
                  {hit.kind === "event" && hit.episodeOrder !== null && <p className="mt-1" style={{ color: "var(--color-text-dim)" }}>第 {hit.episodeOrder} 集 · {Math.round((hit.sourceStartMs || 0) / 1000)}–{Math.round((hit.sourceEndMs || 0) / 1000)} 秒</p>}
                  <button type="button" className="mt-2 text-[11px] underline" onClick={() => {
                    const kindLabel = ({ entity: "人物/实体", event: "剧情事件", relation: "人物关系", thread: "剧情线" } as const)[hit.kind];
                    const snippet = `[本机检索·人工确认] 项目：${hit.projectName}；类型：${kindLabel}；标题：${hit.title}；内容：${hit.summary}${hit.kind === "event" && hit.episodeOrder !== null ? `；第 ${hit.episodeOrder} 集，${Math.round((hit.sourceStartMs || 0) / 1000)}–${Math.round((hit.sourceEndMs || 0) / 1000)} 秒` : ""}`;
                    setChatInput((current) => current ? current + "\n\n" + snippet : snippet);
                    setNotice("已加入聊天草稿；只有点击发送后才会发送给当前生产模型。");
                  }}>加入聊天草稿</button>
                </div>)}
              </div> : <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>输入关键词后搜索。只会返回人工确认的剧情知识，不会把模型推断内容当成事实。</p>}
              </div>
            </details>}
            {!guideDismissed && <AgentStarterGuide
              steps={guideSteps}
              currentIndex={guideIndex < 0 ? guideSteps.length - 1 : guideIndex}
              suggestions={STARTER_QUESTIONS}
              onSuggestion={(text) => setChatInput(text)}
              onDismiss={() => {
                setGuideDismissed(true);
                try { window.localStorage.setItem(STARTER_GUIDE_DISMISS_KEY, "1"); } catch { /* 存不了偏好不影响使用 */ }
              }}
              footer={projects.length === 0 ? <Link className="text-xs underline" to="/projects">还没有项目，先创建或导入一个</Link> : undefined}
            />}
            <div className="mui-agent-compose">
              <textarea
                className="mui-input mui-agent-compose__input"
                value={chatInput}
                onChange={(event) => setChatInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void sendProductionMessage();
                  }
                }}
                placeholder="告诉生产助手你要完成什么…（Enter 发送，Shift+Enter 换行）"
                disabled={!selectedProjectId || chatBusy}
                rows={3}
              />
              <div className="mui-agent-compose__bar">
                <span className="mui-agent-compose__hint">{selectedProjectId === "__all__" ? "跨项目只读上下文 · 不执行写入" : "单项目上下文 · 操作受主进程授权约束"}</span>
                <button type="button" className="mui-btn mui-btn-primary" disabled={!selectedProjectId || !chatInput.trim() || chatBusy} onClick={() => void sendProductionMessage()}>{chatBusy ? "处理中…" : "发送"}</button>
              </div>
            </div>
            {proposal && <div className="rounded-lg p-3 space-y-2" style={{ border: "1px solid var(--color-warning, var(--color-border))" }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs">等待你确认 · {proposal.label}</span>
                <button type="button" className="mui-btn mui-btn-primary" disabled={proposalBusy || Boolean(proposal.blockedReason) || selectedProjectId === "__all__"} onClick={() => void confirmProposal()}>{proposalBusy ? "启动中…" : "确认执行"}</button>
              </div>
              <p className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>未点击确认前不会在本机执行任何操作。</p>
              {proposal.blockedReason && <p className="text-xs text-red-400">{proposal.blockedReason}</p>}
            </div>}
            {activeWorkflowRunId && <Link className="text-sm underline inline-flex items-center gap-1" to={`/project/${selectedProjectId}/workflow`}>查看刚启动的短剧批量剪辑工作流 <Bot size={14} /></Link>}
            {activeRun && <div className="rounded-lg p-3 space-y-2" style={{ border: "1px solid var(--color-border)" }}>
              <div className="flex items-center justify-between gap-2"><strong className="text-sm">本地任务 · {activeRun.status}</strong>{["queued", "running"].includes(activeRun.status) && <button type="button" className="mui-btn" onClick={() => void cancelActiveRun()}>取消任务</button>}</div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--color-border)" }}><div className="h-full" style={{ width: activeRun.progress + "%", background: "var(--color-mint)" }} /></div>
              <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>{activeRun.currentStep}</p>
              {activeRun.error && <p className="text-sm text-red-400">{activeRun.error}</p>}
            </div>}
            {selectedProjectId !== "__all__" && latestAppliedAction && <div className="rounded-lg p-3 space-y-1" style={{ border: "1px solid var(--color-border)" }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-sm">最近一次本机写入 · {latestAppliedAction.title}</strong>
                <button type="button" className="mui-btn" disabled={undoBusy} onClick={() => void undoAgentAction(latestAppliedAction)}>{undoBusy ? "处理中…" : "撤销这次写入"}</button>
              </div>
              <p className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>{latestAppliedAction.detail} · {new Date(latestAppliedAction.createdAt).toLocaleString()}</p>
              <p className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>撤销前会先做只读影响预览；被后续步骤引用的数据不会被删除。</p>
            </div>}
            {projects.length === 0 && <Link className="underline text-sm" to="/projects">创建或导入项目</Link>}
          </div> : <div className="mui-card p-5 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div><h3 className="font-semibold flex items-center gap-2"><Bot size={17} />本地开发工程师</h3><p className="text-xs mt-1" style={{ color: "var(--color-text-dim)" }}>所选工作区的源码片段会发送到当前绑定的开发模型服务商；密钥文件和隐藏配置会被排除。对话内容以普通文本保存在本机 SQLite（不加密），可随时清空；补丁应用与验证命令还需通过系统确认。</p></div>
              <button type="button" className="mui-btn mui-btn-primary" disabled={developerBusy} onClick={() => void chooseDeveloperWorkspace()}><Code2 size={15} />{developerWorkspace?.configured ? "更换工作区" : "选择代码工作区"}</button>
            </div>
            {developerWorkspace?.configured ? <>
              <div className="rounded-lg p-3 space-y-1" style={{ background: "var(--glass-bg-soft)" }}>
                <div className="text-xs" style={{ color: "var(--color-text-dim)" }}>当前工作区 · {developerFiles.length} 个可访问文件（最多 400 个）</div>
                <div className="text-sm break-all">{developerWorkspace.path}</div>
                <details className="text-xs"><summary className="cursor-pointer">查看可访问文件列表</summary><div className="mt-2 max-h-36 overflow-y-auto space-y-1 font-mono">{developerFiles.map((file) => <div key={file}>{file}</div>)}</div></details>
              </div>
              <div className="flex justify-end"><button type="button" className="text-xs underline" onClick={() => void clearCurrentConversation()} disabled={developerBusy}>清空本机对话</button></div>
              <div className="space-y-2 max-h-64 overflow-y-auto rounded-lg p-3" style={{ background: "var(--glass-bg-soft)" }}>
                {developerChat.length === 0 ? <p className="text-sm" style={{ color: "var(--color-text-dim)" }}>例如：先梳理项目架构和测试方式；定位某个 Bug 并提出最小修复；为模块补充单元测试。Agent 会先读取相关源码，补丁只暂存不直接写入。</p> : developerChat.map((line, index) => <div key={index} className={line.role === "user" ? "text-right" : "text-left"}><span className="inline-block max-w-[95%] rounded-lg px-3 py-2 text-sm text-left whitespace-pre-wrap" style={{ background: line.role === "user" ? "var(--notice-bg-primary)" : "var(--color-surface)", border: `1px solid ${line.role === "user" ? "var(--notice-border-primary)" : "var(--color-border)"}` }}>{line.content}</span></div>)}
                {developerBusy && <div className="text-xs" style={{ color: "var(--color-text-dim)" }}>Agent 正在分析工作区…</div>}
              </div>
              <div className="flex gap-2 items-end">
                <textarea className="mui-input w-full min-h-20" value={developerInput} onChange={(event) => setDeveloperInput(event.target.value)} placeholder="描述要理解、修改或排查的代码任务…" disabled={developerBusy} />
                <button type="button" className="mui-btn mui-btn-primary" disabled={!developerInput.trim() || developerBusy} onClick={() => void sendDeveloperMessage()}>发送</button>
              </div>
              {developerPatch && <div className="rounded-xl p-4 space-y-3" style={{ border: "1px solid var(--color-warning, var(--color-border))" }}>
                <div className="flex items-center justify-between flex-wrap gap-2"><strong className="text-sm">待审查补丁 · {developerPatch.files.length} 个文件</strong><span className="text-xs">尚未写入磁盘</span></div>
                {developerPatch.files.map((file) => <details key={file.path} className="rounded-lg p-2" style={{ background: "var(--glass-bg-soft)" }} open={developerPatch.files.length === 1}>
                  <summary className="cursor-pointer text-sm font-medium">{file.path} · {file.reason}</summary>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 mt-2">
                    <div><div className="text-xs mb-1">修改前</div><pre className="text-xs whitespace-pre-wrap overflow-auto max-h-64 p-2 rounded" style={{ background: "var(--color-panel)" }}>{file.previousContent ?? "（新文件）"}</pre></div>
                    <div><div className="text-xs mb-1">修改后</div><pre className="text-xs whitespace-pre-wrap overflow-auto max-h-64 p-2 rounded" style={{ background: "var(--color-panel)" }}>{file.content}</pre></div>
                  </div>
                </details>)}
                <div className="flex flex-wrap gap-2"><button type="button" className="mui-btn mui-btn-primary" disabled={developerBusy} onClick={() => void applyDeveloperPatch()}>审查后应用补丁</button><button type="button" className="mui-btn" disabled={developerBusy} onClick={() => void discardDeveloperPatch()}>丢弃补丁</button></div>
              </div>}
              <div className="space-y-2">
                <div className="text-sm font-medium">固定白名单验证命令（每次点击单独启动）</div><p className="text-xs" style={{ color: "var(--color-text-dim)" }}>命令只允许类型检查、单元测试和构建；这些 npm 脚本仍以当前用户权限运行，请先检查工作区 package.json 中的 scripts，再点击执行。</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="mui-btn" disabled={developerBusy} onClick={() => void runDeveloperCheck("typecheck")}>运行类型检查</button>
                  <button type="button" className="mui-btn" disabled={developerBusy} onClick={() => void runDeveloperCheck("test")}>运行单元测试</button>
                  <button type="button" className="mui-btn" disabled={developerBusy} onClick={() => void runDeveloperCheck("build")}>运行构建</button>
                  {developerCheckRunning && <button type="button" className="mui-btn" onClick={() => void cancelDeveloperCheck()}>取消当前命令</button>}
                </div>
                {developerCheck && <div className="rounded-lg p-3 space-y-2" style={{ background: "var(--glass-bg-soft)" }}>
                  <div className="flex justify-between items-center"><strong className="text-sm">npm run {developerCheck.command}</strong><span className="text-xs">{developerCheck.cancelled ? "已取消" : developerCheck.ok ? "通过" : "失败"} · {Math.round(developerCheck.durationMs / 1000)} 秒</span></div>
                  <pre className="text-xs whitespace-pre-wrap overflow-auto max-h-64">{developerCheck.stdout}</pre><pre className="text-xs whitespace-pre-wrap overflow-auto max-h-64">{developerCheck.stderr}</pre>
                </div>}
              </div>
              <div className="space-y-2">
                <div className="text-sm font-medium">最近操作审计</div>
                <div className="max-h-32 overflow-y-auto space-y-1">{developerAudit.slice(0, 12).map((entry) => <div key={entry.id} className="text-xs flex justify-between gap-2"><span>{entry.action}</span><span style={{ color: "var(--color-text-dim)" }}>{new Date(entry.createdAt).toLocaleString()}</span></div>)}{developerAudit.length === 0 && <div className="text-xs" style={{ color: "var(--color-text-dim)" }}>暂无记录</div>}</div>
              </div>
            </> : <div className="rounded-lg p-5 text-sm" style={{ background: "var(--glass-bg-soft)" }}>先选择你要交给 Agent 操作的本地代码文件夹。工作区路径保存在本机；切换工作区会清除尚未应用的待审查补丁。</div>}
          </div>}
        </main>
      </div>
      {detailOpen && (
        <>
          <div className="mui-agent-detail-mask" onClick={() => setDetailOpen(false)} />
          <aside className="mui-agent-detail" aria-label="活动与用量">
            <div className="mui-agent-detail__head">
              <strong>活动与用量</strong>
              <button type="button" className="mui-icon-btn" onClick={() => setDetailOpen(false)} aria-label="关闭详情"><X size={16} /></button>
            </div>
            <div className="mui-agent-detail__body">
          <div className="mui-card p-4 space-y-3">
            <div className="flex justify-between items-center gap-2"><h3 className="font-semibold">统一 Agent 活动历史</h3><button type="button" className="text-xs underline" onClick={() => void refreshAgentActivity()}>刷新</button></div>
            {agentActivity.length === 0 ? <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>尚无生产任务、工作流或开发操作记录</p> : agentActivity.slice(0, 18).map((item) => <div key={item.type + item.id} className="py-2 space-y-1" style={{ borderBottom: "1px solid var(--color-border)" }}>
              <div className="flex justify-between gap-2 text-xs"><strong>{item.label}</strong><span>{item.status}</span></div>
              <div className="text-xs" style={{ color: "var(--color-text-dim)" }}>{item.projectName || item.contextName || (item.type === "developer" ? "开发工作区" : "MUXI")}{item.detail ? " · " + item.detail : ""}</div>
              <div className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>{new Date(item.createdAt).toLocaleString()}</div>
            </div>)}
          </div>
          <div className="mui-card p-4 space-y-3">
            <h3 className="font-semibold">模型配置概览</h3>
            <div className="text-sm flex justify-between"><span>已连接 Provider</span><strong>{providers.filter((provider) => provider.enabled && provider.hasKey).length}</strong></div>
            <div className="text-sm flex justify-between"><span>已登记模型</span><strong>{Object.values(models).reduce((sum, rows) => sum + rows.length, 0)}</strong></div>
            <div className="text-sm flex justify-between"><span>当前角色模型</span><strong>{configuredCount}/{roles.length}</strong></div>
            <Link to="/settings" className="text-sm underline inline-flex items-center gap-1">管理服务商和密钥 <CheckCircle2 size={14} /></Link>
          </div>
          <div className="mui-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">Agent 模型用量 · 近 30 天</h3><button type="button" className="text-xs underline" onClick={() => void refreshAgentUsage()}>刷新</button></div>
            {agentUsage ? <>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>模型调用</div><strong>{agentUsage.calls.toLocaleString()}</strong></div>
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>估算费用</div><strong>{agentUsage.estimatedCostUsd === null ? "未配置完整单价" : "$" + agentUsage.estimatedCostUsd.toFixed(6)}</strong></div>
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>输入 Token</div><strong>{agentUsage.promptTokens.toLocaleString()}</strong></div>
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>输出 Token</div><strong>{agentUsage.completionTokens.toLocaleString()}</strong></div>
              </div>
              {agentUsage.unpricedCalls > 0 && <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>{agentUsage.unpricedCalls} 次调用缺少完整 Token 用量或 Provider 单价，未计入费用估算。</p>}
              {agentUsage.byRole.slice(0, 6).map((item) => <div key={item.scope + item.role + item.providerId + item.model} className="flex justify-between gap-2 text-xs" style={{ borderTop: "1px solid var(--color-border)", paddingTop: 6 }}>
                <span className="min-w-0"><strong>{item.role}</strong><span className="block truncate" style={{ color: "var(--color-text-dim)" }}>{item.model} · {item.calls} 次</span></span>
                <span className="shrink-0">{item.estimatedCostUsd === null ? "未计价" : "$" + item.estimatedCostUsd.toFixed(6)}</span>
              </div>)}
              <p className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>费用按 Provider 中填写的每百万 Token 单价估算，不等同于服务商账单；未返回用量的模型调用不会被推算。</p>
            </> : <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>正在读取用量统计…</p>}
          </div>
          <div className="mui-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">工具调用指标 · 近 30 天</h3><button type="button" className="text-xs underline" onClick={() => void refreshToolMetrics()}>刷新</button></div>
            {toolMetrics ? <>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>工具调用</div><strong>{toolMetrics.calls.toLocaleString()}</strong></div>
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>平均耗时</div><strong>{toolMetrics.avgDurationMs} ms</strong></div>
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>成功</div><strong>{toolMetrics.okCalls.toLocaleString()}</strong></div>
                <div><div className="text-xs" style={{ color: "var(--color-text-dim)" }}>被拦截 / 失败</div><strong>{toolMetrics.rejectedCalls.toLocaleString()} / {toolMetrics.errorCalls.toLocaleString()}</strong></div>
              </div>
              {toolMetrics.byTool.length === 0
                ? <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>还没有工具调用记录。问一句"这个项目卡在哪一步"就会触发只读查询。</p>
                : toolMetrics.byTool.slice(0, 6).map((item) => <div key={item.tool} className="flex justify-between gap-2 text-xs" style={{ borderTop: "1px solid var(--color-border)", paddingTop: 6 }}>
                  <span className="min-w-0"><strong>{item.tool}</strong><span className="block truncate" style={{ color: "var(--color-text-dim)" }}>{item.calls} 次 · 平均 {item.avgDurationMs} ms</span></span>
                  <span className="shrink-0">{item.errorCalls + item.rejectedCalls > 0 ? `异常 ${item.errorCalls + item.rejectedCalls}` : "全部成功"}</span>
                </div>)}
              <p className="text-[11px]" style={{ color: "var(--color-text-dim)" }}>只统计主进程实际执行的只读工具，不包含模型调用本身；参数被白名单拦下的请求也会记一笔。</p>
            </> : <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>正在读取工具指标…</p>}
          </div>
          <div className="mui-card p-4 space-y-2">
            <h3 className="font-semibold">权限隔离原则</h3>
            <p className="text-sm" style={{ color: "var(--color-text-dim)" }}>生产角色只开放 MUXI 生产业务工具；开发角色只能访问用户明确选择的本地工作区，补丁需人工审查后应用，验证命令单独点击启动并可取消。验证脚本仍以当前系统账户权限运行，执行前必须审查 package.json；当前不是操作系统级沙箱。两类角色不会因为共享 Provider 而共享工具权限。</p>
          </div>
            </div>
          </aside>
        </>
      )}
      {dialog}
    </div>
  );
}
