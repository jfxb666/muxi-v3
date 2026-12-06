import { app, ipcMain, dialog, shell, BrowserWindow, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { z } from "zod";
import { assertTrustedIpcSender } from "./trusted-sender";
import * as projectService from "../services/project-service";
import * as assetService from "../services/asset-service";
import * as clipService from "../services/clip-service";
import * as renderService from "../services/render-service";
import * as taskService from "../services/task-service";
import * as providerService from "../services/provider-service";
import * as evidenceService from "../services/evidence-service";
import * as diagnosticsService from "../services/diagnostics-service";
import * as workflowService from "../workflows/workflow-service";
import * as environmentCheckService from "../services/environment-check-service";
import * as portabilityService from "../services/portability-service";
import * as scanService from "../services/scan-service";
import * as updateService from "../services/update-service";
import { generateAssetThumbnail } from "../services/thumbnail-service";
import { createSampleProject } from "../services/sample-service";
import { analyzeAsset, buildRequestPreview } from "../ai/analysis-service";
import { replyToAgent, replyToPortfolioAgent } from "../ai/agent-service";
import { describeChatProposal, describeProposalReply, type WorkflowPrecondition } from "../ai/chat-proposal";
import { registerEditPlanAndDeliveryIpc } from "./register-delivery-ipc";
import { registerProductionIpc } from "./register-production-ipc";
import { registerPlanningExportIpc } from "./register-planning-export-ipc";
import * as agentRuntime from "../ai/agent-runtime";
import * as agentActionJournal from "../ai/agent-action-journal";
import { getAgentToolMetrics } from "../ai/agent-metrics";
import * as developerAgent from "../ai/developer-agent";
import * as agentConversationStore from "../ai/agent-conversation-store";
import * as agentUsageStore from "../ai/agent-usage-store";
import * as portfolioKnowledgeSearch from "../services/portfolio-knowledge-search";
import * as agentActivityStore from "../ai/agent-activity-store";
import type { ProviderConfig } from "../ai/provider-adapter";
import { getDatabasePath, closeDatabase } from "../database/connection";
import { resolveFfmpegPath, resolveFfprobePath } from "../media/ffmpeg";
import { getWhisperStatus } from "../media/whisper";
import {
  createProjectSchema, providerCreateSchema, providerUpdateSchema, providerIdOnlySchema, providerModelsSchema, providerAddModelSchema, providerTestModelSchema, providerSetRoleSchema, providerGetRoleSchema, aiAnalyzeSchema, aiRequestPreviewSchema, portfolioKnowledgeSearchSchema, portfolioChatSchema, agentChatSchema, agentRunStartSchema, agentRunIdSchema, agentRunListSchema, developerChatSchema, developerPatchIdSchema, developerCheckSchema, renameProjectSchema, relinkProjectRootSchema, planRelocationSchema, applyRelocationSchema, projectIdSchema, importAssetSchema,
  createClipSchema, updateClipRangeSchema, startRenderSchema, assetIdSchema, clipIdSchema, jobIdSchema,
  taskListSchema, taskDetailSchema,
  actionIdSchema,
  agentActionListSchema,
  agentActivityLimitSchema,
  chatScopeSchema,
  updateSetTokenSchema,
  metricsDaysSchema,
  scanIdSchema,
  scanStartSchema,
} from "../../shared/schemas/ipc";

// 引用主进程撤销确认文案常量，保持与 agentActionJournal 单一来源。
const z_string = z.string().min(1).max(1000);
const agentActionUndoSchema = z.object({
  actionId: z.string().uuid(),
  confirm: z.literal(agentActionJournal.UNDO_CONFIRMATION_TEXT),
});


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
      const input = validate(scanStartSchema, raw);
      return ok(scanService.startProjectScan(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:scan:status", (_event, raw: unknown) => {
    try {
      const { scanId } = validate(scanIdSchema, raw);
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
      const { scanId } = validate(scanIdSchema, raw);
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
      const { token } = validate(updateSetTokenSchema, raw);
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
      const input = validate(agentActivityLimitSchema, raw);
      return ok(agentActivityStore.listAgentActivity(input.limit ?? 60));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentUsage:summary", (_event, raw: unknown) => {
    try {
      const input = validate(metricsDaysSchema, raw);
      return ok(agentUsageStore.getAgentUsageSummary(input.days ?? 30));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentConversation:get", async (_event, raw: unknown) => {
    try {
      const input = validate(chatScopeSchema, raw);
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
      const input = validate(chatScopeSchema, raw);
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
      const input = validate(developerChatSchema, raw);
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
      const { patchId } = validate(developerPatchIdSchema, raw);
      const patch = developerAgent.getPendingDeveloperPatch(patchId);
      if (!patch) throw new Error("待审查补丁不存在或已过期");
      return ok(patch);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:discardPatch", (_event, raw: unknown) => {
    try {
      const { patchId } = validate(developerPatchIdSchema, raw);
      return ok({ discarded: developerAgent.discardDeveloperPatch(patchId) });
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:developerAgent:applyPatch", async (event, raw: unknown) => {
    try {
      const { patchId } = validate(developerPatchIdSchema, raw);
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
      const { command } = validate(developerCheckSchema, raw);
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
      const input = providerCreateSchema.parse(raw);
      return ok(providerService.createProvider(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:update", (_event, raw: unknown) => {
    try {
      const input = providerUpdateSchema.parse(raw);
      const { providerId, ...rest } = input;
      return ok(providerService.updateProvider(providerId, rest));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:delete", (_event, raw: unknown) => {
    try {
      const { providerId } = validate(providerIdOnlySchema, raw);
      providerService.deleteProvider(providerId);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:test", async (_event, raw: unknown) => {
    try {
      const { providerId } = validate(providerIdOnlySchema, raw);
      const result = await providerService.testProviderConnection(providerId);
      return ok(result);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:models", async (_event, raw: unknown) => {
    try {
      const { providerId, refresh } = validate(providerModelsSchema, raw);
      if (refresh === false) return ok({ stored: providerService.listProviderModels(providerId) });
      return ok(await providerService.refreshProviderModels(providerId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:addModel", (_event, raw: unknown) => {
    try {
      const input = validate(providerAddModelSchema, raw);
      return ok(providerService.addManualProviderModel(input.providerId, input.modelId, input.displayName));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:testModel", async (_event, raw: unknown) => {
    try {
      const input = validate(providerTestModelSchema, raw);
      return ok(await providerService.testProviderModel(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:tests", (_event, raw: unknown) => {
    try {
      const { providerId } = validate(providerIdOnlySchema, raw);
      return ok(providerService.listProviderTests(providerId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:setRole", (_event, raw: unknown) => {
    try {
      const input = validate(providerSetRoleSchema, raw);
      providerService.setProviderRole(input.role, input.providerId, input.model);
      return ok(null);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:providers:getRole", (_event, raw: unknown) => {
    try {
      const { role } = validate(providerGetRoleSchema, raw);
      return ok(providerService.getRoleStatus(role));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:analyze", async (_event, raw: unknown) => {
    try {
      const input = validate(aiAnalyzeSchema, raw);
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
      const input = validate(aiRequestPreviewSchema, raw);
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
      const input = validate(portfolioKnowledgeSearchSchema, raw);
      return ok(portfolioKnowledgeSearch.searchPortfolioKnowledge(input.query, input.limit));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:portfolioChat", async (_event, raw: unknown) => {
    try {
      const input = validate(portfolioChatSchema, raw);
      const result = await replyToPortfolioAgent(input);
      agentConversationStore.appendAgentConversationTurn("production_portfolio", "portfolio", input.message, result.reply);
      return ok(result);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentChat", async (_event, raw: unknown) => {
    try {
      const input = validate(agentChatSchema, raw);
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
      const input = validate(agentRunStartSchema, raw);
      return ok(agentRuntime.startAgentRun(input));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentRunGet", (_event, raw: unknown) => {
    try {
      const { runId } = validate(agentRunIdSchema, raw);
      const run = agentRuntime.getAgentRun(runId);
      if (!run) throw new Error("Agent 任务不存在或已过期");
      return ok(run);
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentRunList", (_event, raw: unknown) => {
    try {
      const { projectId } = validate(agentRunListSchema, raw);
      return ok(agentRuntime.listAgentRuns(projectId));
    } catch (err) { return fail(err); }
  });
  ipcMain.handle("muxi:ai:agentRunListAll", () => {
    try { return ok(agentRuntime.listAllAgentRuns()); } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:ai:agentRunCancel", (_event, raw: unknown) => {
    try {
      const { runId } = validate(agentRunIdSchema, raw);
      return ok(agentRuntime.cancelAgentRun(runId));
    } catch (err) { return fail(err); }
  });

  // 写入台账与撤销：只对 Agent 真实写入过本机数据的任务开放，且撤销需要显式确认。
  ipcMain.handle("muxi:agentAction:list", (_event, raw: unknown) => {
    try {
      const input = validate(agentActionListSchema, raw);
      if (!projectService.getProjectById(input.projectId)) throw new Error("项目不存在");
      return ok(agentActionJournal.listAgentActions(input.projectId, input.limit ?? 10));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentAction:planUndo", (_event, raw: unknown) => {
    try {
      const { actionId } = validate(actionIdSchema, raw);
      return ok(agentActionJournal.planAgentUndo(actionId));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentAction:applyUndo", (_event, raw: unknown) => {
    try {
      const input = validate(agentActionUndoSchema, raw);
      return ok(agentActionJournal.applyAgentUndo(input.actionId, input.confirm));
    } catch (err) { return fail(err); }
  });

  ipcMain.handle("muxi:agentMetrics:summary", (_event, raw: unknown) => {
    try {
      const input = validate(metricsDaysSchema, raw);
      return ok(getAgentToolMetrics(input.days ?? 30));
    } catch (err) { return fail(err); }
  });

  // 领域化拆分的 IPC 注册模块（均在 withTrustedSender 保护域内执行）。
  const helpers = { ok, fail, validate };
  registerProductionIpc(helpers);
  registerPlanningExportIpc(helpers);
}

