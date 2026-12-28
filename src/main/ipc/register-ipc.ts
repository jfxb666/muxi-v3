import { sharedJobManager } from "../duanju/job-manager";
import {
  deleteJobHistory,
  getAppSettings,
  listJobHistory,
  upsertJobHistory,
} from "../storage/app-store";
import { broadcastJobs, broadcastProgress } from "./ipc-helpers";
import { registerJobIpcHandlers } from "./register-job-ipc";
import { registerMashupIpcHandlers } from "./register-mashup-ipc";
import { registerSeriesIpcHandlers } from "./register-series-ipc";
import { registerSettingsIpcHandlers } from "./register-settings-ipc";

/**
 * IPC 统一装配入口：按领域（短剧切片 / 多源混剪 / 设置与系统）分发注册，
 * 每个处理器内部严格通过 `assertTrustedIpcSender` + Zod 契约校验。
 */
export function registerIpcHandlers(): void {
  sharedJobManager.setCallbacks({
    onJobListChanged: broadcastJobs,
    onProgress: broadcastProgress,
    onJobCheckpoint: upsertJobHistory,
    onJobTerminal: upsertJobHistory,
    onJobDismissed: deleteJobHistory,
  });
  const bootSettings = getAppSettings();
  sharedJobManager.setLimits(bootSettings.maxConcurrentAiJobs, bootSettings.maxConcurrentMediaJobs);
  try {
    sharedJobManager.hydrateFromStore(listJobHistory(30));
  } catch {
    // ignore job history hydration errors on first boot
  }

  registerSettingsIpcHandlers();
  registerJobIpcHandlers();
  registerSeriesIpcHandlers();
  registerMashupIpcHandlers();
}
