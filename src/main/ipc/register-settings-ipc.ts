import { app, BrowserWindow, dialog, nativeTheme, shell } from "electron";
import fs from "node:fs";
import {
  aiTelemetryQuerySchema,
  clearAppCachesSchema,
  downloadUpdateSchema,
  encryptedBackupSchema,
  fetchAiModelsSchema,
  fetchProviderModelsSchema,
  importLocalMagpieSchema,
  importProvidersPayloadSchema,
  installEnvComponentsSchema,
  IPC_CHANNELS,
  pickDirectorySchema,
  pickFileSchema,
  saveAiRoutingSchema,
  saveSettingsSchema,
  setWindowThemeSchema,
  testProviderModelSchema,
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
import { getAiTelemetrySummary, resetAiTelemetry } from "../duanju/ai-telemetry";
import {
  exportAppDiagnostics,
  fetchAiModelList,
  getEnvironmentStatus,
  testAiProviderConnection,
} from "../duanju/cut-series";
import { sharedJobManager } from "../duanju/job-manager";
import {
  auditRuntimeEnvironment,
  installRuntimeEnvironment,
  OFFICIAL_JIANYING_URL,
} from "../media/env-bootstrap";
import { detectHardwareH264Encoder } from "../media/ffmpeg";
import { applyCustomProxyToElectronSession } from "../net/system-fetch";
import {
  clearAppCaches,
  getAppSettings,
  getStorageHealth,
  saveAppSettings,
} from "../storage/app-store";
import { exportEncryptedBackup, importEncryptedBackup } from "../storage/config-backup";
import {
  checkForGitHubUpdates,
  downloadAndLaunchGitHubUpdate,
  GITHUB_RELEASES_URL,
  isAllowedGitHubReleasePageUrl,
  verifyWindowsInstaller,
} from "../updater/github-updater";
import {
  broadcastEnvInstallProgress,
  broadcastUpdateDownloadProgress,
  handleTrusted,
} from "./ipc-helpers";

/** 运行环境、系统对话框、设置、AI 模型中心、AI 遥测、备份迁移、自动更新与窗口控制 IPC 注册器 */
export function registerSettingsIpcHandlers(): void {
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

  handleTrusted(IPC_CHANNELS.auditRuntimeEnv, async () => auditRuntimeEnvironment());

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

  handleTrusted(IPC_CHANNELS.getStorageHealth, () => getStorageHealth());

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
    const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts);
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  handleTrusted(IPC_CHANNELS.pickFile, async (event, rawArg) => {
    const opts = pickFileSchema.parse(rawArg) ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    const dialogOpts: Electron.OpenDialogOptions = {
      title: opts.title || "选择文件",
      properties: ["openFile"],
      filters: opts.extensions?.length ? [{ name: "支持的文件", extensions: opts.extensions }] : undefined,
    };
    const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts);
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

  handleTrusted(IPC_CHANNELS.checkForUpdates, async () => checkForGitHubUpdates(app.getVersion()));

  let installingUpdate = false;
  handleTrusted(IPC_CHANNELS.downloadUpdate, async (_event, rawArg) => {
    const parsed = downloadUpdateSchema.parse(rawArg);
    if (installingUpdate) throw new Error("更新正在进行中");
    installingUpdate = true;
    try {
      const current = await checkForGitHubUpdates(app.getVersion());
      const asset = current.installerAsset;
      if (!current.hasUpdate || !asset?.expectedSha256 || asset.name !== parsed.fileName ||
          asset.downloadUrl !== parsed.downloadUrl || asset.expectedSha256 !== parsed.expectedSha256) {
        throw new Error(current.errorMessage || "官方发布信息已变更或缺少校验值，请重新检查更新");
      }
      return await downloadAndLaunchGitHubUpdate({
        downloadUrl: asset.downloadUrl,
        fileName: asset.name,
        expectedSha256: asset.expectedSha256,
        onProgress: broadcastUpdateDownloadProgress,
        launchFile: async (filePath) => {
          await verifyWindowsInstaller(filePath);
          return shell.openPath(filePath);
        },
      });
    } finally {
      installingUpdate = false;
    }
  });

  handleTrusted(IPC_CHANNELS.openReleasePage, async (_event, rawArg) => {
    const candidate = typeof rawArg === "string" && rawArg.trim() ? rawArg.trim() : GITHUB_RELEASES_URL;
    const safeUrl = isAllowedGitHubReleasePageUrl(candidate) ? candidate : GITHUB_RELEASES_URL;
    await shell.openExternal(safeUrl);
    return { ok: true };
  });

  handleTrusted(IPC_CHANNELS.getSettings, () => getAppSettings());

  handleTrusted(IPC_CHANNELS.saveSettings, (_event, rawArg) => {
    const parsed = saveSettingsSchema.parse(rawArg);
    const saved = saveAppSettings(parsed);
    sharedJobManager.setLimits(saved.maxConcurrentAiJobs, saved.maxConcurrentMediaJobs);
    if (parsed.httpProxyUrl !== undefined) {
      void applyCustomProxyToElectronSession(saved.httpProxyUrl);
    }
    return saved;
  });

  handleTrusted(IPC_CHANNELS.testAiConnection, async () => testAiProviderConnection());

  handleTrusted(IPC_CHANNELS.fetchAiModels, async (_event, rawArg) => {
    const parsed = rawArg ? fetchAiModelsSchema.parse(rawArg) : undefined;
    return fetchAiModelList(parsed);
  });

  handleTrusted(IPC_CHANNELS.exportDiagnostics, (_event, rawArg) => {
    const targetDir = typeof rawArg === "string" && rawArg.trim() ? rawArg.trim() : undefined;
    return exportAppDiagnostics(targetDir, app.getVersion());
  });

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

  handleTrusted(IPC_CHANNELS.getAiTelemetry, (_event, rawArg) => {
    const parsed = aiTelemetryQuerySchema.parse(rawArg);
    return getAiTelemetrySummary(parsed);
  });

  handleTrusted(IPC_CHANNELS.resetAiTelemetry, () => resetAiTelemetry());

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
