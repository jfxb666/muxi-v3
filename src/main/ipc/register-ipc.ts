import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from "electron";
import fs from "node:fs";
import {
  clipRowActionSchema,
  exportDraftInputSchema,
  exportMp4InputSchema,
  fetchAiModelsSchema,
  generatePlanInputSchema,
  IPC_CHANNELS,
  inspectInputsSchema,
  nudgeClipInputSchema,
  pickDirectorySchema,
  pickFileSchema,
  previewClipAudioSchema,
  previewClipFrameSchema,
  previewOverlaySchema,
  type ProgressEventDto,
  saveSettingsSchema,
  setWindowThemeSchema,
  updateClipRowSchema,
  windowControlSchema,
} from "../../shared/duanju-ipc";
import {
  cancelActiveDuanjuTask,
  closeJianyingApp,
  createDemoDrama,
  deleteSessionClipRow,
  exportAppDiagnostics,
  exportSessionToJianyingDraft,
  exportSessionToMp4,
  fetchAiModelList,
  generateCutPlanSession,
  getEnvironmentStatus,
  launchJianyingApp,
  nudgeSessionClipSentence,
  previewSessionClipAudio,
  previewSessionClipFrame,
  previewTemplateOverlay,
  refreshJianyingAppStatus,
  refreshSessionClipThumbnails,
  spawnSessionClipVariant,
  swapSessionClipEnding,
  testAiProviderConnection,
  updateSessionClipRow,
} from "../duanju/cut-series";
import { inspectDramaInputs } from "../duanju/timeline-probe";
import {
  getAppSettings,
  listRecentPlanSessions,
  loadPlanSession,
  saveAppSettings,
} from "../storage/app-store";
import { assertTrustedIpcSender } from "./trusted-sender";

function broadcastProgress(event: ProgressEventDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.progressEvent, event);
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
  handleTrusted(IPC_CHANNELS.getEnvironment, () => {
    return getEnvironmentStatus(app.getVersion());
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

  handleTrusted(IPC_CHANNELS.nudgeClipSentence, async (_event, rawArg) => {
    const parsed = nudgeClipInputSchema.parse(rawArg);
    nudgeSessionClipSentence(parsed);
    return refreshSessionClipThumbnails(parsed.sessionId, parsed.clipNo);
  });

  handleTrusted(IPC_CHANNELS.updateClipRow, async (_event, rawArg) => {
    const parsed = updateClipRowSchema.parse(rawArg);
    updateSessionClipRow(parsed);
    if (parsed.startAbsSec !== undefined || parsed.endAbsSec !== undefined) {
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
    return saveAppSettings(parsed);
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
