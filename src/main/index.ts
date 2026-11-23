import { app, BrowserWindow } from "electron";
import path from "node:path";
import { registerIpcHandlers } from "./ipc/register-ipc";
import { isTrustedRendererUrl } from "./ipc/trusted-sender";
import { getDatabase, closeDatabase } from "./database/connection";
import { registerMediaProtocol } from "./media/media-protocol";
import { recoverInterruptedJobs } from "./services/recovery-service";
import { recoverInterruptedScans } from "./services/scan-service";
import { recoverInterruptedAnalysisRuns } from "./ai/analysis-service";
import { recoverInterruptedWorkflowRuns } from "./workflows/workflow-service";
import { cleanupWorkflowArtifactTemps } from "./workflows/artifact-store";
import { recoverInterruptedAgentRuns } from "./ai/agent-run-store";
import { log } from "./services/logger";
import { scheduleAutoUpdateCheck } from "./services/update-service";

import { protocol } from "electron";

app.commandLine.appendSwitch("disable-crashpad-reporter");
app.disableHardwareAcceleration();
app.setName("muxi-v3");

const userDataOverride = process.env.MUXI_USER_DATA_DIR;
if (userDataOverride) {
  app.setPath("userData", path.resolve(userDataOverride));
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "muxi-media",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

function createMainWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: "MUXI",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const guardNavigation = (event: Electron.Event, url: string): void => {
    if (!isTrustedRendererUrl(url)) event.preventDefault();
  };
  mainWindow.webContents.on("will-navigate", guardNavigation);
  mainWindow.webContents.on("will-redirect", guardNavigation);

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

process.on("uncaughtException", (err) => {
  log.error(`未捕获异常: ${err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log.error(`未处理的 Promise 拒绝: ${reason instanceof Error ? reason.message : String(reason)}`);
});

app.whenReady().then(async () => {
  getDatabase();
  const orphanedArtifactTemps = await cleanupWorkflowArtifactTemps();
  if (orphanedArtifactTemps > 0) log.info(`工作流产物临时文件清理: ${orphanedArtifactTemps} 个`);
  registerMediaProtocol();
  registerIpcHandlers();
  const recovery = recoverInterruptedJobs();
  const interruptedScans = recoverInterruptedScans();
  const interruptedAnalyses = recoverInterruptedAnalysisRuns();
  const interruptedWorkflows = recoverInterruptedWorkflowRuns();
  const interruptedAgentRuns = recoverInterruptedAgentRuns();
  if (recovery.markedFailed > 0 || recovery.orphanPartials > 0 || recovery.preservedOutputs > 0) {
    log.info(`重启恢复完成: failed=${recovery.markedFailed} orphans=${recovery.orphanPartials} preserved=${recovery.preservedOutputs}`);
  }
  if (interruptedScans > 0) {
    log.info(`扫描任务重启恢复: ${interruptedScans} 个中断扫描标记为可重试`);
  }
  if (interruptedAgentRuns > 0) {
    log.info(`Agent 任务重启恢复: ${interruptedAgentRuns} 个中断任务已保留历史并标记失败`);
  }
  if (interruptedWorkflows > 0) {
    log.info(`工作流重启恢复: ${interruptedWorkflows} 个中断工作流已暂停并保留阶段产物`);
  }
  if (interruptedAnalyses > 0) {
    log.info(`识别任务重启恢复: ${interruptedAnalyses} 个中断识别标记为可重试`);
  }
  createMainWindow();
  scheduleAutoUpdateCheck();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    closeDatabase();
    app.quit();
  }
});

app.on("before-quit", () => {
  closeDatabase();
});

