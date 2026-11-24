import { z } from "zod";
export const workflowRiskSchema = z.enum(["read_only", "local_write", "media_write", "external"]);
export const workflowPermissionSchema = z.enum(["project.read", "asset.read", "evidence.read", "artifact.write", "media.process", "draft.write", "network.call", "shell.execute"]);
export const workflowArtifactSchema = z.object({ key: z.string().min(1).max(100), mediaType: z.string().min(1).max(120), required: z.boolean().default(true) });
export const workflowStageSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/), title: z.string().min(1).max(120), description: z.string().max(1000).default(""),
  dependsOn: z.array(z.string()).default([]), permission: workflowPermissionSchema, risk: workflowRiskSchema,
  requiresApproval: z.boolean().default(false), idempotent: z.boolean().default(true), retryLimit: z.number().int().min(0).max(10).default(2),
  requiresValidation: z.boolean().default(true), inputs: z.array(workflowArtifactSchema).default([]), outputs: z.array(workflowArtifactSchema).default([]),
  config: z.record(z.string(), z.unknown()).default({}),
});
export const workflowDefinitionSchema = z.object({ id: z.string().regex(/^[a-z][a-z0-9._-]{1,79}$/), version: z.string().min(1).max(40), title: z.string().min(1).max(120), description: z.string().max(2000).default(""), domain: z.string().min(1).max(80), stages: z.array(workflowStageSchema).min(1).max(64) });
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;
export type WorkflowStageDefinition = z.infer<typeof workflowStageSchema>;
export type WorkflowRunStatus = "queued" | "running" | "paused" | "completed" | "completed_with_errors" | "failed" | "cancelled";
export type WorkflowStageStatus = "pending" | "ready" | "running" | "completed" | "failed" | "blocked" | "skipped";
export interface WorkflowValidationReport { status: "PASS" | "FAIL"; validator: string; version: string; checkedAt: string; checks: Array<{ id: string; passed: boolean; message: string; evidenceRefs?: string[] }>; summary: string; }
export interface WorkflowArtifactInput { key: string; uri: string; mediaType: string; sha256?: string; sourceFingerprint?: string; stageConfigHash?: string; producerVersion?: string; sizeBytes?: number; producerStageId: string; metadata?: Record<string, unknown>; }
export interface WorkflowStageSnapshot { id: string; title: string; dependsOn: string[]; status: WorkflowStageStatus; attempt: number; startedAt: string | null; finishedAt: string | null; error: string | null; validation: WorkflowValidationReport | null; artifacts: WorkflowArtifactInput[]; }
export interface WorkflowRunSnapshot { id: string; projectId: string; workflowId: string; workflowVersion: string; title: string; status: WorkflowRunStatus; createdAt: string; updatedAt: string; currentStageId: string | null; stages: WorkflowStageSnapshot[]; }
export function validateWorkflowDefinition(input: unknown): WorkflowDefinition {
  const definition = workflowDefinitionSchema.parse(input);
  const ids = new Set(definition.stages.map((stage) => stage.id));
  if (ids.size !== definition.stages.length) throw new Error("工作流阶段 ID 重复");
  for (const stage of definition.stages) {
    if (stage.risk !== "read_only" && !stage.requiresApproval) throw new Error(`高风险阶段 ${stage.id} 必须声明 requiresApproval`);
    for (const dependency of stage.dependsOn) {
      if (!ids.has(dependency) || dependency === stage.id) throw new Error(`阶段 ${stage.id} 的依赖无效：${dependency}`);
    }
  }
  // Cycle detection runs before the ordering rule so a real cycle is reported as a cycle.
  const visiting = new Set<string>(); const visited = new Set<string>(); const byId = new Map(definition.stages.map((stage) => [stage.id, stage]));
  const visit = (id: string): void => { if (visiting.has(id)) throw new Error("工作流阶段依赖存在循环"); if (visited.has(id)) return; visiting.add(id); for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency); visiting.delete(id); visited.add(id); };
  for (const stage of definition.stages) visit(stage.id);
  for (const [index, stage] of definition.stages.entries()) {
    for (const dependency of stage.dependsOn) {
      if (definition.stages.findIndex((candidate) => candidate.id === dependency) >= index) throw new Error(`阶段 ${stage.id} 必须排在其依赖之后：${dependency}`);
    }
  }
  return definition;
}
