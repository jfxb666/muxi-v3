import { app, ipcMain, dialog, shell, BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { fileURLToPath } from "node:url";
import path from "node:path";
import * as projectService from "../services/project-service";
import * as assetService from "../services/asset-service";
import * as clipService from "../services/clip-service";
import * as renderService from "../services/render-service";
import * as taskService from "../services/task-service";
import * as providerService from "../services/provider-service";
import * as candidateService from "../services/candidate-service";
import * as batchService from "../services/batch-service";
import * as evidenceService from "../services/evidence-service";
import * as transcriptionService from "../services/transcription-service";
import * as planService from "../services/plan-service";
import { validateVariant, listVariantSimilarities } from "../services/variant-validator";
import * as reportService from "../services/report-service";
import * as backupService from "../services/backup-service";
import * as diagnosticsService from "../services/diagnostics-service";
import { createSampleProject } from "../services/sample-service";
import { analyzeAsset, buildRequestPreview } from "../ai/analysis-service";
import type { ProviderConfig } from "../ai/provider-adapter";
import { getDatabasePath, closeDatabase, getDatabase } from "../database/connection";
import { resolveFfmpegPath, resolveFfprobePath } from "../media/ffmpeg";
import { getWhisperStatus } from "../media/whisper";
import {
  createProjectSchema, renameProjectSchema, projectIdSchema, importAssetSchema,
  createClipSchema, updateClipRangeSchema, startRenderSchema, assetIdSchema, clipIdSchema, jobIdSchema,
  taskListSchema, taskDetailSchema,
} from "../../shared/schemas/ipc";

type IpcResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function fail(err: unknown): IpcResult<never> {
  const message = err instanceof Error ? err.message : String(err);
  return { ok: false, error: message };
}

function validate<T>(schema: { parse: (data: unknown) => T }, data: unknown): T {
  return schema.parse(data);
}

type IpcHandler = (event: IpcMainInvokeEvent, ...args: any[]) => any;

function assertTrustedIpcSender(event: IpcMainInvokeEvent): void {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) throw new Error("拒绝来自非应用窗口的 IPC 调用");
  if (event.senderFrame !== event.sender.mainFrame) throw new Error("拒绝来自非主 Frame 的 IPC 调用");

  try {
    if (app.isPackaged) {
      const actualPath = path.resolve(fileURLToPath(event.senderFrame.url));
      const expectedPath = path.resolve(app.getAppPath(), "dist", "renderer", "index.html");
      if (actualPath !== expectedPath) throw new Error("拒绝来自非应用页面的 IPC 调用");
      return;
    }
    const configuredDevUrl = process.env.VITE_DEV_SERVER_URL;
    if (!configuredDevUrl) throw new Error("开发环境未配置受信任的 Renderer URL");
    const expected = new URL(configuredDevUrl);
    const actual = new URL(event.senderFrame.url);
    if (actual.origin !== expected.origin || actual.protocol !== expected.protocol) {
      throw new Error("拒绝来自非受信任开发页面的 IPC 调用");
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("拒绝")) throw error;
    throw new Error("拒绝来自非受信任页面的 IPC 调用");
  }
}

function secureHandle(channel: string, handler: IpcHandler): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedIpcSender(event);
    return handler(event, ...args);
  });
}

