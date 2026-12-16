import { app, BrowserWindow, Menu } from "electron";
import fs from "node:fs";
import path from "node:path";
import { IPC_CHANNELS } from "../shared/ipc-channels";
import { cancelActiveDuanjuTask } from "./duanju/cut-series";
import { registerIpcHandlers } from "./ipc/register-ipc";
import { isTrustedRendererUrl } from "./ipc/trusted-sender";
import { closeAppStore, getAppStoreDb } from "./storage/app-store";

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
    window.on("closed", () => {
      mainWindow = null;
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    const guardNavigation = (event: Electron.Event, url: string): void => {
      if (!isTrustedRendererUrl(url)) event.preventDefault();
    };
    window.webContents.on("will-navigate", guardNavigation);
    window.webContents.on("will-redirect", guardNavigation);

    if (process.env.VITE_DEV_SERVER_URL) {
      window.loadURL(process.env.VITE_DEV_SERVER_URL);
    } else {
      window.loadFile(path.join(__dirname, "../renderer/index.html"));
    }
  }

  app.on("second-instance", () => {
    if (!mainWindow) {
      createMainWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    getAppStoreDb();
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
      cancelActiveDuanjuTask();
      closeAppStore();
      app.quit();
    }
  });

  app.on("before-quit", () => {
    cancelActiveDuanjuTask();
    closeAppStore();
  });
}
