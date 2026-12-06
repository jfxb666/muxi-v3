import { ipcMain } from "electron";
import { z } from "zod";
import * as projectService from "../services/project-service";
import * as assetService from "../services/asset-service";
import * as candidateService from "../services/candidate-service";
import * as evidenceService from "../services/evidence-service";
import * as transcriptionService from "../services/transcription-service";
import * as storyKnowledgeService from "../services/story-knowledge-service";
import * as storyReviewImpactService from "../services/story-review-impact-service";
import * as workflowService from "../workflows/workflow-service";
import { dispatchWorkflowRun } from "../workflows/executor-registry";
import {
  AUTO_DRIVER_LIMITS,
  getAutoDriverStatus,
  isAutoDriverTimerActive,
  runAutoDriverRound,
  saveAutoDriverConfig,
} from "../workflows/auto-driver";
import * as workflowMaintenance from "../workflows/maintenance";
import { listWorkflowRenderJobs } from "../services/workflow-render-link";
import { SHORT_DRAMA_BATCH_WORKFLOW } from "../workflows/short-drama-batch/workflow";
import {
  assetIdSchema,
  candidateEvidenceSchema,
  candidateIdSchema,
  candidateReviewSchema,
  clipIdSchema,
  evidenceAssetSchema,
  projectIdSchema,
  runIdOnlySchema,
  storyCandidateLinkSchema,
  storyEntityCreateSchema,
  storyEventCreateSchema,
  storyEventLinkCreateSchema,
  storyRelationCreateSchema,
  storyReviewImpactSchema,
  storyReviewSchema,
  storyThreadCreateSchema,
  updateClipRangeSchema,
  workflowCreateSchema,
  workflowDispatchSchema,
  workflowEventsSchema,
  workflowGcRunSchema,
  workflowInvalidateStageSchema,
  workflowStageRefSchema,
  workflowStageRenderJobsSchema,
} from "../../shared/schemas/ipc";

type IpcResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export interface CoreIpcHelpers {
  ok: <T>(data: T) => IpcResult<T>;
  fail: (err: unknown) => IpcResult<never>;
  validate: <T>(schema: { parse: (data: unknown) => T }, data: unknown) => T;
}

const workflowAutoConfigSchema = z.object({
  enabled: z.boolean().optional(),
  intervalMs: z.number().int().min(AUTO_DRIVER_LIMITS.minIntervalMs).max(AUTO_DRIVER_LIMITS.maxIntervalMs).optional(),
  maxRunsPerRound: z.number().int().min(1).max(AUTO_DRIVER_LIMITS.maxRunsPerRound).optional(),
  maxStagesPerRun: z.number().int().min(1).max(AUTO_DRIVER_LIMITS.maxStagesPerRun).optional(),
  failureCooldownMs: z.number().int().min(0).max(AUTO_DRIVER_LIMITS.maxFailureCooldownMs).optional(),
});

