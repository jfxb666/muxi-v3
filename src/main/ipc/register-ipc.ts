import { app, ipcMain, dialog, shell, BrowserWindow, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { assertTrustedIpcSender } from "./trusted-sender";
import * as projectService from "../services/project-service";
import * as assetService from "../services/asset-service";
import * as clipService from "../services/clip-service";
import * as renderService from "../services/render-service";
import * as taskService from "../services/task-service";
import * as providerService from "../services/provider-service";
import * as candidateService from "../services/candidate-service";
import * as batchService from "../services/batch-service";
import { generateStoryBatchPlan } from "../services/story-batch-planner";
import * as evidenceService from "../services/evidence-service";
import * as transcriptionService from "../services/transcription-service";
import * as storyKnowledgeService from "../services/story-knowledge-service";
import * as templateLibraryService from "../services/template-library-service";
import * as planService from "../services/plan-service";
import { validateVariant, listVariantSimilarities } from "../services/variant-validator";
import * as reportService from "../services/report-service";
import * as approvalService from "../services/approval-service";
import * as backupService from "../services/backup-service";
import * as diagnosticsService from "../services/diagnostics-service";
import * as environmentCheckService from "../services/environment-check-service";
import * as portabilityService from "../services/portability-service";
import * as planningQualityService from "../services/planning-quality-service";
import * as storyReviewImpactService from "../services/story-review-impact-service";
import * as scanService from "../services/scan-service";
import * as exportService from "../services/export-service";
import * as updateService from "../services/update-service";
import { generateAssetThumbnail } from "../services/thumbnail-service";
import { createSampleProject } from "../services/sample-service";
import { analyzeAsset, buildRequestPreview } from "../ai/analysis-service";
import { replyToAgent, replyToPortfolioAgent } from "../ai/agent-service";
import { describeChatProposal, describeProposalReply, type WorkflowPrecondition } from "../ai/chat-proposal";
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
import { registerEditPlanAndDeliveryIpc } from "./register-delivery-ipc";
import { listWorkflowRenderJobs } from "../services/workflow-render-link";
import { SHORT_DRAMA_BATCH_WORKFLOW } from "../workflows/short-drama-batch/workflow";
import * as agentRuntime from "../ai/agent-runtime";
import * as agentActionJournal from "../ai/agent-action-journal";
import { getAgentToolMetrics } from "../ai/agent-metrics";
import * as developerAgent from "../ai/developer-agent";
import * as agentConversationStore from "../ai/agent-conversation-store";
import * as agentUsageStore from "../ai/agent-usage-store";
import * as portfolioKnowledgeSearch from "../services/portfolio-knowledge-search";
import * as agentActivityStore from "../ai/agent-activity-store";
import type { ProviderConfig } from "../ai/provider-adapter";
import { getDatabasePath, closeDatabase, getDatabase } from "../database/connection";
import { resolveFfmpegPath, resolveFfprobePath } from "../media/ffmpeg";
import { getWhisperStatus } from "../media/whisper";
import {
  createProjectSchema, renameProjectSchema, relinkProjectRootSchema, planRelocationSchema, applyRelocationSchema, batchIdSchema, projectIdSchema, importAssetSchema,
  createClipSchema, updateClipRangeSchema, startRenderSchema, assetIdSchema, clipIdSchema, jobIdSchema,
  taskListSchema, taskDetailSchema, workflowStageRenderJobsSchema,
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

function withTrustedSender(original: typeof ipcMain.handle): typeof ipcMain.handle {
  return (channel, listener) => original(channel, (event, ...args) => {
    assertTrustedIpcSender(event);
    return (listener as IpcHandler)(event, ...args);
  });
}

export function registerIpcHandlers(): void {
  const originalHandle = ipcMain.handle;
  ipcMain.handle = withTrustedSender(originalHandle);
  try {
    registerIpcHandlersGuarded();
    registerEditPlanAndDeliveryIpc(ipcMain.handle);
  } finally {
    ipcMain.handle = originalHandle;
  }
}

function registerIpcHandlersGuarded(): void {
  ipcMain.handle("muxi:projects:list", () => {
    try { return ok(projectService.listProjects()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:overviews", () => {
    try { return ok(projectService.listProjectOverviews()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:create", (_event, raw: unknown) => {
    try {
      const input = validate(createProjectSchema, raw);
      const project = projectService.createProject(input);
      if (!project) throw new Error("项目创建失败");
      scanService.startProjectScan({ projectId: project.id });
      return ok(project);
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

  ipcMain.handle("muxi:projects:createSample", async () => {
    try {
      const result = await createSampleProject();
      scanService.startProjectScan({ projectId: result.project.id, mode: "full" });
      return ok(result);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:rename", (_event, raw: unknown) => {
    try {
      const input = validate(renameProjectSchema, raw);
      return ok(projectService.renameProject(input.projectId, input.newName));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:relinkRoot", (_event, raw: unknown) => {
    try {
      const input = validate(relinkProjectRootSchema, raw);
      return ok(projectService.relinkProjectRoot(input.projectId, input.rootPath));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:planRelocation", (_event, raw: unknown) => {
    try {
      const input = validate(planRelocationSchema, raw);
      return ok(portabilityService.planProjectRelocation(input.projectId, input.rootPath));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:projects:applyRelocation", (_event, raw: unknown) => {
    try {
      const input = validate(applyRelocationSchema, raw);
      return ok(portabilityService.applyProjectRelocation(input.projectId, input.plan as portabilityService.RelocationPlan));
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
      if (asset.availability_status !== "probe_failed" && !asset.thumbnail_path) {
        const thumbnail = await generateAssetThumbnail({
          projectId: input.projectId,
          assetId: asset.id,
          sourcePath: input.filePath,
        });
        if (thumbnail) assetService.setAssetThumbnail(asset.id, thumbnail);
      }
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

  ipcMain.handle("muxi:assets:recheck", async (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(await assetService.recheckAssetAvailability(assetId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:scan:start", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        mode: z.enum(["incremental", "full"]).optional(),
      }), raw);
      return ok(scanService.startProjectScan(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:scan:status", (_event, raw: unknown) => {
    try {
      const { scanId } = validate(z.object({ scanId: z.string().uuid() }), raw);
      const scan = scanService.getScanRun(scanId);
      if (!scan) throw new Error("扫描任务不存在");
      return ok(scan);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:scan:latest", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(scanService.latestScanRun(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:scan:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(scanService.listScanRuns(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:scan:cancel", (_event, raw: unknown) => {
    try {
      const { scanId } = validate(z.object({ scanId: z.string().uuid() }), raw);
      return ok(scanService.cancelProjectScan(scanId));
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

  ipcMain.handle("muxi:render:pause", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(renderService.pauseRender(jobId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:render:resume", (_event, raw: unknown) => {
    try {
      const { jobId } = validate(jobIdSchema, raw);
      return ok(renderService.resumeRender(jobId));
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

  ipcMain.handle("muxi:tasks:list", (_event, raw: unknown) => {
    try {
      const { projectId, filter, limit } = validate(taskListSchema, raw);
      return ok(taskService.listTasks(projectId, filter ?? "all", limit ?? 100));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:tasks:detail", (_event, raw: unknown) => {
    try {
      const { taskId } = validate(taskDetailSchema, raw);
      const detail = taskService.getTaskDetail(taskId);
      if (!detail) throw new Error("任务不存在");
      return ok(detail);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:system:dbPath", () => {
    return ok(getDatabasePath());
  });

  ipcMain.handle("muxi:system:toolPaths", () => {
    return ok({ ffmpeg: resolveFfmpegPath(), ffprobe: resolveFfprobePath() });
  });

  ipcMain.handle("muxi:system:asrStatus", () => {
    try { return ok(getWhisperStatus()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:system:health", async () => {
    try { return ok(await diagnosticsService.getSystemHealth()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:system:environmentCheck", async () => {
    try { return ok(await environmentCheckService.getEnvironmentCheck()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:system:closeDb", () => {
    closeDatabase();
    return ok(null);
  });

  ipcMain.handle("muxi:update:status", () => {
    try { return ok(updateService.getUpdateStatus()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:update:check", async () => {
    try { return ok(await updateService.checkForUpdates()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:update:download", async () => {
    try { return ok(await updateService.downloadUpdate()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:update:install", () => {
    try { return ok(updateService.installUpdate()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:update:setToken", (_event, raw: unknown) => {
    try {
      const { token } = validate(z.object({ token: z.string().min(20).max(500) }), raw);
      return ok(updateService.setUpdateToken(token));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:update:clearToken", () => {
    try { return ok(updateService.clearUpdateToken()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:selectWorkspace", async (event) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) throw new Error("无窗口上下文");
      const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
      if (result.canceled || result.filePaths.length === 0) return ok(null);
      return ok(await developerAgent.setDeveloperWorkspace(result.filePaths[0]));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:workspace", async () => {
    try {
      await developerAgent.restoreDeveloperWorkspace();
      const workspace = developerAgent.getDeveloperWorkspace();
      return ok({ ...workspace, files: workspace.configured ? await developerAgent.listDeveloperWorkspaceFiles() : [] });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentActivity:list", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ limit: z.number().int().min(1).max(100).optional() }), raw);
      return ok(agentActivityStore.listAgentActivity(input.limit ?? 60));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentUsage:summary", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ days: z.number().int().min(1).max(365).optional() }), raw);
      return ok(agentUsageStore.getAgentUsageSummary(input.days ?? 30));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentConversation:get", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        scope: z.enum(["production_portfolio", "production_project", "developer"]),
        projectId: z.string().uuid().optional(),
      }), raw);
      let contextId: string;
      if (input.scope === "production_portfolio") {
        if (input.projectId) throw new Error("跨项目会话不接受 projectId");
        contextId = "portfolio";
      } else if (input.scope === "production_project") {
        if (!input.projectId || !projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
        contextId = input.projectId;
      } else {
        await developerAgent.restoreDeveloperWorkspace();
        const workspace = developerAgent.getDeveloperWorkspace();
        if (!workspace.configured || !workspace.path) return ok([]);
        contextId = workspace.path;
      }
      return ok(agentConversationStore.getAgentConversation(input.scope, contextId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentConversation:clear", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        scope: z.enum(["production_portfolio", "production_project", "developer"]),
        projectId: z.string().uuid().optional(),
      }), raw);
      let contextId: string;
      if (input.scope === "production_portfolio") {
        if (input.projectId) throw new Error("跨项目会话不接受 projectId");
        contextId = "portfolio";
      } else if (input.scope === "production_project") {
        if (!input.projectId || !projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
        contextId = input.projectId;
      } else {
        await developerAgent.restoreDeveloperWorkspace();
        const workspace = developerAgent.getDeveloperWorkspace();
        if (!workspace.configured || !workspace.path) return ok({ cleared: false });
        contextId = workspace.path;
      }
      return ok({ cleared: agentConversationStore.clearAgentConversation(input.scope, contextId) });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:chat", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        message: z.string().trim().min(1).max(4000),
        history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(2000) })).max(8).optional(),
      }), raw);
      const result = await developerAgent.replyToDeveloperAgent(input);
      const workspace = developerAgent.getDeveloperWorkspace();
      if (workspace.configured && workspace.path) {
        agentConversationStore.appendAgentConversationTurn("developer", workspace.path, input.message, result.reply);
      }
      return ok(result);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:getPatch", (_event, raw: unknown) => {
    try {
      const { patchId } = validate(z.object({ patchId: z.string().uuid() }), raw);
      const patch = developerAgent.getPendingDeveloperPatch(patchId);
      if (!patch) throw new Error("待审查补丁不存在或已过期");
      return ok(patch);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:discardPatch", (_event, raw: unknown) => {
    try {
      const { patchId } = validate(z.object({ patchId: z.string().uuid() }), raw);
      return ok({ discarded: developerAgent.discardDeveloperPatch(patchId) });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:applyPatch", async (event, raw: unknown) => {
    try {
      const { patchId } = validate(z.object({ patchId: z.string().uuid() }), raw);
      const patch = developerAgent.getPendingDeveloperPatch(patchId);
      if (!patch) throw new Error("待审查补丁不存在或已过期");
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) throw new Error("无窗口上下文，无法确认补丁应用");
      const confirmation = await dialog.showMessageBox(win, {
        type: "warning",
        title: "确认应用 Agent 补丁",
        message: `即将修改本地工作区中的 ${patch.files.length} 个文件`,
        detail: developerAgent.describePendingPatchForConfirmation(patch) + "\n\n请确认你已检查工作台中的修改前后内容。应用后会直接写入所选工作区。",
        buttons: ["取消", "应用补丁"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (confirmation.response !== 1) return ok({ applied: [], cancelled: true });
      return ok({ ...(await developerAgent.applyDeveloperPatch(patchId)), cancelled: false });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:runCheck", async (event, raw: unknown) => {
    try {
      const { command } = validate(z.object({ command: z.enum(["typecheck", "test", "build"]) }), raw);
      const preview = await developerAgent.getDeveloperCheckPreview(command);
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) throw new Error("无窗口上下文，无法确认验证命令");
      const confirmation = await dialog.showMessageBox(win, {
        type: "warning",
        title: "确认运行开发验证",
        message: `即将运行 npm run ${command}`,
        detail: `工作区：${preview.workspacePath}\n实际脚本：${preview.scriptCommand}\n\n脚本已通过固定命令白名单检查，隐式 pre/post 生命周期脚本已禁用。选定脚本仍会以当前 Windows 用户权限运行；请确认工作区和脚本可信后继续。`,
        buttons: ["取消", "运行验证"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (confirmation.response !== 1) {
        return ok({ command, ok: false, cancelled: true, exitCode: null, stdout: "", stderr: "用户取消了验证命令", durationMs: 0 });
      }
      return ok(await developerAgent.runDeveloperCheck(command, { workspacePath: preview.workspacePath, scriptCommand: preview.scriptCommand }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:cancelCheck", () => {
    try { return ok({ cancelled: developerAgent.cancelDeveloperCheck() }); }
    catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:audit", () => {
    try { return ok(developerAgent.listDeveloperAudit(50)); } catch (err) { return fail(err); }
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
        inputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
        outputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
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
        inputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
        outputPricePerMillion: z.number().min(0).max(10000).nullable().optional(),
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

  ipcMain.handle("muxi:providers:models", async (_event, raw: unknown) => {
    try {
      const { providerId, refresh } = validate(z.object({
        providerId: z.string().uuid(),
        refresh: z.boolean().optional(),
      }), raw);
      if (refresh === false) return ok({ stored: providerService.listProviderModels(providerId) });
      return ok(await providerService.refreshProviderModels(providerId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:addModel", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        providerId: z.string().uuid(),
        modelId: z.string().min(1).max(150),
        displayName: z.string().max(150).optional(),
      }), raw);
      return ok(providerService.addManualProviderModel(input.providerId, input.modelId, input.displayName));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:testModel", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        providerId: z.string().uuid(),
        modelId: z.string().max(150).optional(),
        jsonMode: z.boolean().optional(),
        prompt: z.string().max(2000).optional(),
      }), raw);
      return ok(await providerService.testProviderModel(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:tests", (_event, raw: unknown) => {
    try {
      const { providerId } = validate(z.object({ providerId: z.string().uuid() }), raw);
      return ok(providerService.listProviderTests(providerId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:setRole", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ role: z.enum(["story_analysis", "variant_planning", "quality_review", "agent_production_primary", "agent_production_vision", "agent_production_fast", "agent_developer_primary", "agent_developer_code", "agent_developer_fast"]), providerId: z.string().uuid(), model: z.string().min(1).max(100) }), raw);
      providerService.setProviderRole(input.role, input.providerId, input.model);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:getRole", (_event, raw: unknown) => {
    try {
      const { role } = validate(z.object({ role: z.string().min(1) }), raw);
      return ok(providerService.getRoleStatus(role));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:analyze", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        assetId: z.string().uuid(),
        userHint: z.string().max(2000).optional(),
        targetCount: z.number().int().min(1).max(20).default(5),
        includeVisualEvidence: z.boolean().default(false),
      }), raw);
      const requestedRole = input.includeVisualEvidence ? "agent_production_vision" : "story_analysis";
      const requestedStatus = providerService.getRoleStatus(requestedRole);
      const activeRole = requestedStatus?.ready ? requestedRole : "story_analysis";
      const roleStatus = providerService.getRoleStatus(activeRole);
      if (!roleStatus?.ready) {
        throw new Error(roleStatus?.reason || "未配置剧情分析模型，请先在 Agent 工作台或设置中分配");
      }
      const provider = providerService.getProviderForRole(activeRole);
      if (!provider) throw new Error("剧情分析 Provider 当前不可用，请检查设置");
      const result = await analyzeAsset({ ...input, provider });
      return ok(result);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:requestPreview", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        userHint: z.string().max(2000).optional(),
        assetId: z.string().uuid().optional(),
        targetCount: z.number().int().min(1).max(20).optional(),
        includeVisualEvidence: z.boolean().default(false),
      }), raw);
      const requestedRole = input.includeVisualEvidence ? "agent_production_vision" : "story_analysis";
      const requestedStatus = providerService.getRoleStatus(requestedRole);
      const activeRole = requestedStatus?.ready ? requestedRole : "story_analysis";
      const roleStatus = providerService.getRoleStatus(activeRole);
      if (!roleStatus?.ready) throw new Error(roleStatus?.reason || "未配置剧情分析模型");
      const provider = providerService.getProviderForRole(activeRole);
      if (!provider) throw new Error("剧情分析 Provider 当前不可用，请检查设置");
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
        includeVisualEvidence: input.includeVisualEvidence,
        visualFrameCount: input.includeVisualEvidence && input.assetId
          ? Math.min(8, evidenceService.listEvidenceForAsset(input.assetId, "scene").filter((row) => !!row.frame_path).length)
          : 0,
        inputPricePerMillion: providerRow?.input_price_per_million ?? null,
        outputPricePerMillion: providerRow?.output_price_per_million ?? null,
      }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:portfolioKnowledgeSearch", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        query: z.string().trim().min(1).max(80),
        limit: z.number().int().min(1).max(50).optional(),
      }), raw);
      return ok(portfolioKnowledgeSearch.searchPortfolioKnowledge(input.query, input.limit));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:portfolioChat", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        message: z.string().trim().min(1).max(3000),
        history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(1600) })).max(8).optional(),
      }), raw);
      const result = await replyToPortfolioAgent(input);
      agentConversationStore.appendAgentConversationTurn("production_portfolio", "portfolio", input.message, result.reply);
      return ok(result);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentChat", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        message: z.string().trim().min(1).max(2000),
        history: z.array(z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string().max(1200),
        })).max(8).optional(),
      }), raw);
      const reply = await replyToAgent(input);
      // Chat never mutates local state on its own: a model verdict is a proposal until the
      // operator presses the matching confirm control, which calls the dedicated start IPC.
      let precondition: WorkflowPrecondition | undefined;
      if (reply.suggestedAction === "start_short_drama_workflow") {
        const project = projectService.getProjectById(input.projectId);
        precondition = {
          projectExists: Boolean(project),
          rightsConfirmed: Boolean(project?.rights_confirmed_at),
          activeRun: Boolean(project) && workflowService.listWorkflowRuns(input.projectId)
            .some((item) => ["queued", "running", "paused"].includes(item.status)),
        };
      }
      const proposal = describeChatProposal(reply.suggestedAction, precondition);
      if (proposal) reply.reply = describeProposalReply(proposal);
      agentConversationStore.appendAgentConversationTurn("production_project", input.projectId, input.message, reply.reply);
      return ok({ ...reply, proposal, run: null, workflowRun: null });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentRunStart", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        tool: z.enum(["scan_project", "prepare_local_evidence"]),
        approved: z.literal(true),
      }), raw);
      return ok(agentRuntime.startAgentRun(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentRunGet", (_event, raw: unknown) => {
    try {
      const { runId } = validate(z.object({ runId: z.string().uuid() }), raw);
      const run = agentRuntime.getAgentRun(runId);
      if (!run) throw new Error("Agent 任务不存在或已过期");
      return ok(run);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentRunList", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(z.object({ projectId: z.string().uuid() }), raw);
      return ok(agentRuntime.listAgentRuns(projectId));
    } catch (err) { return fail(err); }
  });
  ipcMain.handle("muxi:ai:agentRunListAll", () => {
    try { return ok(agentRuntime.listAllAgentRuns()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentRunCancel", (_event, raw: unknown) => {
    try {
      const { runId } = validate(z.object({ runId: z.string().uuid() }), raw);
      return ok(agentRuntime.cancelAgentRun(runId));
    } catch (err) { return fail(err); }
  });

  // 写入台账与撤销：只对 Agent 真实写入过本机数据的任务开放，且撤销需要显式确认。
  ipcMain.handle("muxi:agentAction:list", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        limit: z.number().int().min(1).max(50).optional(),
      }), raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(agentActionJournal.listAgentActions(input.projectId, input.limit ?? 10));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentAction:planUndo", (_event, raw: unknown) => {
    try {
      const { actionId } = validate(z.object({ actionId: z.string().uuid() }), raw);
      return ok(agentActionJournal.planAgentUndo(actionId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentAction:applyUndo", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        actionId: z.string().uuid(),
        confirm: z.literal(agentActionJournal.UNDO_CONFIRMATION_TEXT),
      }), raw);
      return ok(agentActionJournal.applyAgentUndo(input.actionId, input.confirm));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentMetrics:summary", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ days: z.number().int().min(1).max(365).optional() }), raw);
      return ok(getAgentToolMetrics(input.days ?? 30));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:create", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ projectId: z.string().uuid(), workflowId: z.literal("short-drama.batch-edit") }), raw);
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
      const { projectId } = validate(z.object({ projectId: z.string().uuid() }), raw);
      return ok(workflowService.listWorkflowRuns(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:get", (_event, raw: unknown) => {
    try {
      const { runId } = validate(z.object({ runId: z.string().uuid() }), raw);
      const run = workflowService.getWorkflowRun(runId);
      if (!run) throw new Error("工作流不存在");
      return ok(run);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:dispatch", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        runId: z.string().uuid(),
        approvedStageId: z.string().min(2).max(64).optional(),
      }), raw);
      const run = workflowService.getWorkflowRun(input.runId);
      if (!run) throw new Error("工作流不存在");
      if (run.projectId !== input.projectId) throw new Error("工作流不属于当前项目");
      return ok(await dispatchWorkflowRun({ runId: input.runId, approvedStageId: input.approvedStageId }));
    } catch (err) { return fail(err); }
  });

  // P3 自动调度：默认关闭。status 只读；update 是唯一的开关入口；
  // runOnce 供"立即推进一轮"，不受开关限制但同样不跨审批门禁、不重试失败阶段。
  ipcMain.handle("muxi:workflowAuto:status", () => {
    try { return ok(getAutoDriverStatus()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflowAuto:update", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        enabled: z.boolean().optional(),
        intervalMs: z.number().int().min(AUTO_DRIVER_LIMITS.minIntervalMs).max(AUTO_DRIVER_LIMITS.maxIntervalMs).optional(),
        maxRunsPerRound: z.number().int().min(1).max(AUTO_DRIVER_LIMITS.maxRunsPerRound).optional(),
        maxStagesPerRun: z.number().int().min(1).max(AUTO_DRIVER_LIMITS.maxStagesPerRun).optional(),
        failureCooldownMs: z.number().int().min(0).max(AUTO_DRIVER_LIMITS.maxFailureCooldownMs).optional(),
      }), raw);
      const config = saveAutoDriverConfig(input);
      return ok({ config, timerActive: isAutoDriverTimerActive() });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflowAuto:runOnce", async () => {
    try { return ok(await runAutoDriverRound({ force: true })); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:events", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ runId: z.string().uuid(), afterSequence: z.number().int().min(0).optional() }), raw);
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
      const input = validate(z.object({ runId: z.string().uuid(), stageId: z.string().min(2).max(64) }), raw);
      const run = workflowService.retryFailedWorkflowStage(input.runId, input.stageId);
      void dispatchWorkflowRun({ runId: input.runId }).catch(() => undefined);
      return ok(run);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:previewInvalidateStage", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ runId: z.string().uuid(), stageId: z.string().min(2).max(64) }), raw);
      return ok(workflowMaintenance.previewWorkflowStageInvalidation(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:invalidateStage", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ runId: z.string().uuid(), stageId: z.string().min(2).max(64), reason: z.string().trim().min(1).max(1000), previewToken: z.string().uuid() }), raw);
      if (!workflowService.getWorkflowRun(input.runId)) throw new Error("工作流不存在");
      const invalidated = workflowMaintenance.invalidateWorkflowStageAndDependents(input);
      void dispatchWorkflowRun({ runId: input.runId }).catch(() => undefined);
      return ok(invalidated);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:workflows:maintenanceSummary", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(z.object({ projectId: z.string().uuid() }), raw);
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
      const input = validate(z.object({ confirm: z.literal(true), token: z.string().uuid() }), raw);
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

  ipcMain.handle("muxi:candidates:confirmEvidence", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        candidateId: z.string().uuid(),
        note: z.string().max(500).optional(),
      }), raw);
      evidenceService.confirmCandidateEvidence(input.candidateId, input.note);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:ensure", async (_event, raw: unknown) => {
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

  ipcMain.handle("muxi:evidence:list", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(evidenceService.listEvidenceForAsset(assetId, "scene"));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:transcribe", async (_event, raw: unknown) => {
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

  ipcMain.handle("muxi:evidence:transcripts", (_event, raw: unknown) => {
    try {
      const { assetId } = validate(assetIdSchema, raw);
      return ok(evidenceService.listEvidenceForAsset(assetId, "transcript"));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:evidence:forCandidate", (_event, raw: unknown) => {
    try {
      const { candidateId } = validate(z.object({ candidateId: z.string().uuid() }), raw);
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
      const input = validate(z.object({
        projectId: z.string().uuid(),
        itemType: z.enum(["entity", "relation", "event", "event_link", "thread", "candidate_link"]),
        itemId: z.string().uuid(),
        reviewStatus: z.enum(["needs_review", "human_confirmed", "rejected"]),
      }), raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.updateStoryReviewStatus(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:reviewImpact", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        itemType: z.enum(["entity", "relation", "event", "event_link", "thread", "candidate_link"]),
        itemId: z.string().uuid(),
      }), raw);
      return ok(storyReviewImpactService.describeReviewImpact(input.projectId, input.itemType, input.itemId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createEntity", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        entityType: z.enum(["person", "place", "organization", "object", "unknown"]),
        name: z.string().trim().min(1).max(200),
        canonicalName: z.string().max(200).optional(),
        aliases: z.array(z.string().max(200)).max(50).optional(),
        description: z.string().max(4000).optional(),
        confidence: z.enum(["low", "medium", "high"]).optional(),
        reviewStatus: z.enum(["inferred", "needs_review", "human_confirmed", "rejected"]).optional(),
        evidenceIds: z.array(z.string().uuid()).max(100).optional(),
      }), raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.createStoryEntity(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createEvent", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        sourceAssetId: z.string().uuid(),
        episodeOrder: z.number().int().min(0),
        sourceStartMs: z.number().int().min(0),
        sourceEndMs: z.number().int().min(1),
        eventOrder: z.number().int().min(0),
        eventType: z.string().max(80).optional(),
        title: z.string().trim().min(1).max(300),
        description: z.string().max(8000).optional(),
        confidence: z.enum(["low", "medium", "high"]).optional(),
        reviewStatus: z.enum(["inferred", "needs_review", "human_confirmed", "rejected"]).optional(),
        participantIds: z.array(z.object({ entityId: z.string().uuid(), role: z.string().max(100).optional() })).max(100).optional(),
        evidenceIds: z.array(z.string().uuid()).max(100).optional(),
      }), raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(storyKnowledgeService.createStoryEvent(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createRelation", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        subjectEntityId: z.string().uuid(),
        objectEntityId: z.string().uuid(),
        relationType: z.string().trim().min(1).max(100),
        description: z.string().max(4000).optional(),
        confidence: z.enum(["low", "medium", "high"]).optional(),
        reviewStatus: z.enum(["inferred", "needs_review", "human_confirmed", "rejected"]).optional(),
        evidenceIds: z.array(z.string().uuid()).max(100).optional(),
      }), raw);
      return ok(storyKnowledgeService.createStoryRelation(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createEventLink", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        fromEventId: z.string().uuid(),
        toEventId: z.string().uuid(),
        linkType: z.enum(["causes", "precedes", "enables", "reveals", "contradicts", "related"]),
        description: z.string().max(4000).optional(),
        confidence: z.enum(["low", "medium", "high"]).optional(),
        reviewStatus: z.enum(["inferred", "needs_review", "human_confirmed", "rejected"]).optional(),
        evidenceIds: z.array(z.string().uuid()).max(100).optional(),
      }), raw);
      return ok(storyKnowledgeService.createStoryEventLink(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:createThread", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        threadType: z.enum(["conflict", "emotion", "suspense"]),
        title: z.string().trim().min(1).max(300),
        description: z.string().max(8000).optional(),
        confidence: z.enum(["low", "medium", "high"]).optional(),
        reviewStatus: z.enum(["inferred", "needs_review", "human_confirmed", "rejected"]).optional(),
        events: z.array(z.object({ eventId: z.string().uuid(), role: z.string().max(100).optional() })).max(500).optional(),
        evidenceIds: z.array(z.string().uuid()).max(100).optional(),
      }), raw);
      return ok(storyKnowledgeService.createStoryThread(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:storyKnowledge:linkCandidate", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        candidateId: z.string().uuid(),
        eventId: z.string().uuid(),
        threadId: z.string().uuid().optional(),
        role: z.enum(["hook", "body", "ending", "supporting"]),
        confidence: z.enum(["low", "medium", "high"]).optional(),
        reviewStatus: z.enum(["inferred", "needs_review", "human_confirmed", "rejected"]).optional(),
        rationale: z.string().max(2000).optional(),
      }), raw);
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

  ipcMain.handle("muxi:packaging:chooseAsset", async (_event, raw: unknown) => {
    try {
      validate(z.object({ kind: z.enum(["template", "outro"]) }), raw);
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [{ name: "图片与视频素材", extensions: ["png", "jpg", "jpeg", "webp", "gif", "mp4", "mov", "m4v"] }],
      });
      return ok(result.canceled ? null : result.filePaths[0] ?? null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:templates:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(z.object({ projectId: z.string().uuid().optional() }), raw ?? {});
      return ok(templateLibraryService.listTemplates(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:templates:create", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid().nullable().optional(),
        name: z.string().trim().min(1).max(200),
        description: z.string().max(2000).optional(),
        assetPath: z.string().min(1).max(2000),
        assetKind: z.enum(["image", "video"]),
        contentTags: z.array(z.string().max(100)).max(50).optional(),
        definition: z.record(z.string(), z.unknown()).optional(),
      }), raw);
      return ok(templateLibraryService.createTemplate(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:templates:update", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        templateId: z.string().uuid(),
        name: z.string().trim().min(1).max(200),
        description: z.string().max(2000).optional(),
        assetPath: z.string().min(1).max(2000),
        assetKind: z.enum(["image", "video"]),
        contentTags: z.array(z.string().max(100)).max(50).optional(),
        definition: z.record(z.string(), z.unknown()).optional(),
        enabled: z.boolean().optional(),
      }), raw);
      templateLibraryService.updateTemplate(input);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:outros:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(z.object({ projectId: z.string().uuid().optional() }), raw ?? {});
      return ok(templateLibraryService.listOutros(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:outros:create", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid().nullable().optional(),
        name: z.string().trim().min(1).max(200),
        contentText: z.string().max(2000).optional(),
        assetPath: z.string().max(2000).nullable().optional(),
        assetKind: z.enum(["text", "image", "video"]).optional(),
        contentTags: z.array(z.string().max(100)).max(50).optional(),
      }), raw);
      return ok(templateLibraryService.createOutro(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:outros:update", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        outroId: z.string().uuid(),
        name: z.string().trim().min(1).max(200),
        contentText: z.string().max(2000).optional(),
        assetPath: z.string().max(2000).nullable().optional(),
        assetKind: z.enum(["text", "image", "video"]),
        contentTags: z.array(z.string().max(100)).max(50).optional(),
        enabled: z.boolean().optional(),
      }), raw);
      templateLibraryService.updateOutro(input);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:assignTemplates", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        batchId: z.string().uuid(),
        templateIds: z.array(z.string().uuid()).min(1).max(100),
        strategy: z.enum(["balanced_rotation", "random", "content_match", "brand_consistency", "grouped_batch"]).optional(),
      }), raw);
      return ok(templateLibraryService.assignTemplatesToBatch(input.batchId, input.templateIds, input.strategy));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:assignOutros", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        batchId: z.string().uuid(),
        outroIds: z.array(z.string().uuid()).min(1).max(100),
        strategy: z.enum(["balanced_rotation", "random", "content_match", "brand_consistency", "grouped_batch"]).optional(),
      }), raw);
      return ok(templateLibraryService.assignOutrosToBatch(input.batchId, input.outroIds, input.strategy));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:packagingAssignments", (_event, raw: unknown) => {
    try {
      const { batchId, projectId } = validate(z.object({ batchId: z.string().uuid(), projectId: z.string().uuid() }), raw);
      return ok(templateLibraryService.listBatchPackagingAssignments(batchId, projectId));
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
        durationToleranceSec: z.number().int().min(0).max(600).optional(),
        maxHookReuse: z.number().int().min(1).max(20).optional(),
        maxEndingReuse: z.number().int().min(1).max(20).optional(),
        qualityThreshold: z.enum(["low", "medium", "high"]),
        dedupeThreshold: z.number().min(0).max(1),
        strategy: z.string().max(50),
        platform: z.enum(["generic", "douyin", "kuaishou", "wechat_channels", "xiaohongshu", "youtube_shorts"]).optional(),
        aspectRatio: z.enum(["original", "9:16", "16:9", "1:1", "4:5"]).optional(),
        apiBudgetUsd: z.number().min(0).max(10_000).nullable().optional(),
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

  ipcMain.handle("muxi:batches:updateBudget", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        batchId: z.string().uuid(),
        apiBudgetUsd: z.number().min(0).max(10_000).nullable(),
      }), raw);
      return ok(batchService.updateBatchBudget(input.batchId, input.apiBudgetUsd));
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

  ipcMain.handle("muxi:batches:generateStoryPlan", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      return ok(generateStoryBatchPlan(batchId));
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

  ipcMain.handle("muxi:batches:segments", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(z.object({ variantId: z.string().uuid() }), raw);
      return ok(batchService.listVariantSegments(variantId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:validate", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(z.object({ variantId: z.string().uuid() }), raw);
      return ok(validateVariant(variantId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:similarities", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      const batch = batchService.getBatchById(batchId);
      if (!batch) throw new Error("批次不存在");
      return ok(listVariantSimilarities(batchId, batch.dedupe_threshold));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:savePlan", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        variantId: z.string().uuid(),
        segments: z.array(z.object({
          // SPEC-09：中间整集段没有候选，只带 assetId。
          candidateId: z.string().uuid().nullable(),
          assetId: z.string().uuid().optional(),
          startMs: z.number().int().min(0),
          endMs: z.number().int().min(1),
          role: z.string().max(20).optional(),
        })).min(1).max(40),
        label: z.string().max(100).optional(),
      }), raw);
      return ok(planService.saveVariantPlan(input.variantId, input.segments, input.label));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:versions", (_event, raw: unknown) => {
    try {
      const { variantId } = validate(z.object({ variantId: z.string().uuid() }), raw);
      return ok(planService.listPlanVersions(variantId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:restoreVersion", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ variantId: z.string().uuid(), versionId: z.string().uuid() }), raw);
      return ok(planService.restorePlanVersion(input.variantId, input.versionId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:batches:startRender", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        projectId: z.string().uuid(),
        batchId: z.string().uuid(),
        variantId: z.string().uuid(),
        outputDir: z.string().max(1000).optional(),
        workflow: z.object({
          runId: z.string().uuid(),
          stageId: z.string().min(1).max(64),
          idempotencyKey: z.string().min(1).max(128).optional(),
        }).optional(),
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
        reviewerLabel: z.string().max(80).optional(),
      }), raw);
      return ok(approvalService.createApproval(input));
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

  ipcMain.handle("muxi:exports:candidates", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(exportService.listExportCandidates(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:exports:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(exportService.listExportRecords(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:exports:export", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        renderJobId: z.string().uuid(),
        targetDir: z.string().min(1).max(1000),
        fileName: z.string().min(1).max(200),
        overwrite: z.boolean().optional(),
      }), raw);
      return ok(await exportService.exportRender(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:quality:baseline", (_event, raw: unknown) => {
    try {
      const input = validate(batchIdSchema, raw);
      const report = planningQualityService.buildBatchQualityReport(input.batchId);
      // 保留原有的 baseline 顶层字段（variantCount/metrics/averages），另加门槛与策划快照。
      return ok({ ...report.baseline, threshold: report.threshold, gate: report.gate, stored: report.stored });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:reports:batch", (_event, raw: unknown) => {
    try {
      const { batchId } = validate(z.object({ batchId: z.string().uuid() }), raw);
      return ok(reportService.getBatchReport(batchId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:reports:list", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(projectIdSchema, raw);
      return ok(reportService.listBatchReports(projectId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:backup:create", (_event, raw: unknown) => {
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

  ipcMain.handle("muxi:backup:preview", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ backupPath: z.string().min(1).max(1000) }), raw);
      return ok(backupService.previewProjectBackup(input.backupPath));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:backup:restore", (_event, raw: unknown) => {
    try {
      const input = validate(z.object({
        backupPath: z.string().min(1).max(1000),
        targetDir: z.string().max(1000).optional(),
      }), raw);
      const targetDir = input.targetDir?.trim() || path.join(app.getPath("userData"), "restores");
      return ok(backupService.restoreProjectBackup({ ...input, targetDir }));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:diagnostics:info", async () => {
    try { return ok(await diagnosticsService.getDiagnosticsInfo()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:diagnostics:export", async (_event, raw: unknown) => {
    try {
      const input = validate(z.object({ targetDir: z.string().min(1).max(1000) }), raw);
      return ok(await diagnosticsService.exportDiagnostics(input.targetDir));
    } catch (err) { return fail(err); }
  });
}

import { z } from "zod";
const z_string = z.string().min(1).max(1000);

