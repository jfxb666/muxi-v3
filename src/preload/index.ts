import { contextBridge, ipcRenderer, webUtils } from "electron";
import { IPC_CHANNELS } from "../shared/ipc-channels";
import type { DuanjuBridge, ProgressEventDto } from "../shared/duanju-ipc";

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
  nudgeClipSentence: (input) => ipcRenderer.invoke(IPC_CHANNELS.nudgeClipSentence, input),
  updateClipRow: (input) => ipcRenderer.invoke(IPC_CHANNELS.updateClipRow, input),
  spawnClipVariant: (input) => ipcRenderer.invoke(IPC_CHANNELS.spawnClipVariant, input),
  swapClipEnding: (input) => ipcRenderer.invoke(IPC_CHANNELS.swapClipEnding, input),
  deleteClipRow: (input) => ipcRenderer.invoke(IPC_CHANNELS.deleteClipRow, input),
  previewClipAudio: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewClipAudio, input),
  previewClipFrame: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewClipFrame, input),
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
};

contextBridge.exposeInMainWorld("muxi", bridge);
