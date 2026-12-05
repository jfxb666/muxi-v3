/**
 * 工作流类 IPC 的**入参**契约（纯类型、无 import，理由见 `ipc-contracts.ts`）。
 *
 * 这些形状此前以匿名 `z.object({...})` 写在 handler 里，界面另写一份内联类型（§25.161）。
 */

export type WorkflowIdInput = "short-drama.batch-edit";

export interface WorkflowCreateInput {
  projectId: string;
  workflowId: WorkflowIdInput;
}

export interface WorkflowProjectInput {
  projectId: string;
}

export interface WorkflowRunInput {
  runId: string;
}

export interface WorkflowEventsInput {
  runId: string;
  afterSequence?: number;
}

export interface WorkflowStageRenderJobsInput {
  projectId: string;
  runId: string;
  stageId?: string;
}

export interface WorkflowDispatchInput {
  projectId: string;
  runId: string;
  approvedStageId?: string;
}

export interface WorkflowStageRefInput {
  runId: string;
  stageId: string;
}

export interface WorkflowInvalidateStageInput {
  runId: string;
  stageId: string;
  reason: string;
  previewToken: string;
}

export interface WorkflowGcRunInput {
  confirm: true;
  token: string;
}
