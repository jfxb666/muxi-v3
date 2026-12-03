import type { AgentAction } from "./agent-intent";

export type ChatProposalKind = "scan_assets" | "prepare_local_evidence" | "short_drama_batch_edit";

export type ChatProposal = {
  kind: ChatProposalKind;
  label: string;
  blockedReason?: string;
};

/** Facts the caller has already read from the database; no side effects happen here. */
export type WorkflowPrecondition = {
  projectExists: boolean;
  rightsConfirmed: boolean;
  activeRun: boolean;
};

const LABELS: Record<ChatProposalKind, string> = {
  scan_assets: "在本机对项目目录执行增量扫描",
  prepare_local_evidence: "在本机执行场景切分与可用的语音转写",
  short_drama_batch_edit: "创建并调度短剧批量剪辑工作流",
};

/**
 * Turns a chat verdict into an operator-facing proposal. It deliberately returns data only:
 * local work starts when the operator presses the matching confirm control, never from chat.
 */
export function describeChatProposal(action: AgentAction, precondition?: WorkflowPrecondition): ChatProposal | null {
  if (action === "none") return null;
  if (action === "scan_assets") return { kind: "scan_assets", label: LABELS.scan_assets };
  if (action === "prepare_local_evidence") return { kind: "prepare_local_evidence", label: LABELS.prepare_local_evidence };
  const proposal: ChatProposal = { kind: "short_drama_batch_edit", label: LABELS.short_drama_batch_edit };
  const blockedReason = precondition
    ? !precondition.projectExists
      ? "项目不存在"
      : !precondition.rightsConfirmed
        ? "项目尚未确认素材版权或使用授权，不能启动短剧批量剪辑工作流"
        : precondition.activeRun
          ? "当前项目已有活动工作流，请先在工作流页面完成或处理现有任务"
          : undefined
    : undefined;
  if (blockedReason) proposal.blockedReason = blockedReason;
  return proposal;
}

/** WP-15：给 Agent 工作台用的可解释计划，只读数据，不触发任何执行。 */
export interface PlanStep {
  stage: string;
  action: ChatProposalKind | "inspect_project";
  label: string;
  needsApproval: boolean;
}

export interface AgentPlan {
  goal: string;
  factsRead: string[];
  steps: PlanStep[];
  risks: string[];
  approvalRequired: boolean;
}

/**
 * 把一条聊天提案展开成"读了什么 → 做什么 → 哪一步要批准"的可解释计划。
 * 只输出数据；实际执行仍必须由操作者点确认按钮触发。
 */
export function describeAgentPlan(action: AgentAction, precondition?: WorkflowPrecondition): AgentPlan | null {
  const proposal = describeChatProposal(action, precondition);
  if (!proposal) return null;

  const factsRead = ["project.stats", "assets.episode_order", "tasks.active"];
  const steps: PlanStep[] = [
    { stage: "inspect", action: "inspect_project", label: "读取项目统计与活动任务（只读）", needsApproval: false },
    { stage: "execute", action: proposal.kind, label: proposal.label, needsApproval: true },
  ];
  const risks: string[] = [];
  if (proposal.kind === "short_drama_batch_edit") {
    risks.push("会创建新的工作流与成片方案，旧方案不会被覆盖");
    if (!precondition?.rightsConfirmed) risks.push("素材授权未确认");
  }
  if (proposal.kind === "prepare_local_evidence") {
    risks.push("本地转写依赖 Whisper 资源，未就绪时会跳过");
  }

  return {
    goal: proposal.label,
    factsRead,
    steps,
    risks,
    approvalRequired: steps.some((step) => step.needsApproval) && !proposal.blockedReason,
  };
}

export function describeProposalReply(proposal: ChatProposal): string {
  return proposal.blockedReason
    ? `这件事现在还不能执行：${proposal.blockedReason}`
    : `这件事会改动本机状态，需要你确认后才会开始：${proposal.label}。确认按钮在下方，未确认前我不会执行。`;
}
