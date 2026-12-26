import { contextBridge, ipcRenderer, webUtils } from "electron";
import { IPC_CHANNELS } from "../shared/ipc-channels";
import type {
  BackgroundJobDto,
  DuanjuBridge,
  EnvInstallProgressDto,
  ProgressEventDto,
  UpdateDownloadProgressDto,
} from "../shared/duanju-ipc";

const bridge: DuanjuBridge = {
  getEnvironment: () => ipcRenderer.invoke(IPC_CHANNELS.getEnvironment),
  pickDirectory: (title, defaultPath) =>
    ipcRenderer.invoke(IPC_CHANNELS.pickDirectory, { title, defaultPath }),
  pickFile: (title, extensions) =>
    ipcRenderer.invoke(IPC_CHANNELS.pickFile, { title, extensions }),
  openPath: (targetPath) => ipcRenderer.invoke(IPC_CHANNELS.openPath, targetPath),
  createSampleDrama: (targetDir) => ipcRenderer.invoke(IPC_CHANNELS.createSampleDrama, targetDir),
  inspectInputs: (input) => ipcRenderer.invoke(IPC_CHANNELS.inspectInputs, input),
  previewOverlay: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewOverlay, input),
  generatePlan: (input) => ipcRenderer.invoke(IPC_CHANNELS.generatePlan, input),
  rerunSeriesAi: (input) => ipcRenderer.invoke(IPC_CHANNELS.rerunSeriesAi, input),
  nudgeClipSentence: (input) => ipcRenderer.invoke(IPC_CHANNELS.nudgeClipSentence, input),
  updateClipRow: (input) => ipcRenderer.invoke(IPC_CHANNELS.updateClipRow, input),
  spawnClipVariant: (input) => ipcRenderer.invoke(IPC_CHANNELS.spawnClipVariant, input),
  swapClipEnding: (input) => ipcRenderer.invoke(IPC_CHANNELS.swapClipEnding, input),
  deleteClipRow: (input) => ipcRenderer.invoke(IPC_CHANNELS.deleteClipRow, input),
  previewClipAudio: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewClipAudio, input),
  previewClipFrame: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewClipFrame, input),
  previewClipVideo: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewClipVideo, input),
  scanSeriesBatchRoot: (rootDir) => ipcRenderer.invoke(IPC_CHANNELS.scanSeriesBatchRoot, rootDir),
  exportPublishKit: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportPublishKit, input),
  exportEncryptedBackup: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportEncryptedBackup, input),
  importEncryptedBackup: (input) => ipcRenderer.invoke(IPC_CHANNELS.importEncryptedBackup, input),
  getFingerprintStats: (dramaTitle) =>
    ipcRenderer.invoke(IPC_CHANNELS.getFingerprintStats, dramaTitle),
  clearPublishedFingerprints: (dramaTitle, workflowKind) =>
    ipcRenderer.invoke(IPC_CHANNELS.clearPublishedFingerprints, { dramaTitle, workflowKind }),
  getClipWaveform: (input) => ipcRenderer.invoke(IPC_CHANNELS.getClipWaveform, input),
  importAnalyticsCsv: (input) => ipcRenderer.invoke(IPC_CHANNELS.importAnalyticsCsv, input),
  seedHookGenes: () => ipcRenderer.invoke(IPC_CHANNELS.seedHookGenes),
  exportAnalyticsTemplate: (targetPath) =>
    ipcRenderer.invoke(IPC_CHANNELS.exportAnalyticsTemplate, targetPath),
  listHookGenes: (limit) => ipcRenderer.invoke(IPC_CHANNELS.listHookGenes, limit),
  clearHookGenes: () => ipcRenderer.invoke(IPC_CHANNELS.clearHookGenes),
  synthesizeHookVoiceover: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.synthesizeHookVoiceover, input),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.checkForUpdates),
  downloadAndInstallUpdate: (input) => ipcRenderer.invoke(IPC_CHANNELS.downloadUpdate, input),
  openReleasePage: (url) => ipcRenderer.invoke(IPC_CHANNELS.openReleasePage, url),
  onUpdateDownloadProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: UpdateDownloadProgressDto) => {
      callback(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.updateDownloadProgressEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.updateDownloadProgressEvent, listener);
    };
  },
  exportJianyingDraft: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportJianyingDraft, input),
  exportMp4Clips: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportMp4Clips, input),
  cancelActiveTask: () => ipcRenderer.invoke(IPC_CHANNELS.cancelActiveTask),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.getSettings),
  saveSettings: (input) => ipcRenderer.invoke(IPC_CHANNELS.saveSettings, input),
  testAiConnection: () => ipcRenderer.invoke(IPC_CHANNELS.testAiConnection),
  fetchAiModels: (input) => ipcRenderer.invoke(IPC_CHANNELS.fetchAiModels, input),
  exportDiagnostics: (targetDir) => ipcRenderer.invoke(IPC_CHANNELS.exportDiagnostics, targetDir),
  refreshJianyingStatus: () => ipcRenderer.invoke(IPC_CHANNELS.refreshJianyingStatus),
  closeJianying: () => ipcRenderer.invoke(IPC_CHANNELS.closeJianying),
  launchJianying: () => ipcRenderer.invoke(IPC_CHANNELS.launchJianying),
  listRecentSessions: () => ipcRenderer.invoke(IPC_CHANNELS.listRecentSessions),
  loadSession: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.loadSession, sessionId),
  getRunLedger: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.getRunLedger, sessionId),
  exportDeliveryBundle: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportDeliveryBundle, input),
  enqueuePlanJob: (input) => ipcRenderer.invoke(IPC_CHANNELS.enqueuePlanJob, input),
  enqueueExportMp4Job: (input) => ipcRenderer.invoke(IPC_CHANNELS.enqueueExportMp4Job, input),
  listJobs: () => ipcRenderer.invoke(IPC_CHANNELS.listJobs),
  cancelJob: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.cancelJob, { jobId }),
  dismissJob: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.dismissJob, { jobId }),
  batchExportCompletedJobs: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.batchExportCompletedJobs, input),
  onJobUpdate: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: BackgroundJobDto[]) => {
      callback(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.jobUpdateEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.jobUpdateEvent, listener);
    };
  },
  setWindowTheme: (theme) => ipcRenderer.invoke(IPC_CHANNELS.setWindowTheme, theme),
  windowControl: (action) => ipcRenderer.invoke(IPC_CHANNELS.windowControl, action),
  onWindowState: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { maximized: boolean }) => {
      callback(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.windowStateEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.windowStateEvent, listener);
    };
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  onProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ProgressEventDto) => {
      callback(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.progressEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.progressEvent, listener);
    };
  },
  getAiProviderRegistry: () => ipcRenderer.invoke(IPC_CHANNELS.getAiProviderRegistry),
  saveAiProvider: (input) => ipcRenderer.invoke(IPC_CHANNELS.saveAiProvider, input),
  deleteAiProvider: (providerId) => ipcRenderer.invoke(IPC_CHANNELS.deleteAiProvider, providerId),
  saveAiRouting: (routing) => ipcRenderer.invoke(IPC_CHANNELS.saveAiRouting, routing),
  testAiProviderModel: (input) => ipcRenderer.invoke(IPC_CHANNELS.testAiProviderModel, input),
  fetchProviderModels: (input) => ipcRenderer.invoke(IPC_CHANNELS.fetchProviderModels, input),
  detectLocalMagpie: () => ipcRenderer.invoke(IPC_CHANNELS.detectLocalMagpie),
  importLocalMagpie: (input) => ipcRenderer.invoke(IPC_CHANNELS.importLocalMagpie, input),
  importProvidersPayload: (payload) =>
    ipcRenderer.invoke(IPC_CHANNELS.importProvidersPayload, { payload }),
  exportProvidersJson: () => ipcRenderer.invoke(IPC_CHANNELS.exportProvidersJson),
  inspectMashupSources: (input) => ipcRenderer.invoke(IPC_CHANNELS.inspectMashupSources, input),
  scanMashupBatchRoot: (rootDir) => ipcRenderer.invoke(IPC_CHANNELS.scanMashupBatchRoot, rootDir),
  generateMashupPlan: (input) => ipcRenderer.invoke(IPC_CHANNELS.generateMashupPlan, input),
  enqueueMashupPlanJob: (input) => ipcRenderer.invoke(IPC_CHANNELS.enqueueMashupPlanJob, input),
  rerunMashupAi: (input) => ipcRenderer.invoke(IPC_CHANNELS.rerunMashupAi, input),
  updateMashupSourceBoundary: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.updateMashupSourceBoundary, input),
  updateMashupClip: (input) => ipcRenderer.invoke(IPC_CHANNELS.updateMashupClip, input),
  previewMashupAudio: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewMashupAudio, input),
  previewMashupVideo: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewMashupVideo, input),
  exportMashupJianyingDraft: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.exportMashupJianyingDraft, input),
  exportMashupMp4: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportMashupMp4, input),
  enqueueMashupMp4Job: (input) => ipcRenderer.invoke(IPC_CHANNELS.enqueueMashupMp4Job, input),
  loadMashupSession: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.loadMashupSession, sessionId),
  repairClipHealth: (input) => ipcRenderer.invoke(IPC_CHANNELS.repairClipHealth, input),
  getAiTelemetry: (input) => ipcRenderer.invoke(IPC_CHANNELS.getAiTelemetry, input),
  resetAiTelemetry: () => ipcRenderer.invoke(IPC_CHANNELS.resetAiTelemetry),
  listAssetBank: () => ipcRenderer.invoke(IPC_CHANNELS.listAssetBank),
  saveAssetBankEntry: (input) => ipcRenderer.invoke(IPC_CHANNELS.saveAssetBankEntry, input),
  deleteAssetBankEntry: (id) => ipcRenderer.invoke(IPC_CHANNELS.deleteAssetBankEntry, id),
  getStorageHealth: () => ipcRenderer.invoke(IPC_CHANNELS.getStorageHealth),
  clearAppCaches: (scope) => ipcRenderer.invoke(IPC_CHANNELS.clearAppCaches, scope),
  auditRuntimeEnvironment: () => ipcRenderer.invoke(IPC_CHANNELS.auditRuntimeEnv),
  installRuntimeEnvironment: (input) => ipcRenderer.invoke(IPC_CHANNELS.installRuntimeEnv, input),
  openOfficialJianyingDownload: () => ipcRenderer.invoke(IPC_CHANNELS.openJianyingDownload),
  onEnvInstallProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: EnvInstallProgressDto) => {
      callback(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.envInstallProgressEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.envInstallProgressEvent, listener);
    };
  },
};

contextBridge.exposeInMainWorld("muxi", bridge);
