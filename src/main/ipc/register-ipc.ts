import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from "electron";
import fs from "node:fs";
import {
  type BackgroundJobDto,
  batchExportCompletedJobsSchema,
  clearAppCachesSchema,
  clearPublishedFingerprintsSchema,
  clipRowActionSchema,
  clipWaveformSchema,
  downloadUpdateSchema,
  encryptedBackupSchema,
  type EnvInstallProgressDto,
  exportDeliveryBundleSchema,
  exportDraftInputSchema,
  exportMp4InputSchema,
  exportPublishKitSchema,
  fetchAiModelsSchema,
  fetchProviderModelsSchema,
  generateMashupPlanSchema,
  generatePlanInputSchema,
  importAnalyticsCsvSchema,
  importLocalMagpieSchema,
  importProvidersPayloadSchema,
  installEnvComponentsSchema,
  IPC_CHANNELS,
  inspectInputsSchema,
  inspectMashupSourcesSchema,
  jobIdSchema,
  nudgeClipInputSchema,
  pickDirectorySchema,
  pickFileSchema,
  previewClipAudioSchema,
  previewClipFrameSchema,
  previewMashupAudioSchema,
  previewOverlaySchema,
  previewSeriesVideoSchema,
  type ProgressEventDto,
  rerunMashupAiSchema,
  rerunSeriesAiSchema,
  saveAiRoutingSchema,
  saveAssetBankEntrySchema,
  saveSettingsSchema,
  setWindowThemeSchema,
  synthesizeHookVoiceoverSchema,
  testProviderModelSchema,
  updateClipRowSchema,
  type UpdateDownloadProgressDto,
  updateMashupClipSchema,
  updateMashupSourceBoundarySchema,
  upsertAiProviderSchema,
  windowControlSchema,
} from "../../shared/duanju-ipc";
import {
  deleteAiProvider,
  detectLocalMagpieConfig,
  exportProvidersRedactedJson,
  fetchModelsForProvider,
  getAiProviderRegistry,
  importFromLocalMagpie,
  importProvidersFromPayload,
  saveAiRouting,
  testProviderModelConnection,
  upsertAiProvider,
} from "../duanju/ai-provider-registry";
import {
  cancelActiveDuanjuTask,
  closeJianyingApp,
  createDemoDrama,
  deleteSessionClipRow,
  exportAppDiagnostics,
  exportSessionAuditBundle,
  exportSessionToJianyingDraft,
  exportSessionToMp4,
  fetchAiModelList,
  generateCutPlanSession,
  getEnvironmentStatus,
  getSessionRunLedger,
  launchJianyingApp,
  nudgeSessionClipSentence,
  previewSessionClipAudio,
  previewSessionClipFrame,
  previewSessionClipVideo,
  previewTemplateOverlay,
  refreshJianyingAppStatus,
  refreshSessionClipThumbnails,
  rerunSeriesAiReview,
  scanSeriesBatchRoot,
  spawnSessionClipVariant,
  swapSessionClipEnding,
  testAiProviderConnection,
  updateSessionClipRow,
} from "../duanju/cut-series";
import { sharedJobManager } from "../duanju/job-manager";
import { inspectMashupSourcesQuick, scanMashupBatchRoot } from "../duanju/mashup-analyzer";
import {
  batchExportCompletedSessions,
  exportMashupSessionToJianyingDraft,
  exportMashupSessionToMp4,
  generateMashupPlanSession,
  previewMashupClipAudio,
  previewMashupClipVideo,
  removeAssetBankEntry,
  rerunMashupAiReview,
  saveNewAssetBankEntry,
  updateMashupClip,
  updateMashupSourceBoundary,
} from "../duanju/mashup-series";
import { inspectDramaInputs } from "../duanju/timeline-probe";
import { exportPublishKit } from "../duanju/publish-kit";
import { importAnalyticsPerformance } from "../duanju/analytics-flywheel";
import { generateAndAttachMashupVoiceover } from "../duanju/tts-hook-synthesizer";
import { extractClipWaveformWindow } from "../duanju/waveform-extractor";
import {
  auditRuntimeEnvironment,
  installRuntimeEnvironment,
  OFFICIAL_JIANYING_URL,
} from "../media/env-bootstrap";
import { detectHardwareH264Encoder } from "../media/ffmpeg";
import { applyCustomProxyToElectronSession } from "../net/system-fetch";
import {
  clearAppCaches,
  clearHookPerformanceGenes,
  clearPublishedFingerprints,
  deleteJobHistory,
  getAppSettings,
  getStorageHealth,
  listAssetBankEntries,
  listHookPerformanceGenes,
  listJobHistory,
  listPublishedFingerprints,
  listRecentPlanSessions,
  loadMashupSession,
  loadPlanSession,
  saveAppSettings,
  upsertJobHistory,
} from "../storage/app-store";
import { exportEncryptedBackup, importEncryptedBackup } from "../storage/config-backup";
import {
  checkForGitHubUpdates,
  downloadAndLaunchGitHubUpdate,
  GITHUB_RELEASES_URL,
  isAllowedGitHubReleasePageUrl,
} from "../updater/github-updater";
import { assertTrustedIpcSender } from "./trusted-sender";

