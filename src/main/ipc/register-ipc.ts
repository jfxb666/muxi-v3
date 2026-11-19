import { ipcMain, dialog, shell, BrowserWindow } from "electron";
import * as projectService from "../services/project-service";
import * as assetService from "../services/asset-service";
import * as clipService from "../services/clip-service";
import * as renderService from "../services/render-service";
import * as taskService from "../services/task-service";
import * as providerService from "../services/provider-service";
import * as candidateService from "../services/candidate-service";
import * as batchService from "../services/batch-service";
import { analyzeAsset, buildRequestPreview } from "../ai/analysis-service";
import type { ProviderConfig } from "../ai/provider-adapter";
import { getDatabasePath, closeDatabase, getDatabase } from "../database/connection";
import { resolveFfmpegPath, resolveFfprobePath } from "../media/ffmpeg";
import {
  createProjectSchema, renameProjectSchema, projectIdSchema, importAssetSchema,
  createClipSchema, updateClipRangeSchema, startRenderSchema, assetIdSchema, clipIdSchema, jobIdSchema,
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

export function registerIpcHandlers(): void {
  ipcMain.handle("muxi:projects:list", () => {
    try { return ok(projectService.listProjects()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:create", (_event, raw: unknown) => {
    try {
      const input = validate(createProjectSchema, raw);
      return ok(projectService.createProject(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:get", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      const project = projectService.getProjectById(projectId);
      if (!project) throw new Error("项目不存在");
      return ok(project);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:rename", (_event, raw: unknown) => {
    try {
      const input = validate(renameProjectSchema, raw);
      return ok(projectService.renameProject(input.projectId, input.newName));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:delete", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      projectService.deleteProject(projectId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:assets:import", async (_event, raw: unknown) => {
    try {
      const input = validate(importAssetSchema, raw);
      const asset = await assetService.importAsset(input);
      return ok(asset);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:assets:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(assetService.listAssets(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:assets:remove", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      assetService.removeAsset(assetId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:assets:recheck", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(assetService.recheckAssetAvailability(assetId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:clips:create", (_event, raw: unknown) => {
    try {
      const input = validate(createClipSchema, raw);
      return ok(clipService.createClip(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:clips:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(clipService.listClips(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:clips:updateRange", (_event, raw: unknown) => {
    try {
      const input = validate(updateClipRangeSchema, raw);
      return ok(clipService.updateClipRange(input.clipId, input.startMs, input.endMs));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:clips:delete", (_event, raw: unknown) => {
    try {
      const { clipId } = validate(clipIdSchema, raw);
      clipService.deleteClip(clipId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:render:start", (_event, raw: unknown) => {
    try {
      const input = validate(startRenderSchema, raw);
      return ok(renderService.startRender(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:render:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(renderService.listRenderJobs(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:render:get", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      const job = renderService.getRenderJobById(jobId);
      if (!job) throw new Error("渲染任务不存在");
      return ok(job);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:render:cancel", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      const cancelled = renderService.cancelRender(jobId);
      return ok(cancelled);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:render:retry", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(renderService.retryRender(jobId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:tasks:events", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(taskService.getTaskEvents(jobId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:system:dbPath", () => {
    return ok(getDatabasePath());
  });

  ipcMain.handle("muxi:system:toolPaths", () => {
    return ok({ ffmpeg: resolveFfmpegPath(), ffprobe: resolveFfprobePath() });
  });

  ipcMain.handle("muxi:system:closeDb", () => {
    closeDatabase();
    return ok(null);
  });

  ipcMain.handle("muxi:dialog:selectDirectory", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false, error: "无窗口上下文" };
    const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    if (result.canceled || result.filePaths.length === 0) return ok(null);
    return ok(result.filePaths[0]);
  });

  ipcMain.handle("muxi:dialog:selectFile", async (event, _raw: unknown) => {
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

  ipcMain.handle("muxi:shell:showItemInFolder", (_event, raw: unknown) => {
    try {
      const parsed = z_string.parse(raw);
      shell.showItemInFolder(parsed);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:list", () => {
    try { return ok(providerService.listProviders()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:create", (_event, raw: unknown) => {
    try {
      const input = z.object({
        displayName: z.string().min(1).max(100),
        baseUrl: z.string().min(1).max(500),
        apiKey: z.string().min(1).max(500),
        defaultModel: z.string().min(1).max(100),
        timeoutMs: z.number().int().min(5000).max(300000).optional(),
        maxRetries: z.number().int().min(0).max(5).optional(),
      }).parse(raw);
      return ok(providerService.createProvider(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:update", (_event, raw: unknown) => {
    try {
      const input = z.object({
        providerId: z.string().uuid(),
        displayName: z.string().min(1).max(100).optional(),
        baseUrl: z.string().min(1).max(500).optional(),
        apiKey: z.string().min(1).max(500).optional(),
        defaultModel: z.string().min(1).max(100).optional(),
        timeoutMs: z.number().int().min(5000).max(300000).optional(),
        maxRetries: z.number().int().min(0).max(5).optional(),
      }).parse(raw);
      const { providerId, ...rest } = input;
      return ok(providerService.updateProvider(providerId, rest));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:delete", (_event, raw: unknown) => {
    try {
      const { providerId } = validate(z.object({ providerId: z.string().uuid() }), raw);
      providerService.deleteProvider(providerId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:test", async (_event, raw: unknown) => {
    try {
      const { providerId } = validate(z.object({ providerId: z.string().uuid() }), raw);
      const result = await providerService.testProviderConnection(providerId);
      return ok(result);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:setRole", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ role: z.enum(["story_analysis", "variant_planning", "quality_review"]), providerId: z.string().uuid(), model: z.string().min(1).max(100) }), raw);
      providerService.setProviderRole(input.role, input.providerId, input.model);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:getRole", (_event, raw: unknown) => {
    try {
      const { role } = validate(z.object({ role: z.string().min(1) }), raw);
      return ok(providerService.getRoleConfig(role));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:analyze", async (_event, raw: unknown) => {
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

  ipcMain.handle("muxi:ai:requestPreview", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ userHint: z.string().max(2000).optional() }), raw);
      const provider = providerService.getProviderForRole("story_analysis");
      if (!provider) throw new Error("未配置 story_analysis 角色");
      return ok(buildRequestPreview(provider, input.userHint || ""));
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
      const input = validate(z.object({
        candidateId: z.string().uuid(),
        decision: z.enum(["approved", "rejected", "pending"]),
        reviewerNote: z.string().max(500).optional(),
      }), raw);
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

  ipcMain.handle("muxi:batches:create", (_event, raw: unknown) => {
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
      }), raw);
      return ok(batchService.createBatch(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(batchService.listBatches(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:estimate", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ projectId: z.string().uuid(), durationMinSec: z.number().int(), durationMaxSec: z.number().int() }), raw);
      return ok(batchService.estimateCapacity(input.projectId, input.durationMinSec, input.durationMaxSec));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:generatePlan", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      return ok(batchService.generateBatchPlan(batchId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:variants", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      return ok(batchService.listVariants(batchId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:startRender", (_event, raw: unknown) => {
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

  ipcMain.handle("muxi:approvals:create", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        renderJobId: z.string().uuid(),
        decision: z.enum(["approved", "rejected"]),
        reason: z.string().max(500).optional(),
      }), raw);
      const db = getDatabase();
      const job = renderService.getRenderJobById(input.renderJobId);
      if (!job) throw new Error("渲染任务不存在");
      if (input.decision === "approved" && job.status === "qa_failed") {
        throw new Error("QA 未通过（存在阻断项），不能批准");
      }
      const { randomUUID } = require("node:crypto") as typeof import("node:crypto");
      db.prepare("INSERT INTO approvals (id, render_job_id, decision, reason) VALUES (?, ?, ?, ?)").run(
        randomUUID(), input.renderJobId, input.decision, input.reason ?? null
      );
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:approvals:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      const db = getDatabase();
      return ok(db.prepare(
        "SELECT a.*, rj.output_path FROM approvals a JOIN render_jobs rj ON rj.id = a.render_job_id WHERE rj.project_id = ? ORDER BY a.created_at DESC"
      ).all(projectId));
    } catch (err) { return fail(err); }
  });
}

import { z } from "zod";
const z_string = z.string().min(1).max(1000);

