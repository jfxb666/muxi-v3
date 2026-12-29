import { app, BrowserWindow, dialog, Menu } from "electron";
import fs from "node:fs";
import path from "node:path";
import { IPC_CHANNELS } from "../shared/ipc-channels";
import { cancelActiveDuanjuTask } from "./duanju/cut-series";
import { sharedJobManager } from "./duanju/job-manager";
import { registerIpcHandlers } from "./ipc/register-ipc";
import { isTrustedRendererUrl } from "./ipc/trusted-sender";
import { applyCustomProxyToElectronSession } from "./net/system-fetch";
import { closeAppStore, getAppSettings, getAppStoreDb } from "./storage/app-store";
import { logDiagnostic } from "./storage/diagnostic-log";

process.on("uncaughtException", (err) => {
  logDiagnostic("error", "main-crash", `uncaughtException: ${err.message}`, {
    stack: err.stack?.slice(0, 1500),
  });
});

process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack?.slice(0, 1500) : undefined;
  logDiagnostic("error", "main-crash", `unhandledRejection: ${msg}`, stack ? { stack } : undefined);
});

app.commandLine.appendSwitch("disable-crashpad-reporter");
app.disableHardwareAcceleration();
app.setName("muxi-v3");

const userDataOverride = process.env.MUXI_USER_DATA_DIR;
if (userDataOverride) {
  app.setPath("userData", path.resolve(userDataOverride));
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;

  function createMainWindow(): void {
    const iconCandidate = path.join(__dirname, "../../build/icon.ico");
    const window = new BrowserWindow({
      width: 1320,
      height: 880,
      minWidth: 1020,
      minHeight: 700,
      title: "MUXI 短剧快剪",
      ...(fs.existsSync(iconCandidate) ? { icon: iconCandidate } : {}),
      frame: false,
      transparent: true,
      roundedCorners: true,
      hasShadow: false,
      backgroundColor: "#00000000",
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "../preload/index.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });

    const sendWindowState = () => {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.windowStateEvent, {
          maximized: window.isMaximized(),
        });
      }
    };
    window.on("maximize", sendWindowState);
    window.on("unmaximize", sendWindowState);

    mainWindow = window;
    window.on("close", (event) => {
      if (sharedJobManager.hasRunningJobs()) {
        const runningCount = sharedJobManager.runningCount();
        const choice = dialog.showMessageBoxSync(window, {
          type: "warning",
          buttons: ["继续后台运行", "中止并退出"],
          defaultId: 0,
          cancelId: 0,
          title: "后台仍有短剧任务运行中",
          message: `当前有 ${runningCount} 个短剧任务正在后台处理。`,
          detail: "退出会中止当前处理并保留分析缓存。下次打开 MUXI 后，可在后台任务坞用原参数重试。",
        });
        if (choice === 0) {
          event.preventDefault();
          return;
        }
        sharedJobManager.cancelAllJobs("interrupted");
      }
    });
    window.on("closed", () => {
      mainWindow = null;
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      logDiagnostic("error", "renderer-crash", `render-process-gone: ${details.reason}`, {
        exitCode: details.exitCode,
      });
      if (details.reason === "clean-exit" || window.isDestroyed()) return;
      const choice = dialog.showMessageBoxSync(window, {
        type: "error",
        buttons: ["重新加载界面", "退出应用"],
        defaultId: 0,
        cancelId: 1,
        title: "界面进程异常中断",
        message: "MUXI 渲染界面发生意外中断（您的历史记录与分析缓存均已安全保存）。",
        detail: `中断原因：${details.reason}（退出码 ${details.exitCode}）。建议立即重新加载界面。`,
      });
      if (choice === 0 && !window.isDestroyed()) {
        window.reload();
      } else {
        app.quit();
      }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    const guardNavigation = (event: Electron.Event, url: string): void => {
      if (!isTrustedRendererUrl(url)) event.preventDefault();
    };
    window.webContents.on("will-navigate", guardNavigation);
    window.webContents.on("will-redirect", guardNavigation);

    if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) {
      window.loadURL(process.env.VITE_DEV_SERVER_URL);
    } else {
      window.loadFile(path.join(__dirname, "../renderer/index.html"));
    }
  }

  app.on("second-instance", () => {
    if (!app.isReady()) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    getAppStoreDb();
    void applyCustomProxyToElectronSession(getAppSettings().httpProxyUrl);
    registerIpcHandlers();
    createMainWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      sharedJobManager.cancelAllJobs("interrupted");
      cancelActiveDuanjuTask();
      closeAppStore();
      app.quit();
    }
  });

  app.on("before-quit", () => {
    sharedJobManager.cancelAllJobs("interrupted");
    cancelActiveDuanjuTask();
    closeAppStore();
  });
}