function broadcastProgress(event: ProgressEventDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.progressEvent, event);
    }
  }
}

function broadcastJobs(jobs: BackgroundJobDto[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.jobUpdateEvent, jobs);
    }
  }
}

function broadcastEnvInstallProgress(event: EnvInstallProgressDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.envInstallProgressEvent, event);
    }
  }
}

function broadcastUpdateDownloadProgress(event: UpdateDownloadProgressDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.updateDownloadProgressEvent, event);
    }
  }
}

function handleTrusted<T>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, rawArg: unknown) => Promise<T> | T,
): void {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, rawArg) => {
    assertTrustedIpcSender(event);
    return handler(event, rawArg);
  });
}

export function registerIpcHandlers(): void {
  sharedJobManager.setCallbacks({
    onJobListChanged: broadcastJobs,
    onProgress: broadcastProgress,
    onJobTerminal: upsertJobHistory,
    onJobDismissed: deleteJobHistory,
  });
  const bootSettings = getAppSettings();
  sharedJobManager.setLimits(bootSettings.maxConcurrentAiJobs, bootSettings.maxConcurrentMediaJobs);
  try {
    sharedJobManager.hydrateFromStore(listJobHistory(30));
  } catch {
    // ignore job history hydration errors on first boot
  }

  handleTrusted(IPC_CHANNELS.getEnvironment, async () => {
    const base = getEnvironmentStatus(app.getVersion());
    const settings = getAppSettings();
    const hw = base.ffmpegAvailable
      ? await detectHardwareH264Encoder(settings.enableHardwareAccel !== false)
      : { encoder: "libx264", label: "CPU 软编 (libx264)" };
    return {
      ...base,
      hardwareEncoder: hw.encoder,
      hardwareEncoderLabel: hw.label,
    };
  });

  handleTrusted(IPC_CHANNELS.auditRuntimeEnv, async () => {
    return auditRuntimeEnvironment();
  });

  handleTrusted(IPC_CHANNELS.installRuntimeEnv, async (_event, rawArg) => {
    const parsed = installEnvComponentsSchema.parse(rawArg);
    return installRuntimeEnvironment({
      components: parsed?.components,
      onProgress: broadcastEnvInstallProgress,
    });
  });

  handleTrusted(IPC_CHANNELS.openJianyingDownload, async () => {
    await shell.openExternal(OFFICIAL_JIANYING_URL);
    return { ok: true };
  });

  handleTrusted(IPC_CHANNELS.getStorageHealth, () => {
    return getStorageHealth();
  });

  handleTrusted(IPC_CHANNELS.clearAppCaches, (_event, rawArg) => {
    const scope = clearAppCachesSchema.parse(rawArg);
    return clearAppCaches(scope);
  });

  handleTrusted(IPC_CHANNELS.pickDirectory, async (event, rawArg) => {
    const opts = pickDirectorySchema.parse(rawArg) ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    const dialogOpts: Electron.OpenDialogOptions = {
      title: opts.title || "选择文件夹",
      defaultPath: opts.defaultPath && fs.existsSync(opts.defaultPath) ? opts.defaultPath : undefined,
      properties: ["openDirectory", "createDirectory"],
    };
    const res = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  handleTrusted(IPC_CHANNELS.pickFile, async (event, rawArg) => {
    const opts = pickFileSchema.parse(rawArg) ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    const dialogOpts: Electron.OpenDialogOptions = {
      title: opts.title || "选择文件",
      properties: ["openFile"],
      filters: opts.extensions?.length
        ? [{ name: "支持的文件", extensions: opts.extensions }]
        : undefined,
    };
    const res = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  handleTrusted(IPC_CHANNELS.openPath, async (_event, rawArg) => {
    const targetPath = String(rawArg ?? "").trim();
    if (!targetPath || !fs.existsSync(targetPath)) {
      return { ok: false, error: "路径不存在" };
    }
    const err = await shell.openPath(targetPath);
    return err ? { ok: false, error: err } : { ok: true };
  });

  handleTrusted(IPC_CHANNELS.createSampleDrama, async (_event, rawArg) => {
    const targetDir = typeof rawArg === "string" && rawArg.trim() ? rawArg.trim() : undefined;
    return createDemoDrama(targetDir);
  });

  handleTrusted(IPC_CHANNELS.inspectInputs, async (_event, rawArg) => {
    const parsed = inspectInputsSchema.parse(rawArg);
    return inspectDramaInputs(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewOverlay, async (_event, rawArg) => {
    const parsed = previewOverlaySchema.parse(rawArg);
    return previewTemplateOverlay(parsed);
  });

  handleTrusted(IPC_CHANNELS.generatePlan, async (_event, rawArg) => {
    const parsed = generatePlanInputSchema.parse(rawArg);
    return generateCutPlanSession(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.rerunSeriesAi, async (_event, rawArg) => {
    const parsed = rerunSeriesAiSchema.parse(rawArg);
    return rerunSeriesAiReview(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.nudgeClipSentence, async (_event, rawArg) => {
    const parsed = nudgeClipInputSchema.parse(rawArg);
    nudgeSessionClipSentence(parsed);
    return refreshSessionClipThumbnails(parsed.sessionId, parsed.clipNo);
  });

  handleTrusted(IPC_CHANNELS.updateClipRow, async (_event, rawArg) => {
    const parsed = updateClipRowSchema.parse(rawArg);
    updateSessionClipRow(parsed);
    if (
      parsed.startAbsSec !== undefined ||
      parsed.endAbsSec !== undefined ||
      parsed.startAnchorId !== undefined ||
      parsed.endAnchorId !== undefined
    ) {
      return refreshSessionClipThumbnails(parsed.sessionId, parsed.clipNo);
    }
    return loadPlanSession(parsed.sessionId)!;
  });

  handleTrusted(IPC_CHANNELS.spawnClipVariant, async (_event, rawArg) => {
    const parsed = clipRowActionSchema.parse(rawArg);
    return spawnSessionClipVariant(parsed);
  });

  handleTrusted(IPC_CHANNELS.swapClipEnding, async (_event, rawArg) => {
    const parsed = clipRowActionSchema.parse(rawArg);
    return swapSessionClipEnding(parsed);
  });

  handleTrusted(IPC_CHANNELS.deleteClipRow, (_event, rawArg) => {
    const parsed = clipRowActionSchema.parse(rawArg);
    return deleteSessionClipRow(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewClipAudio, async (_event, rawArg) => {
    const parsed = previewClipAudioSchema.parse(rawArg);
    return previewSessionClipAudio(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewClipFrame, async (_event, rawArg) => {
    const parsed = previewClipFrameSchema.parse(rawArg);
    return previewSessionClipFrame(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewClipVideo, async (_event, rawArg) => {
    const parsed = previewSeriesVideoSchema.parse(rawArg);
    return previewSessionClipVideo(parsed);
  });

  handleTrusted(IPC_CHANNELS.scanSeriesBatchRoot, (_event, rawArg) => {
    const rootDir = String(rawArg ?? "").trim();
    return rootDir ? scanSeriesBatchRoot(rootDir) : [];
  });

  handleTrusted(IPC_CHANNELS.exportPublishKit, async (_event, rawArg) => {
    const parsed = exportPublishKitSchema.parse(rawArg);
    return exportPublishKit(parsed);
  });

  handleTrusted(IPC_CHANNELS.exportEncryptedBackup, async (event, rawArg) => {
    const parsed = encryptedBackupSchema.parse(rawArg);
    let targetPath = parsed.filePath;
    if (targetPath === "__PICK__") {
      const win = BrowserWindow.fromWebContents(event.sender);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const opts: Electron.SaveDialogOptions = {
        title: "导出 MUXI 加密换机迁移包",
        defaultPath: `MUXI-Backup-${stamp}.muxi-backup`,
        filters: [{ name: "MUXI 加密迁移包", extensions: ["muxi-backup"] }],
      };
      const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) {
        throw new Error("已取消导出迁移包");
      }
      targetPath = res.filePath;
    }
    return exportEncryptedBackup({ passphrase: parsed.passphrase, filePath: targetPath });
  });

  handleTrusted(IPC_CHANNELS.importEncryptedBackup, async (event, rawArg) => {
    const parsed = encryptedBackupSchema.parse(rawArg);
    let targetPath = parsed.filePath;
    if (targetPath === "__PICK__") {
      const win = BrowserWindow.fromWebContents(event.sender);
      const opts: Electron.OpenDialogOptions = {
        title: "选择 MUXI 加密换机迁移包 (.muxi-backup)",
        properties: ["openFile"],
        filters: [{ name: "MUXI 加密迁移包", extensions: ["muxi-backup"] }],
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled || res.filePaths.length === 0) {
        throw new Error("已取消导入迁移包");
      }
      targetPath = res.filePaths[0];
    }
    return importEncryptedBackup({ passphrase: parsed.passphrase, filePath: targetPath });
  });

  handleTrusted(IPC_CHANNELS.getFingerprintStats, (_event, rawArg) => {
    const title = String(rawArg ?? "").trim();
    return { count: title ? listPublishedFingerprints(title).length : 0 };
  });

  handleTrusted(IPC_CHANNELS.clearPublishedFingerprints, (_event, rawArg) => {
    const parsed = clearPublishedFingerprintsSchema.parse(rawArg);
    return { cleared: clearPublishedFingerprints(parsed.dramaTitle, parsed.workflowKind) };
  });

  handleTrusted(IPC_CHANNELS.getClipWaveform, async (_event, rawArg) => {
    const parsed = clipWaveformSchema.parse(rawArg);
    return extractClipWaveformWindow(parsed);
  });

  handleTrusted(IPC_CHANNELS.importAnalyticsCsv, async (event, rawArg) => {
    const parsed = importAnalyticsCsvSchema.parse(rawArg ?? {});
    let filePath = parsed.filePath;
    if (filePath === "__PICK__") {
      const win = BrowserWindow.fromWebContents(event.sender);
      const opts: Electron.OpenDialogOptions = {
        title: "选择抖音/快手/千川投流复盘报表 (.csv / .tsv)",
        properties: ["openFile"],
        filters: [{ name: "数据报表", extensions: ["csv", "tsv", "txt"] }],
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled || res.filePaths.length === 0) {
        throw new Error("已取消导入报表");
      }
      filePath = res.filePaths[0];
    }
    return importAnalyticsPerformance({ csvText: parsed.csvText, filePath });
  });

  handleTrusted(IPC_CHANNELS.listHookGenes, (_event, rawArg) => {
    const lim = typeof rawArg === "number" && Number.isFinite(rawArg) ? Math.max(1, Math.min(200, Math.round(rawArg))) : 50;
    return listHookPerformanceGenes(lim);
  });

  handleTrusted(IPC_CHANNELS.clearHookGenes, () => {
    return { cleared: clearHookPerformanceGenes() };
  });

  handleTrusted(IPC_CHANNELS.synthesizeHookVoiceover, async (_event, rawArg) => {
    const parsed = synthesizeHookVoiceoverSchema.parse(rawArg);
    return generateAndAttachMashupVoiceover(parsed);
  });

  handleTrusted(IPC_CHANNELS.checkForUpdates, async () => {
    return checkForGitHubUpdates(app.getVersion());
  });

  handleTrusted(IPC_CHANNELS.downloadUpdate, async (_event, rawArg) => {
    const parsed = downloadUpdateSchema.parse(rawArg);
    return downloadAndLaunchGitHubUpdate({
      downloadUrl: parsed.downloadUrl,
      fileName: parsed.fileName,
      expectedSha256: parsed.expectedSha256 ?? null,
      onProgress: broadcastUpdateDownloadProgress,
      launchFile: (filePath) => shell.openPath(filePath),
    });
  });

  handleTrusted(IPC_CHANNELS.openReleasePage, async (_event, rawArg) => {
    const candidate = typeof rawArg === "string" && rawArg.trim() ? rawArg.trim() : GITHUB_RELEASES_URL;
    const safeUrl = isAllowedGitHubReleasePageUrl(candidate) ? candidate : GITHUB_RELEASES_URL;
    await shell.openExternal(safeUrl);
    return { ok: true };
  });

  handleTrusted(IPC_CHANNELS.exportJianyingDraft, async (_event, rawArg) => {
    const parsed = exportDraftInputSchema.parse(rawArg);
    return exportSessionToJianyingDraft(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.exportMp4Clips, async (_event, rawArg) => {
    const parsed = exportMp4InputSchema.parse(rawArg);
    return exportSessionToMp4(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.cancelActiveTask, () => {
    return { cancelled: cancelActiveDuanjuTask() };
  });

  handleTrusted(IPC_CHANNELS.getSettings, () => {
    return getAppSettings();
  });

  handleTrusted(IPC_CHANNELS.saveSettings, (_event, rawArg) => {
    const parsed = saveSettingsSchema.parse(rawArg);
    const saved = saveAppSettings(parsed);
    sharedJobManager.setLimits(saved.maxConcurrentAiJobs, saved.maxConcurrentMediaJobs);
    if (parsed.httpProxyUrl !== undefined) {
      void applyCustomProxyToElectronSession(saved.httpProxyUrl);
    }
    return saved;
  });

  handleTrusted(IPC_CHANNELS.testAiConnection, async () => {
    return testAiProviderConnection();
  });

  handleTrusted(IPC_CHANNELS.fetchAiModels, async (_event, rawArg) => {
    const parsed = rawArg ? fetchAiModelsSchema.parse(rawArg) : undefined;
    return fetchAiModelList(parsed);
  });

  handleTrusted(IPC_CHANNELS.exportDiagnostics, (_event, rawArg) => {
    const targetDir = typeof rawArg === "string" && rawArg.trim() ? rawArg.trim() : undefined;
    return exportAppDiagnostics(targetDir, app.getVersion());
  });

  handleTrusted(IPC_CHANNELS.refreshJianyingStatus, () => {
    return refreshJianyingAppStatus();
  });

  handleTrusted(IPC_CHANNELS.closeJianying, async () => {
    return closeJianyingApp();
  });

  handleTrusted(IPC_CHANNELS.launchJianying, () => {
    return launchJianyingApp();
  });

  handleTrusted(IPC_CHANNELS.listRecentSessions, () => {
    return listRecentPlanSessions();
  });

  handleTrusted(IPC_CHANNELS.loadSession, (_event, rawArg) => {
    const sessionId = String(rawArg ?? "").trim();
    return sessionId ? loadPlanSession(sessionId) : null;
  });

  handleTrusted(IPC_CHANNELS.getRunLedger, (_event, rawArg) => {
    const sessionId = String(rawArg ?? "").trim();
    return sessionId ? getSessionRunLedger(sessionId) : null;
  });

  handleTrusted(IPC_CHANNELS.exportDeliveryBundle, async (_event, rawArg) => {
    const parsed = exportDeliveryBundleSchema.parse(rawArg);
    return exportSessionAuditBundle(parsed);
  });

  handleTrusted(IPC_CHANNELS.enqueuePlanJob, (_event, rawArg) => {
    const parsed = generatePlanInputSchema.parse(rawArg);
    return sharedJobManager.enqueuePlanJob(parsed, ({ jobId, input, signal, aiPool, mediaPool, onProgress }) =>
      generateCutPlanSession(input, onProgress, { jobId, signal, aiPool, mediaPool }),
    );
  });

  handleTrusted(IPC_CHANNELS.enqueueExportMp4Job, (_event, rawArg) => {
    const parsed = exportMp4InputSchema.parse(rawArg);
    const ses = loadPlanSession(parsed.sessionId);
    const dramaTitle = ses?.dramaTitle || "成片导出";
    return sharedJobManager.enqueueExportMp4Job(
      parsed,
      dramaTitle,
      parsed.outputDir,
      ({ jobId, input, signal, mediaPool, onProgress }) =>
        exportSessionToMp4(input, onProgress, { jobId, signal, mediaPool }),
    );
  });

  handleTrusted(IPC_CHANNELS.listJobs, () => {
    return sharedJobManager.listJobs();
  });

  handleTrusted(IPC_CHANNELS.cancelJob, (_event, rawArg) => {
    const { jobId } = jobIdSchema.parse(rawArg);
    return { cancelled: sharedJobManager.cancelJob(jobId) };
  });

  handleTrusted(IPC_CHANNELS.dismissJob, (_event, rawArg) => {
    const { jobId } = jobIdSchema.parse(rawArg);
    return { dismissed: sharedJobManager.dismissJob(jobId) };
  });

  // v0.6 Magpie-style AI Provider Registry handlers
  handleTrusted(IPC_CHANNELS.getAiProviderRegistry, () => getAiProviderRegistry());

  handleTrusted(IPC_CHANNELS.saveAiProvider, (_event, rawArg) => {
    const parsed = upsertAiProviderSchema.parse(rawArg);
    return upsertAiProvider(parsed);
  });

  handleTrusted(IPC_CHANNELS.deleteAiProvider, (_event, rawArg) => {
    const providerId = String(rawArg ?? "").trim();
    return deleteAiProvider(providerId);
  });

  handleTrusted(IPC_CHANNELS.saveAiRouting, (_event, rawArg) => {
    const parsed = saveAiRoutingSchema.parse(rawArg);
    return saveAiRouting(parsed);
  });

  handleTrusted(IPC_CHANNELS.testAiProviderModel, async (_event, rawArg) => {
    const parsed = testProviderModelSchema.parse(rawArg);
    return testProviderModelConnection(parsed);
  });

  handleTrusted(IPC_CHANNELS.fetchProviderModels, async (_event, rawArg) => {
    const parsed = fetchProviderModelsSchema.parse(rawArg ?? {});
    return fetchModelsForProvider(parsed);
  });

  handleTrusted(IPC_CHANNELS.detectLocalMagpie, () => detectLocalMagpieConfig());

  handleTrusted(IPC_CHANNELS.importLocalMagpie, (_event, rawArg) => {
    const parsed = importLocalMagpieSchema.parse(rawArg);
    return importFromLocalMagpie(parsed.providerIds, parsed.configPath);
  });

  handleTrusted(IPC_CHANNELS.importProvidersPayload, (_event, rawArg) => {
    const parsed = importProvidersPayloadSchema.parse(rawArg);
    return importProvidersFromPayload(parsed.payload);
  });

  handleTrusted(IPC_CHANNELS.exportProvidersJson, () => exportProvidersRedactedJson());

  // v0.6 Multi-Source Mashup Remixer handlers
  handleTrusted(IPC_CHANNELS.inspectMashupSources, async (_event, rawArg) => {
    const parsed = inspectMashupSourcesSchema.parse(rawArg);
    return inspectMashupSourcesQuick(parsed);
  });

  handleTrusted(IPC_CHANNELS.scanMashupBatchRoot, (_event, rawArg) => {
    const rootDir = String(rawArg ?? "").trim();
    return rootDir ? scanMashupBatchRoot(rootDir) : [];
  });

  handleTrusted(IPC_CHANNELS.generateMashupPlan, async (_event, rawArg) => {
    const parsed = generateMashupPlanSchema.parse(rawArg);
    return generateMashupPlanSession(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.enqueueMashupPlanJob, (_event, rawArg) => {
    const parsed = generateMashupPlanSchema.parse(rawArg);
    return sharedJobManager.enqueueMashupPlanJob(
      parsed,
      ({ jobId, input, signal, aiPool, mediaPool, onProgress }) =>
        generateMashupPlanSession(input, onProgress, { jobId, signal, aiPool, mediaPool }),
    );
  });

  handleTrusted(IPC_CHANNELS.rerunMashupAi, async (_event, rawArg) => {
    const parsed = rerunMashupAiSchema.parse(rawArg);
    return rerunMashupAiReview(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.updateMashupSourceBoundary, (_event, rawArg) => {
    const parsed = updateMashupSourceBoundarySchema.parse(rawArg);
    return updateMashupSourceBoundary(parsed);
  });

  handleTrusted(IPC_CHANNELS.updateMashupClip, (_event, rawArg) => {
    const parsed = updateMashupClipSchema.parse(rawArg);
    return updateMashupClip(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewMashupAudio, async (_event, rawArg) => {
    const parsed = previewMashupAudioSchema.parse(rawArg);
    return previewMashupClipAudio(parsed);
  });

  handleTrusted(IPC_CHANNELS.previewMashupVideo, async (_event, rawArg) => {
    const parsed = previewMashupAudioSchema.parse(rawArg);
    return previewMashupClipVideo(parsed);
  });

  handleTrusted(IPC_CHANNELS.batchExportCompletedJobs, async (_event, rawArg) => {
    const parsed = batchExportCompletedJobsSchema.parse(rawArg);
    return batchExportCompletedSessions(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.exportMashupJianyingDraft, async (_event, rawArg) => {
    const parsed = exportDraftInputSchema.parse(rawArg);
    return exportMashupSessionToJianyingDraft(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.exportMashupMp4, async (_event, rawArg) => {
    const parsed = exportMp4InputSchema.parse(rawArg);
    return exportMashupSessionToMp4(parsed, broadcastProgress);
  });

  handleTrusted(IPC_CHANNELS.enqueueMashupMp4Job, (_event, rawArg) => {
    const parsed = exportMp4InputSchema.parse(rawArg);
    const ses = loadMashupSession(parsed.sessionId);
    const dramaTitle = ses?.dramaTitle || "混剪导出";
    return sharedJobManager.enqueueMashupMp4Job(
      parsed,
      dramaTitle,
      parsed.outputDir,
      ({ jobId, input, signal, mediaPool, onProgress }) =>
        exportMashupSessionToMp4(input, onProgress, { jobId, signal, mediaPool }),
    );
  });

  handleTrusted(IPC_CHANNELS.loadMashupSession, (_event, rawArg) => {
    const sessionId = String(rawArg ?? "").trim();
    return sessionId ? loadMashupSession(sessionId) : null;
  });

  handleTrusted(IPC_CHANNELS.listAssetBank, () => listAssetBankEntries());

  handleTrusted(IPC_CHANNELS.saveAssetBankEntry, async (_event, rawArg) => {
    const parsed = saveAssetBankEntrySchema.parse(rawArg);
    return saveNewAssetBankEntry(parsed);
  });

  handleTrusted(IPC_CHANNELS.deleteAssetBankEntry, (_event, rawArg) => {
    const id = String(rawArg ?? "").trim();
    return removeAssetBankEntry(id);
  });

  handleTrusted(IPC_CHANNELS.setWindowTheme, (event, rawArg) => {
    const theme = setWindowThemeSchema.catch("light").parse(rawArg);
    nativeTheme.themeSource = theme === "dark" ? "dark" : "light";
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      if (typeof win.setTitleBarOverlay === "function") {
        try {
          win.setTitleBarOverlay({
            color: "#00000000",
            symbolColor: theme === "dark" ? "#F5F5F7" : "#1D1D1F",
            height: 56,
          });
        } catch {
          // frameless transparent window has custom controls
        }
      }
    }
  });

  handleTrusted(IPC_CHANNELS.windowControl, (event, rawArg) => {
    const action = windowControlSchema.parse(rawArg);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { maximized: false };
    if (action === "minimize") {
      win.minimize();
    } else if (action === "toggleMaximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === "close") {
      win.close();
    }
    return { maximized: win.isMaximized() };
  });
}
