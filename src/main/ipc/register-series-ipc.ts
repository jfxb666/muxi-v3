import { BrowserWindow, dialog } from "electron";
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
  getClipTranscriptWindow,
  getSessionRunLedger,
  jumpClipBoundaryToAnchor,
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
  updateSessionAnchorText,
  updateSessionClipRow,
  updateSessionPackaging,
} from "../duanju/cut-series";
import { batchExportCompletedSessions, exportMashupAuditBundle } from "../duanju/mashup-series";
import { exportPublishKit } from "../duanju/publish-kit";
import { inspectDramaInputs } from "../duanju/timeline-probe";
import { extractClipWaveformWindow } from "../duanju/waveform-extractor";
import {
  clearHookPerformanceGenes,
  clearPublishedFingerprints,
  getAppStoreDb,
  listHookPerformanceGenes,
  listPublishedFingerprints,
  listRecentPlanSessions,
  loadPlanSession,
} from "../storage/app-store";
import { broadcastProgress, handleTrusted } from "./ipc-helpers";

/** 短剧切片、运行账本、波形、投流飞轮与剪映进程 IPC 注册器 */
export function registerSeriesIpcHandlers(): void {
  handleTrusted("createSampleDrama", async (_event, input) => {
    const targetDir = input || undefined;
    return createDemoDrama(targetDir);
  });

  handleTrusted("inspectInputs", async (_event, parsed) => {
    return inspectDramaInputs(parsed);
  });

  handleTrusted("previewOverlay", async (_event, parsed) => {
    return previewTemplateOverlay(parsed);
  });

  handleTrusted("generatePlan", async (_event, parsed) => {
    return generateCutPlanSession(parsed, broadcastProgress);
  });

  handleTrusted("rerunSeriesAi", async (_event, parsed) => {
    return rerunSeriesAiReview(parsed, broadcastProgress);
  });

  handleTrusted("nudgeClipSentence", async (_event, parsed) => {
    nudgeSessionClipSentence(parsed);
    return refreshSessionClipThumbnails(parsed.sessionId, parsed.clipNo);
  });

  handleTrusted("getClipTranscriptWindow", (_event, parsed) => getClipTranscriptWindow(parsed));
  handleTrusted("updateAnchorText", (_event, parsed) => updateSessionAnchorText(parsed));
  handleTrusted("jumpClipToAnchor", (_event, parsed) => jumpClipBoundaryToAnchor(parsed));
  handleTrusted("updateSeriesPackaging", (_event, parsed) => updateSessionPackaging(parsed));

  handleTrusted("updateClipRow", async (_event, parsed) => {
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

  handleTrusted("spawnClipVariant", async (_event, parsed) => {
    return spawnSessionClipVariant(parsed);
  });

  handleTrusted("swapClipEnding", async (_event, parsed) => {
    return swapSessionClipEnding(parsed);
  });

  handleTrusted("deleteClipRow", (_event, parsed) => {
    return deleteSessionClipRow(parsed);
  });

  handleTrusted("previewClipAudio", async (_event, parsed) => {
    return previewSessionClipAudio(parsed);
  });

  handleTrusted("previewClipFrame", async (_event, parsed) => {
    return previewSessionClipFrame(parsed);
  });

  handleTrusted("previewClipVideo", async (_event, parsed) => {
    return previewSessionClipVideo(parsed);
  });

  handleTrusted("scanSeriesBatchRoot", (_event, rootDir) => {
    return rootDir ? scanSeriesBatchRoot(rootDir) : [];
  });

  handleTrusted("exportPublishKit", async (_event, parsed) => {
    return exportPublishKit(parsed);
  });

  handleTrusted("getFingerprintStats", (_event, title) => {
    return { count: title ? listPublishedFingerprints(title).length : 0 };
  });

  handleTrusted("clearPublishedFingerprints", (_event, parsed) => {
    return { cleared: clearPublishedFingerprints(parsed.dramaTitle, parsed.workflowKind) };
  });

  handleTrusted("getClipWaveform", async (_event, parsed) => {
    return extractClipWaveformWindow(parsed);
  });

  handleTrusted("importAnalyticsCsv", async (event, parsed) => {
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

  handleTrusted("seedHookGenes", () => {
    return seedHookGenesFromLocalHistory();
  });

  handleTrusted("exportAnalyticsTemplate", async (event, input) => {
    let targetPath = input || undefined;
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

  handleTrusted("listHookGenes", (_event, input = 50) => {
    return listHookPerformanceGenes(Math.max(1, Math.min(200, Math.round(input))));
  });

  handleTrusted("clearHookGenes", () => {
    invalidateHookGeneCache();
    return { cleared: clearHookPerformanceGenes() };
  });

  handleTrusted("exportJianyingDraft", async (_event, parsed) => {
    return exportSessionToJianyingDraft(parsed, broadcastProgress);
  });

  handleTrusted("exportMp4Clips", async (_event, parsed) => {
    return exportSessionToMp4(parsed, broadcastProgress);
  });

  handleTrusted("cancelActiveTask", () => {
    return { cancelled: cancelActiveDuanjuTask() };
  });

  handleTrusted("refreshJianyingStatus", () => {
    return refreshJianyingAppStatus();
  });

  handleTrusted("closeJianying", async () => {
    return closeJianyingApp();
  });

  handleTrusted("launchJianying", () => {
    return launchJianyingApp();
  });

  handleTrusted("listRecentSessions", () => {
    return listRecentPlanSessions();
  });

  handleTrusted("loadSession", (_event, sessionId) => {
    return sessionId ? loadPlanSession(sessionId) : null;
  });

  handleTrusted("getRunLedger", (_event, sessionId) => {
    return sessionId ? getSessionRunLedger(sessionId) : null;
  });

  handleTrusted("exportDeliveryBundle", async (_event, parsed) => {
    const row = getAppStoreDb().prepare(
      "SELECT session_id FROM plan_sessions WHERE session_id = ? AND workflow_kind = 'mashup'",
    ).get(parsed.sessionId);
    if (row) return exportMashupAuditBundle(parsed);
    return exportSessionAuditBundle(parsed);
  });

  handleTrusted("batchExportCompletedJobs", async (_event, parsed) => {
    return batchExportCompletedSessions(parsed, broadcastProgress);
  });
}
