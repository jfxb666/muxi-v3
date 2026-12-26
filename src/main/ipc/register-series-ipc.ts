import { BrowserWindow, dialog } from "electron";
import {
  batchExportCompletedJobsSchema,
  clearPublishedFingerprintsSchema,
  clipRowActionSchema,
  clipWaveformSchema,
  exportDeliveryBundleSchema,
  exportDraftInputSchema,
  exportMp4InputSchema,
  exportPublishKitSchema,
  generatePlanInputSchema,
  importAnalyticsCsvSchema,
  inspectInputsSchema,
  IPC_CHANNELS,
  jobIdSchema,
  nudgeClipInputSchema,
  previewClipAudioSchema,
  previewClipFrameSchema,
  previewOverlaySchema,
  previewSeriesVideoSchema,
  rerunSeriesAiSchema,
  updateClipRowSchema,
} from "../../shared/duanju-ipc";
import {
  exportAnalyticsTemplateCsv,
  importAnalyticsPerformance,
  invalidateHookGeneCache,
  seedHookGenesFromLocalHistory,
} from "../duanju/analytics-flywheel";
import {
  cancelActiveDuanjuTask,
  closeJianyingApp,
  createDemoDrama,
  deleteSessionClipRow,
  exportSessionAuditBundle,
  exportSessionToJianyingDraft,
  exportSessionToMp4,
  generateCutPlanSession,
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
  updateSessionClipRow,
} from "../duanju/cut-series";
import { sharedJobManager } from "../duanju/job-manager";
import { batchExportCompletedSessions } from "../duanju/mashup-series";
import { exportPublishKit } from "../duanju/publish-kit";
import { inspectDramaInputs } from "../duanju/timeline-probe";
import { extractClipWaveformWindow } from "../duanju/waveform-extractor";
import {
  clearHookPerformanceGenes,
  clearPublishedFingerprints,
  listHookPerformanceGenes,
  listPublishedFingerprints,
  listRecentPlanSessions,
  loadPlanSession,
} from "../storage/app-store";
import { broadcastProgress, handleTrusted } from "./ipc-helpers";

/** 短剧切片、运行账本、任务队列、波形、投流飞轮与剪映进程 IPC 注册器 */
export function registerSeriesIpcHandlers(): void {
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

  handleTrusted(IPC_CHANNELS.seedHookGenes, () => {
    return seedHookGenesFromLocalHistory();
  });

  handleTrusted(IPC_CHANNELS.exportAnalyticsTemplate, async (event, rawArg) => {
    let targetPath = typeof rawArg === "string" && rawArg.trim() ? rawArg.trim() : undefined;
    if (targetPath === "__PICK__") {
      const win = BrowserWindow.fromWebContents(event.sender);
      const stamp = new Date().toISOString().slice(5, 10).replace("-", "");
      const opts: Electron.SaveDialogOptions = {
        title: "保存 MUXI 投流复盘回填模板 CSV（含追踪码）",
        defaultPath: `MUXI-投流复盘回填模板-${stamp}.csv`,
        filters: [{ name: "CSV 表格", extensions: ["csv"] }],
      };
      const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) {
        throw new Error("已取消导出模板");
      }
      targetPath = res.filePath;
    }
    return exportAnalyticsTemplateCsv(targetPath);
  });

  handleTrusted(IPC_CHANNELS.listHookGenes, (_event, rawArg) => {
    const lim =
      typeof rawArg === "number" && Number.isFinite(rawArg)
        ? Math.max(1, Math.min(200, Math.round(rawArg)))
        : 50;
    return listHookPerformanceGenes(lim);
  });

  handleTrusted(IPC_CHANNELS.clearHookGenes, () => {
    invalidateHookGeneCache();
    return { cleared: clearHookPerformanceGenes() };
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

  handleTrusted(IPC_CHANNELS.batchExportCompletedJobs, async (_event, rawArg) => {
    const parsed = batchExportCompletedJobsSchema.parse(rawArg);
    return batchExportCompletedSessions(parsed, broadcastProgress);
  });
}