/** 注册工作流、候选、证据与剧情知识图谱相关 IPC（调用方已包裹 withTrustedSender）。 */
export function registerProductionIpc({ ok, fail, validate }: CoreIpcHelpers): void {
  ipcMain.handle("muxi:workflows:create", (_event, raw: unknown) => {
    try {
      const input = validate(workflowCreateSchema, raw);
      const project = projectService.getProjectById(input.projectId);
      if (!project) throw new Error("项目不存在");
      if (!project.rights_confirmed_at) throw new Error("项目尚未确认素材版权或使用授权，不能启动短剧批量剪辑工作流");
      const run = workflowService.createWorkflowRun({ projectId: input.projectId, definition: SHORT_DRAMA_BATCH_WORKFLOW });
      void dispatchWorkflowRun({ runId: run.id }).catch(() => undefined);
      return ok(run);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(workflowService.listWorkflowRuns(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:get", (_event, raw: unknown) => {
    try {
      const { runId } = validate(runIdOnlySchema, raw);
      const run = workflowService.getWorkflowRun(runId);
      if (!run) throw new Error("工作流不存在");
      return ok(run);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:dispatch", async (_event, raw: unknown) => {
    try {
      const input = validate(workflowDispatchSchema, raw);
      const run = workflowService.getWorkflowRun(input.runId);
      if (!run) throw new Error("工作流不存在");
      if (run.projectId !== input.projectId) throw new Error("工作流不属于当前项目");
      return ok(await dispatchWorkflowRun({ runId: input.runId, approvedStageId: input.approvedStageId }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflowAuto:status", () => {
    try { return ok(getAutoDriverStatus()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflowAuto:update", (_event, raw: unknown) => {
    try {
      const input = validate(workflowAutoConfigSchema, raw);
      const config = saveAutoDriverConfig(input);
      return ok({ config, timerActive: isAutoDriverTimerActive() });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflowAuto:runOnce", async () => {
    try { return ok(await runAutoDriverRound({ force: true })); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:events", (_event, raw: unknown) => {
    try {
      const input = validate(workflowEventsSchema, raw);
      if (!workflowService.getWorkflowRun(input.runId)) throw new Error("工作流不存在");
      return ok(workflowService.getWorkflowEvents(input.runId, input.afterSequence));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:stageRenderJobs", (_event, raw: unknown) => {
    try {
      const input = validate(workflowStageRenderJobsSchema, raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      if (!workflowService.getWorkflowRun(input.runId)) throw new Error("工作流不存在");
      return ok(listWorkflowRenderJobs(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:retryStage", (_event, raw: unknown) => {
    try {
      const input = validate(workflowStageRefSchema, raw);
      const run = workflowService.retryFailedWorkflowStage(input.runId, input.stageId);
      void dispatchWorkflowRun({ runId: input.runId }).catch(() => undefined);
      return ok(run);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:previewInvalidateStage", (_event, raw: unknown) => {
    try {
      const input = validate(workflowStageRefSchema, raw);
      return ok(workflowMaintenance.previewWorkflowStageInvalidation(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:invalidateStage", (_event, raw: unknown) => {
    try {
      const input = validate(workflowInvalidateStageSchema, raw);
      if (!workflowService.getWorkflowRun(input.runId)) throw new Error("工作流不存在");
      const invalidated = workflowMaintenance.invalidateWorkflowStageAndDependents(input);
      void dispatchWorkflowRun({ runId: input.runId }).catch(() => undefined);
      return ok(invalidated);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:maintenanceSummary", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      if (!projectService.getProjectById(projectId)) throw new Error("项目不存在");
      const summary = workflowMaintenance.getWorkflowMaintenanceSummary(projectId);
      return ok(summary);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:artifactGcPreview", async () => {
    try { return ok(await workflowMaintenance.previewWorkflowArtifactGc()); }
    catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:artifactGcRun", async (_event, raw: unknown) => {
    try {
      const input = validate(workflowGcRunSchema, raw);
      return ok(await workflowMaintenance.executeWorkflowArtifactGc({ token: input.token }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:candidates:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(candidateService.listCandidates(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:candidates:review", (_event, raw: unknown) => {
    try {
      const input = validate(candidateReviewSchema, raw);
      candidateService.updateCandidateReview(input.candidateId, input.decision, input.reviewerNote);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:candidates:updateRange", (_event, raw: unknown) => {
    try {
      const input = validate(updateClipRangeSchema, raw);
      candidateService.updateCandidateRange(input.clipId, input.startMs, input.endMs);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:candidates:delete", (_event, raw: unknown) => {
    try {
      const { clipId } = validate(clipIdSchema, raw);
      candidateService.deleteCandidate(clipId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:candidates:confirmEvidence", (_event, raw: unknown) => {
    try {
      const input = validate(candidateEvidenceSchema, raw);
      evidenceService.confirmCandidateEvidence(input.candidateId, input.note);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:ensure", async (_event, raw: unknown) => {
    try {
      const input = validate(evidenceAssetSchema, raw);
      const asset = assetService.getAssetById(input.assetId);
      if (!asset) throw new Error("素材不存在");
      if (asset.project_id !== input.projectId) throw new Error("素材不属于该项目");
      return ok(await evidenceService.ensureSceneEvidence(input.assetId, { force: input.force }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:list", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(evidenceService.listEvidenceForAsset(assetId, "scene"));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:transcribe", async (_event, raw: unknown) => {
    try {
      const input = validate(evidenceAssetSchema, raw);
      const asset = assetService.getAssetById(input.assetId);
      if (!asset) throw new Error("素材不存在");
      if (asset.project_id !== input.projectId) throw new Error("素材不属于该项目");
      return ok(await transcriptionService.ensureTranscriptEvidence(input.assetId, { force: input.force }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:transcripts", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(evidenceService.listEvidenceForAsset(assetId, "transcript"));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:forCandidate", (_event, raw: unknown) => {
    try {
      const { candidateId } = validate(candidateIdSchema, raw);
      return ok(evidenceService.getEvidenceForCandidate(candidateId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      if (!projectService.getProjectById(projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.listStoryKnowledge(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:review", (_event, raw: unknown) => {
    try {
      const input = validate(storyReviewSchema, raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.updateStoryReviewStatus(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:reviewImpact", (_event, raw: unknown) => {
    try {
      const input = validate(storyReviewImpactSchema, raw);
      return ok(storyReviewImpactService.describeReviewImpact(input.projectId, input.itemType, input.itemId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createEntity", (_event, raw: unknown) => {
    try {
      const input = validate(storyEntityCreateSchema, raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.createStoryEntity(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createEvent", (_event, raw: unknown) => {
    try {
      const input = validate(storyEventCreateSchema, raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.createStoryEvent(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createRelation", (_event, raw: unknown) => {
    try {
      const input = validate(storyRelationCreateSchema, raw);
      return ok(storyKnowledgeService.createStoryRelation(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createEventLink", (_event, raw: unknown) => {
    try {
      const input = validate(storyEventLinkCreateSchema, raw);
      return ok(storyKnowledgeService.createStoryEventLink(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createThread", (_event, raw: unknown) => {
    try {
      const input = validate(storyThreadCreateSchema, raw);
      return ok(storyKnowledgeService.createStoryThread(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:linkCandidate", (_event, raw: unknown) => {
    try {
      const input = validate(storyCandidateLinkSchema, raw);
      return ok(storyKnowledgeService.linkCandidateToStoryEvent(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:candidateLinks", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      if (!projectService.getProjectById(projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.listCandidateStoryLinks(projectId));
    } catch (err) { return fail(err); }
  });
}
