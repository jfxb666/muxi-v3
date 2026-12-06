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
import { registerShortDramaWorkflowExecutors } from "./workflows/short-drama-batch/executors";
import { getAutoDriverConfig, startAutoDriver, stopAutoDriver } from "./workflows/auto-driver";
import { startDeliveryDriver, stopDeliveryDriver } from "./services/delivery-driver";
import { abortAllRunningDeliveries } from "./services/delivery-service";
import * as projectService from "./services/project-service";
import { listWorkflowRuns } from "./workflows/workflow-service";
import { cleanupWorkflowArtifactTemps } from "./workflows/artifact-store";
import { recoverInterruptedAgentRuns } from "./ai/agent-run-store";
import { pruneAgentUsageEvents } from "./ai/agent-usage-store";
import { restoreDeveloperWorkspace } from "./ai/developer-agent";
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

// Artifact locking is process-local, so one main process must own this userData.
const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (hasSingleInstanceLock) {
protocol.registerSchemesAsPrivileged([
  {
    scheme: "muxi-media",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

let mainWindow: BrowserWindow | null = null;
let pendingSecondInstanceFocus = false;
let startupComplete = false;

function focusMainWindow(): void {
  if (!mainWindow) {
    if (startupComplete) createMainWindow();
    else {
      pendingSecondInstanceFocus = true;
      return;
    }
  }
  const window = mainWindow;
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.focus();
  pendingSecondInstanceFocus = false;
}

function createMainWindow(): void {
  const window = new BrowserWindow({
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

  mainWindow = window;
  window.on("closed", () => { mainWindow = null; });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const guardNavigation = (event: Electron.Event, url: string): void => {
    if (!isTrustedRendererUrl(url)) event.preventDefault();
  };
  window.webContents.on("will-navigate", guardNavigation);
  window.webContents.on("will-redirect", guardNavigation);

  if (process.env.VITE_DEV_SERVER_URL) {
    window.loadURL(process.env.VITE_DEV_SERVER_URL);
    window.webContents.openDevTools({ mode: "detach" });
  } else {
    window.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

app.on("second-instance", focusMainWindow);

process.on("uncaughtException", (err) => {
  log.error(`未捕获异常: ${err.message}`);
});

process.on("unhandledRejection", (reason) => {
  log.error(`未处理的 Promise 拒绝: ${reason instanceof Error ? reason.message : String(reason)}`);
});

app.whenReady().then(async () => {
  getDatabase();
  await restoreDeveloperWorkspace();
  registerShortDramaWorkflowExecutors();
  const orphanedArtifactTemps = await cleanupWorkflowArtifactTemps();
  if (orphanedArtifactTemps > 0) log.info(`工作流产物临时文件清理: ${orphanedArtifactTemps} 个`);
  try {
    const prunedUsageEvents = pruneAgentUsageEvents(getDatabase());
    if (prunedUsageEvents.deleted > 0) log.info(`Agent 用量明细清理: ${prunedUsageEvents.deleted} 行`);
  } catch (error) {
    log.error(`Agent 用量明细清理失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  registerMediaProtocol();
  registerIpcHandlers();
  const recovery = recoverInterruptedJobs();
  const interruptedScans = recoverInterruptedScans();
  const interruptedAnalyses = recoverInterruptedAnalysisRuns();
  const interruptedWorkflows = recoverInterruptedWorkflowRuns();
  // P3：自动调度默认关闭。关闭时不悄悄把队列跑起来——重启后工作流保持"暂停"，
  // 由用户在工作流页点「继续调度」。开启后才在启动时补跑一轮，保证"重启能续跑"。
  const autoDriverConfig = getAutoDriverConfig();
  if (autoDriverConfig.enabled) {
    startAutoDriver();
    log.info(`自动调度已开启：每 ${Math.round(autoDriverConfig.intervalMs / 1000)} 秒一轮，每轮最多推进 ${autoDriverConfig.maxRunsPerRound} 个工作流`);
  } else {
    let pendingRuns = 0;
    for (const project of projectService.listProjects()) {
      pendingRuns += listWorkflowRuns(project.id).filter((run) => run.status === "queued" || run.status === "paused").length;
    }
    if (pendingRuns > 0) log.info(`有 ${pendingRuns} 个未结束的工作流；自动调度未开启，保持暂停等待手动继续`);
  }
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
  startDeliveryDriver({ log });
  startupComplete = true;
  if (pendingSecondInstanceFocus) focusMainWindow();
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
  stopDeliveryDriver();
  abortAllRunningDeliveries();
  stopAutoDriver();
  closeDatabase();
});
} else {
  app.quit();
}
