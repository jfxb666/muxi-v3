import { contextBridge, ipcRenderer, webUtils } from "electron";
import { IPC_CHANNELS } from "../shared/ipc-channels";
import type {
  DuanjuBridge,
  IpcArguments,
  IpcEventKey,
  IpcEventPayload,
  IpcRequestKey,
  IpcResponse,
} from "../shared/duanju-ipc";

function invoke<K extends IpcRequestKey>(key: K, ...args: IpcArguments<K>): Promise<IpcResponse<K>> {
  return ipcRenderer.invoke(IPC_CHANNELS[key], ...args);
}

function subscribe<K extends IpcEventKey>(key: K, callback: (payload: IpcEventPayload<K>) => void) {
  const listener = (_event: Electron.IpcRendererEvent, payload: IpcEventPayload<K>) => callback(payload);
  ipcRenderer.on(IPC_CHANNELS[key], listener);
  return () => ipcRenderer.removeListener(IPC_CHANNELS[key], listener);
}

const bridge: DuanjuBridge = {
  getEnvironment: () => invoke("getEnvironment"),
  getRuntimePerformance: () => invoke("getRuntimePerformance"),
  pickDirectory: (title, defaultPath) =>
    invoke("pickDirectory", { title, defaultPath }),
  pickFile: (title, extensions) =>
    invoke("pickFile", { title, extensions }),
  openPath: (targetPath) => invoke("openPath", targetPath),
  createSampleDrama: (targetDir) => invoke("createSampleDrama", targetDir),
  inspectInputs: (input) => invoke("inspectInputs", input),
  previewOverlay: (input) => invoke("previewOverlay", input),
  generatePlan: (input) => invoke("generatePlan", input),
  rerunSeriesAi: (input) => invoke("rerunSeriesAi", input),
  nudgeClipSentence: (input) => invoke("nudgeClipSentence", input),
  getClipTranscriptWindow: (input) => invoke("getClipTranscriptWindow", input),
  updateAnchorText: (input) => invoke("updateAnchorText", input),
  jumpClipToAnchor: (input) => invoke("jumpClipToAnchor", input),
  updateSeriesPackaging: (input) => invoke("updateSeriesPackaging", input),
  updateClipRow: (input) => invoke("updateClipRow", input),
  spawnClipVariant: (input) => invoke("spawnClipVariant", input),
  swapClipEnding: (input) => invoke("swapClipEnding", input),
  deleteClipRow: (input) => invoke("deleteClipRow", input),
  previewClipAudio: (input) => invoke("previewClipAudio", input),
  previewClipFrame: (input) => invoke("previewClipFrame", input),
  previewClipVideo: (input) => invoke("previewClipVideo", input),
  scanSeriesBatchRoot: (rootDir) => invoke("scanSeriesBatchRoot", rootDir),
  exportPublishKit: (input) => invoke("exportPublishKit", input),
  exportEncryptedBackup: (input) => invoke("exportEncryptedBackup", input),
  importEncryptedBackup: (input) => invoke("importEncryptedBackup", input),
  getFingerprintStats: (dramaTitle) =>
    invoke("getFingerprintStats", dramaTitle),
  clearPublishedFingerprints: (dramaTitle, workflowKind) =>
    invoke("clearPublishedFingerprints", { dramaTitle, workflowKind }),
  getClipWaveform: (input) => invoke("getClipWaveform", input),
  importAnalyticsCsv: (input) => invoke("importAnalyticsCsv", input),
  seedHookGenes: () => invoke("seedHookGenes"),
  exportAnalyticsTemplate: (targetPath) =>
    invoke("exportAnalyticsTemplate", targetPath),
  listHookGenes: (limit) => invoke("listHookGenes", limit),
  clearHookGenes: () => invoke("clearHookGenes"),
  synthesizeHookVoiceover: (input) =>
    invoke("synthesizeHookVoiceover", input),
  checkForUpdates: () => invoke("checkForUpdates"),
  downloadAndInstallUpdate: (input) => invoke("downloadUpdate", input),
  openReleasePage: (url) => invoke("openReleasePage", url),
  onUpdateDownloadProgress: (callback) => subscribe("updateDownloadProgressEvent", callback),
  exportJianyingDraft: (input) => invoke("exportJianyingDraft", input),
  exportMp4Clips: (input) => invoke("exportMp4Clips", input),
  cancelActiveTask: () => invoke("cancelActiveTask"),
  getSettings: () => invoke("getSettings"),
  saveSettings: (input) => invoke("saveSettings", input),
  testAiConnection: () => invoke("testAiConnection"),
  fetchAiModels: (input) => invoke("fetchAiModels", input),
  exportDiagnostics: (targetDir) => invoke("exportDiagnostics", targetDir),
  refreshJianyingStatus: () => invoke("refreshJianyingStatus"),
  closeJianying: () => invoke("closeJianying"),
  launchJianying: () => invoke("launchJianying"),
  listRecentSessions: () => invoke("listRecentSessions"),
  loadSession: (sessionId) => invoke("loadSession", sessionId),
  getRunLedger: (sessionId) => invoke("getRunLedger", sessionId),
  exportDeliveryBundle: (input) => invoke("exportDeliveryBundle", input),
  enqueuePlanJob: (input) => invoke("enqueuePlanJob", input),
  enqueueExportMp4Job: (input) => invoke("enqueueExportMp4Job", input),
  listJobs: () => invoke("listJobs"),
  cancelJob: (jobId) => invoke("cancelJob", { jobId }),
  retryJob: (jobId) => invoke("retryJob", { jobId }),
  dismissJob: (jobId) => invoke("dismissJob", { jobId }),
  batchExportCompletedJobs: (input) =>
    invoke("batchExportCompletedJobs", input),
  onJobUpdate: (callback) => subscribe("jobUpdateEvent", callback),
  setWindowTheme: (theme) => invoke("setWindowTheme", theme),
  windowControl: (action) => invoke("windowControl", action),
  onWindowState: (callback) => subscribe("windowStateEvent", callback),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  onProgress: (callback) => subscribe("progressEvent", callback),
  getAiProviderRegistry: () => invoke("getAiProviderRegistry"),
  saveAiProvider: (input) => invoke("saveAiProvider", input),
  deleteAiProvider: (providerId) => invoke("deleteAiProvider", providerId),
  saveAiRouting: (routing) => invoke("saveAiRouting", routing),
  testAiProviderModel: (input) => invoke("testAiProviderModel", input),
  fetchProviderModels: (input) => invoke("fetchProviderModels", input),
  detectLocalMagpie: () => invoke("detectLocalMagpie"),
  importLocalMagpie: (input) => invoke("importLocalMagpie", input),
  importProvidersPayload: (payload) =>
    invoke("importProvidersPayload", { payload }),
  exportProvidersJson: () => invoke("exportProvidersJson"),
  inspectMashupSources: (input) => invoke("inspectMashupSources", input),
  scanMashupBatchRoot: (rootDir) => invoke("scanMashupBatchRoot", rootDir),
  generateMashupPlan: (input) => invoke("generateMashupPlan", input),
  enqueueMashupPlanJob: (input) => invoke("enqueueMashupPlanJob", input),
  rerunMashupAi: (input) => invoke("rerunMashupAi", input),
  updateMashupSourceBoundary: (input) =>
    invoke("updateMashupSourceBoundary", input),
  updateMashupClip: (input) => invoke("updateMashupClip", input),
  previewMashupAudio: (input) => invoke("previewMashupAudio", input),
  previewMashupVideo: (input) => invoke("previewMashupVideo", input),
  exportMashupJianyingDraft: (input) =>
    invoke("exportMashupJianyingDraft", input),
  exportMashupMp4: (input) => invoke("exportMashupMp4", input),
  enqueueMashupMp4Job: (input) => invoke("enqueueMashupMp4Job", input),
  loadMashupSession: (sessionId) => invoke("loadMashupSession", sessionId),
  repairClipHealth: (input) => invoke("repairClipHealth", input),
  getAiTelemetry: (input) => invoke("getAiTelemetry", input),
  resetAiTelemetry: () => invoke("resetAiTelemetry"),
  listAssetBank: () => invoke("listAssetBank"),
  saveAssetBankEntry: (input) => invoke("saveAssetBankEntry", input),
  deleteAssetBankEntry: (id) => invoke("deleteAssetBankEntry", id),
  getStorageHealth: () => invoke("getStorageHealth"),
  clearAppCaches: (scope) => invoke("clearAppCaches", scope),
  auditRuntimeEnvironment: () => invoke("auditRuntimeEnv"),
  installRuntimeEnvironment: (input) => invoke("installRuntimeEnv", input),
  openOfficialJianyingDownload: () => invoke("openJianyingDownload"),
  onEnvInstallProgress: (callback) => subscribe("envInstallProgressEvent", callback),
};

contextBridge.exposeInMainWorld("muxi", bridge);