export function registerIpcHandlers(): void {
  secureHandle("muxi:projects:list", () => {
    try { return ok(projectService.listProjects()); } catch (err) { return fail(err); }
  });

  secureHandle("muxi:projects:create", (_event, raw: unknown) => {
    try {
      const input = validate(createProjectSchema, raw);
      return ok(projectService.createProject(input));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:projects:get", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      const project = projectService.getProjectById(projectId);
      if (!project) throw new Error("项目不存在");
      return ok(project);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:projects:createSample", async () => {
    try { return ok(await createSampleProject()); } catch (err) { return fail(err); }
  });

  secureHandle("muxi:projects:rename", (_event, raw: unknown) => {
    try {
      const input = validate(renameProjectSchema, raw);
      return ok(projectService.renameProject(input.projectId, input.newName));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:projects:delete", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      projectService.deleteProject(projectId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:assets:import", async (_event, raw: unknown) => {
    try {
      const input = validate(importAssetSchema, raw);
      const asset = await assetService.importAsset(input);
      return ok(asset);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:assets:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(assetService.listAssets(projectId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:assets:remove", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      assetService.removeAsset(assetId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:assets:recheck", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(assetService.recheckAssetAvailability(assetId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:clips:create", (_event, raw: unknown) => {
    try {
      const input = validate(createClipSchema, raw);
      return ok(clipService.createClip(input));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:clips:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(clipService.listClips(projectId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:clips:updateRange", (_event, raw: unknown) => {
    try {
      const input = validate(updateClipRangeSchema, raw);
      return ok(clipService.updateClipRange(input.clipId, input.startMs, input.endMs));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:clips:delete", (_event, raw: unknown) => {
    try {
      const { clipId } = validate(clipIdSchema, raw);
      clipService.deleteClip(clipId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:render:start", (_event, raw: unknown) => {
    try {
      const input = validate(startRenderSchema, raw);
      return ok(renderService.startRender(input));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:render:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(renderService.listRenderJobs(projectId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:render:get", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      const job = renderService.getRenderJobById(jobId);
      if (!job) throw new Error("渲染任务不存在");
      return ok(job);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:render:cancel", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      const cancelled = renderService.cancelRender(jobId);
      return ok(cancelled);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:render:pause", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(renderService.pauseRender(jobId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:render:resume", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(renderService.resumeRender(jobId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:render:retry", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(renderService.retryRender(jobId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:tasks:events", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(taskService.getTaskEvents(jobId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:tasks:list", (_event, raw: unknown) => {
    try {
      const { projectId, filter, limit } = validate(taskListSchema, raw);
      return ok(taskService.listTasks(projectId, filter ?? "all", limit ?? 100));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:tasks:detail", (_event, raw: unknown) => {
    try {
      const { taskId } = validate(taskDetailSchema, raw);
      const detail = taskService.getTaskDetail(taskId);
      if (!detail) throw new Error("任务不存在");
      return ok(detail);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:system:dbPath", () => {
    return ok(getDatabasePath());
  });

  secureHandle("muxi:system:toolPaths", () => {
    return ok({ ffmpeg: resolveFfmpegPath(), ffprobe: resolveFfprobePath() });
  });

  secureHandle("muxi:system:asrStatus", () => {
    try { return ok(getWhisperStatus()); } catch (err) { return fail(err); }
  });

  secureHandle("muxi:system:health", async () => {
    try { return ok(await diagnosticsService.getSystemHealth()); } catch (err) { return fail(err); }
  });

  secureHandle("muxi:system:closeDb", () => {
    closeDatabase();
    return ok(null);
  });

  secureHandle("muxi:dialog:selectDirectory", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false, error: "无窗口上下文" };
    const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    if (result.canceled || result.filePaths.length === 0) return ok(null);
    return ok(result.filePaths[0]);
  });

  secureHandle("muxi:dialog:selectFile", async (event, _raw: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false, error: "无窗口上下文" };
    const result = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [
        { name: "视频文件", extensions: ["mp4", "mkv", "avi", "mov", "webm", "flv", "wmv", "m4v", "ts"] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return ok(null);
    return ok(result.filePaths[0]);
  });

  secureHandle("muxi:shell:showItemInFolder", (_event, raw: unknown) => {
    try {
      const parsed = z_string.parse(raw);
      shell.showItemInFolder(parsed);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:providers:list", () => {
    try { return ok(providerService.listProviders()); } catch (err) { return fail(err); }
  });

  secureHandle("muxi:providers:create", (_event, raw: unknown) => {
    try {
      const input = z.object({
        displayName: z.string().min(1).max(100),
        baseUrl: z.string().min(1).max(500),
        apiKey: z.string().min(1).max(500),
        defaultModel: z.string().min(1).max(100),
        timeoutMs: z.number().int().min(5000).max(300000).optional(),
        maxRetries: z.number().int().min(0).max(5).optional(),
        inputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
        outputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
      }).parse(raw);
      return ok(providerService.createProvider(input));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:providers:update", (_event, raw: unknown) => {
    try {
      const input = z.object({
        providerId: z.string().uuid(),
        displayName: z.string().min(1).max(100).optional(),
        baseUrl: z.string().min(1).max(500).optional(),
        apiKey: z.string().min(1).max(500).optional(),
        defaultModel: z.string().min(1).max(100).optional(),
        timeoutMs: z.number().int().min(5000).max(300000).optional(),
        maxRetries: z.number().int().min(0).max(5).optional(),
        inputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
        outputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
      }).parse(raw);
      const { providerId, ...rest } = input;
      return ok(providerService.updateProvider(providerId, rest));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:providers:delete", (_event, raw: unknown) => {
    try {
      const { providerId } = validate(z.object({ providerId: z.string().uuid() }), raw);
      providerService.deleteProvider(providerId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:providers:test", async (_event, raw: unknown) => {
    try {
      const { providerId } = validate(z.object({ providerId: z.string().uuid() }), raw);
      const result = await providerService.testProviderConnection(providerId);
      return ok(result);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:providers:setRole", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ role: z.enum(["story_analysis", "variant_planning", "quality_review"]), providerId: z.string().uuid(), model: z.string().min(1).max(100) }), raw);
      providerService.setProviderRole(input.role, input.providerId, input.model);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:providers:getRole", (_event, raw: unknown) => {
    try {
      const { role } = validate(z.object({ role: z.string().min(1) }), raw);
      return ok(providerService.getRoleConfig(role));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:ai:analyze", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        assetId: z.string().uuid(),
        userHint: z.string().max(2000).optional(),
        targetCount: z.number().int().min(1).max(20).default(5),
      }), raw);
      const provider = providerService.getProviderForRole("story_analysis");
      if (!provider) throw new Error("未配置 story_analysis 角色，请先在设置中分配");
      const result = await analyzeAsset({ ...input, provider });
      return ok(result);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:ai:requestPreview", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        userHint: z.string().max(2000).optional(),
        assetId: z.string().uuid().optional(),
        targetCount: z.number().int().min(1).max(20).optional(),
      }), raw);
      const provider = providerService.getProviderForRole("story_analysis");
      if (!provider) throw new Error("未配置 story_analysis 角色");
      const providerRow = providerService.getProviderById(provider.id);
      const sceneRows = input.assetId
        ? evidenceService.listEvidenceForAsset(input.assetId, "scene")
        : [];
      const transcriptRows = input.assetId
        ? evidenceService.listEvidenceForAsset(input.assetId, "transcript")
        : [];
      return ok(buildRequestPreview(provider, input.userHint || "", sceneRows.length, {
        targetCount: input.targetCount ?? 5,
        transcriptCount: transcriptRows.length,
        transcriptChars: transcriptRows.reduce((sum, row) => sum + row.text.length, 0),
        inputPricePerMillion: providerRow?.input_price_per_million ?? null,
        outputPricePerMillion: providerRow?.output_price_per_million ?? null,
      }));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:candidates:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(candidateService.listCandidates(projectId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:candidates:review", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        candidateId: z.string().uuid(),
        decision: z.enum(["approved", "rejected", "pending"]),
        reviewerNote: z.string().max(500).optional(),
      }), raw);
      candidateService.updateCandidateReview(input.candidateId, input.decision, input.reviewerNote);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:candidates:updateRange", (_event, raw: unknown) => {
    try {
      const input = validate(updateClipRangeSchema, raw);
      candidateService.updateCandidateRange(input.clipId, input.startMs, input.endMs);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:candidates:delete", (_event, raw: unknown) => {
    try {
      const { clipId } = validate(clipIdSchema, raw);
      candidateService.deleteCandidate(clipId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:candidates:confirmEvidence", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        candidateId: z.string().uuid(),
        note: z.string().max(500).optional(),
      }), raw);
      evidenceService.confirmCandidateEvidence(input.candidateId, input.note);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:evidence:ensure", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        assetId: z.string().uuid(),
        force: z.boolean().optional(),
      }), raw);
      const asset = assetService.getAssetById(input.assetId);
      if (!asset) throw new Error("素材不存在");
      if (asset.project_id !== input.projectId) throw new Error("素材不属于该项目");
      return ok(await evidenceService.ensureSceneEvidence(input.assetId, { force: input.force }));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:evidence:list", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(evidenceService.listEvidenceForAsset(assetId, "scene"));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:evidence:transcribe", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        assetId: z.string().uuid(),
        force: z.boolean().optional(),
      }), raw);
      const asset = assetService.getAssetById(input.assetId);
      if (!asset) throw new Error("素材不存在");
      if (asset.project_id !== input.projectId) throw new Error("素材不属于该项目");
      return ok(await transcriptionService.ensureTranscriptEvidence(input.assetId, { force: input.force }));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:evidence:transcripts", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(evidenceService.listEvidenceForAsset(assetId, "transcript"));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:evidence:forCandidate", (_event, raw: unknown) => {
    try {
      const { candidateId } = validate(z.object({ candidateId: z.string().uuid() }), raw);
      return ok(evidenceService.getEvidenceForCandidate(candidateId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:create", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        name: z.string().max(100).optional(),
        targetCount: z.number().int().min(1).max(100),
        minCount: z.number().int().min(1).max(100),
        maxCount: z.number().int().min(1).max(100),
        durationMinSec: z.number().int().min(5).max(600),
        durationMaxSec: z.number().int().min(10).max(900),
        qualityThreshold: z.enum(["low", "medium", "high"]),
        dedupeThreshold: z.number().min(0).max(1),
        strategy: z.string().max(50),
        platform: z.enum(["generic", "douyin", "kuaishou", "wechat_channels", "xiaohongshu", "youtube_shorts"]).optional(),
        aspectRatio: z.enum(["original", "9:16", "16:9", "1:1", "4:5"]).optional(),
        renderPreset: z.object({
          width: z.number().int().min(16).max(7680).optional(),
          height: z.number().int().min(16).max(7680).optional(),
          fps: z.number().int().min(1).max(120).optional(),
          crf: z.number().int().min(0).max(51).optional(),
          preset: z.string().max(20).optional(),
        }).optional(),
      }), raw);
      return ok(batchService.createBatch(input));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(batchService.listBatches(projectId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:estimate", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ projectId: z.string().uuid(), durationMinSec: z.number().int(), durationMaxSec: z.number().int() }), raw);
      return ok(batchService.estimateCapacity(input.projectId, input.durationMinSec, input.durationMaxSec));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:generatePlan", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      return ok(batchService.generateBatchPlan(batchId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:variants", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      return ok(batchService.listVariants(batchId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:segments", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(z.object({ variantId: z.string().uuid() }), raw);
      return ok(batchService.listVariantSegments(variantId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:validate", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(z.object({ variantId: z.string().uuid() }), raw);
      return ok(validateVariant(variantId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:similarities", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      const batch = batchService.getBatchById(batchId);
      if (!batch) throw new Error("批次不存在");
      return ok(listVariantSimilarities(batchId, batch.dedupe_threshold));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:savePlan", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        variantId: z.string().uuid(),
        segments: z.array(z.object({
          candidateId: z.string().uuid(),
          startMs: z.number().int().min(0),
          endMs: z.number().int().min(1),
          role: z.string().max(20).optional(),
        })).min(1).max(8),
        label: z.string().max(100).optional(),
      }), raw);
      return ok(planService.saveVariantPlan(input.variantId, input.segments, input.label));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:versions", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(z.object({ variantId: z.string().uuid() }), raw);
      return ok(planService.listPlanVersions(variantId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:restoreVersion", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ variantId: z.string().uuid(), versionId: z.string().uuid() }), raw);
      return ok(planService.restorePlanVersion(input.variantId, input.versionId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:batches:startRender", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        batchId: z.string().uuid(),
        variantId: z.string().uuid(),
        outputDir: z.string().max(1000).optional(),
      }), raw);
      return ok(renderService.startVariantRender(input));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:approvals:create", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        renderJobId: z.string().uuid(),
        decision: z.enum(["approved", "rejected"]),
        reason: z.string().max(500).optional(),
        reviewerLabel: z.string().max(80).optional(),
      }), raw);
      const db = getDatabase();
      const job = renderService.getRenderJobById(input.renderJobId);
      if (!job) throw new Error("渲染任务不存在");
      if (input.decision === "approved" && job.status === "qa_failed") {
        throw new Error("QA 未通过（存在阻断项），不能批准");
      }
      const { randomUUID } = require("node:crypto") as typeof import("node:crypto");
      db.prepare("INSERT INTO approvals (id, render_job_id, decision, reason, reviewer_label) VALUES (?, ?, ?, ?, ?)").run(
        randomUUID(), input.renderJobId, input.decision, input.reason ?? null, input.reviewerLabel?.trim() || null
      );
      return ok(null);
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:approvals:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      const db = getDatabase();
      return ok(db.prepare(
        "SELECT a.*, rj.output_path FROM approvals a JOIN render_jobs rj ON rj.id = a.render_job_id WHERE rj.project_id = ? ORDER BY a.created_at DESC"
      ).all(projectId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:reports:batch", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      return ok(reportService.getBatchReport(batchId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:reports:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(reportService.listBatchReports(projectId));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:backup:create", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        targetDir: z.string().max(1000).optional(),
        includeMedia: z.boolean().optional(),
      }), raw);
      const targetDir = input.targetDir?.trim() || path.join(app.getPath("userData"), "backups");
      return ok(backupService.createProjectBackup({ ...input, targetDir }));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:backup:preview", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ backupPath: z.string().min(1).max(1000) }), raw);
      return ok(backupService.previewProjectBackup(input.backupPath));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:backup:restore", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        backupPath: z.string().min(1).max(1000),
        targetDir: z.string().max(1000).optional(),
      }), raw);
      const targetDir = input.targetDir?.trim() || path.join(app.getPath("userData"), "restores");
      return ok(backupService.restoreProjectBackup({ ...input, targetDir }));
    } catch (err) { return fail(err); }
  });

  secureHandle("muxi:diagnostics:info", async () => {
    try { return ok(await diagnosticsService.getDiagnosticsInfo()); } catch (err) { return fail(err); }
  });

  secureHandle("muxi:diagnostics:export", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ targetDir: z.string().min(1).max(1000) }), raw);
      return ok(await diagnosticsService.exportDiagnostics(input.targetDir));
    } catch (err) { return fail(err); }
  });
}

import { z } from "zod";
const z_string = z.string().min(1).max(1000);

