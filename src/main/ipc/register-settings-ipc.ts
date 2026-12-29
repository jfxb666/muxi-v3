import { app, BrowserWindow, dialog, nativeTheme, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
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
import { createRuntimeSampler } from "../media/runtime-performance";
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

const SAFE_OUTPUT_EXTENSIONS = new Set([
  ".mp4", ".mov", ".mkv", ".wav", ".mp3", ".md", ".csv", ".tsv", ".json", ".txt",
  ".zip", ".jpg", ".jpeg", ".png", ".webp",
]);

/** 运行环境、系统对话框、设置、AI 模型中心、AI 遥测、备份迁移、自动更新与窗口控制 IPC 注册器 */
export function registerSettingsIpcHandlers(): void {
  handleTrusted("getEnvironment", async () => {
    const base = getEnvironmentStatus(app.getVersion());
    if (!base.ffmpegAvailable) return base;
    const settings = getAppSettings();
    const hw = await detectHardwareH264Encoder(settings.enableHardwareAccel !== false);
    return {
      ...base,
      hardwareEncoder: hw.encoder,
      hardwareEncoderLabel: hw.label,
    };
  });

  const sampleRuntime = createRuntimeSampler();
  handleTrusted("getRuntimePerformance", async () => {
    // Report actual capability independently of the export preference.
    const available = await detectHardwareH264Encoder();
    return sampleRuntime(sharedJobManager.runningCount(), available.encoder === "libx264" ? null : available.label);
  });

  handleTrusted("auditRuntimeEnv", async () => auditRuntimeEnvironment());

  handleTrusted("installRuntimeEnv", async (_event, parsed) => {
    return installRuntimeEnvironment({
      components: parsed?.components,
      onProgress: broadcastEnvInstallProgress,
    });
  });

  handleTrusted("openJianyingDownload", async () => {
    await shell.openExternal(OFFICIAL_JIANYING_URL);
    return { ok: true };
  });

  handleTrusted("getStorageHealth", () => getStorageHealth());

  handleTrusted("clearAppCaches", (_event, scope) => {
    return clearAppCaches(scope);
  });

  handleTrusted("pickDirectory", async (event, input) => {
    const opts = input ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    const dialogOpts: Electron.OpenDialogOptions = {
      title: opts.title || "选择文件夹",
      defaultPath: opts.defaultPath && fs.existsSync(opts.defaultPath) ? opts.defaultPath : undefined,
      properties: ["openDirectory", "createDirectory"],
    };
    const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts);
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  handleTrusted("pickFile", async (event, input) => {
    const opts = input ?? {};
    const win = BrowserWindow.fromWebContents(event.sender);
    const dialogOpts: Electron.OpenDialogOptions = {
      title: opts.title || "选择文件",
      properties: ["openFile"],
      filters: opts.extensions?.length ? [{ name: "支持的文件", extensions: opts.extensions }] : undefined,
    };
    const res = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts);
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  handleTrusted("openPath", async (_event, targetPath) => {
    const info = targetPath && await fs.promises.lstat(targetPath).catch(() => null);
    if (!info) {
      return { ok: false, error: "路径不存在" };
    }
    const isOutput = info.isFile() && SAFE_OUTPUT_EXTENSIONS.has(path.extname(targetPath).toLowerCase());
    if (!info.isDirectory() && !isOutput) {
      shell.showItemInFolder(targetPath);
      return { ok: true };
    }
    const err = await shell.openPath(targetPath);
    return err ? { ok: false, error: err } : { ok: true };
  });

  handleTrusted("exportEncryptedBackup", async (event, parsed) => {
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

  handleTrusted("importEncryptedBackup", async (event, parsed) => {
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
    const result = await importEncryptedBackup({ passphrase: parsed.passphrase, filePath: targetPath });
    if ("ok" in result && !result.ok) return result;
    const settings = getAppSettings();
    sharedJobManager.setLimits(settings.maxConcurrentAiJobs, settings.maxConcurrentMediaJobs);
    void applyCustomProxyToElectronSession(settings.httpProxyUrl);
    return result;
  });

  handleTrusted("checkForUpdates", async () => checkForGitHubUpdates(app.getVersion()));

  let installingUpdate = false;
  handleTrusted("downloadUpdate", async (_event, parsed) => {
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

  handleTrusted("openReleasePage", async (_event, input) => {
    const candidate = input || GITHUB_RELEASES_URL;
    const safeUrl = isAllowedGitHubReleasePageUrl(candidate) ? candidate : GITHUB_RELEASES_URL;
    await shell.openExternal(safeUrl);
    return { ok: true };
  });

  handleTrusted("getSettings", () => getAppSettings());

  handleTrusted("saveSettings", (_event, parsed) => {
    const saved = saveAppSettings(parsed);
    sharedJobManager.setLimits(saved.maxConcurrentAiJobs, saved.maxConcurrentMediaJobs);
    if (parsed.httpProxyUrl !== undefined) {
      void applyCustomProxyToElectronSession(saved.httpProxyUrl);
    }
    return saved;
  });

  handleTrusted("testAiConnection", async () => testAiProviderConnection());

  handleTrusted("fetchAiModels", async (_event, parsed) => {
    return fetchAiModelList(parsed);
  });

  handleTrusted("exportDiagnostics", (_event, input) => {
    const targetDir = input || undefined;
    return exportAppDiagnostics(targetDir, app.getVersion());
  });

  handleTrusted("getAiProviderRegistry", () => getAiProviderRegistry());

  handleTrusted("saveAiProvider", (_event, parsed) => {
    return upsertAiProvider(parsed);
  });

  handleTrusted("deleteAiProvider", (_event, providerId) => {
    return deleteAiProvider(providerId);
  });

  handleTrusted("saveAiRouting", (_event, parsed) => {
    return saveAiRouting(parsed);
  });

  handleTrusted("testAiProviderModel", async (_event, parsed) => {
    return testProviderModelConnection(parsed);
  });

  handleTrusted("fetchProviderModels", async (_event, parsed) => {
    return fetchModelsForProvider(parsed);
  });

  handleTrusted("detectLocalMagpie", () => detectLocalMagpieConfig());

  handleTrusted("importLocalMagpie", (_event, parsed) => {
    return importFromLocalMagpie(parsed.providerIds, parsed.configPath);
  });

  handleTrusted("importProvidersPayload", (_event, parsed) => {
    return importProvidersFromPayload(parsed.payload);
  });

  handleTrusted("exportProvidersJson", () => exportProvidersRedactedJson());

  handleTrusted("getAiTelemetry", (_event, parsed) => {
    return getAiTelemetrySummary(parsed);
  });

  handleTrusted("resetAiTelemetry", () => resetAiTelemetry());

  handleTrusted("setWindowTheme", (event, theme) => {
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

  handleTrusted("windowControl", (event, action) => {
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
