import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  type BackgroundJobDto,
  type EnvInstallProgressDto,
  IPC_CHANNELS,
  type ProgressEventDto,
  type UpdateDownloadProgressDto,
} from "../../shared/duanju-ipc";
import { assertTrustedIpcSender } from "./trusted-sender";

export function broadcastProgress(event: ProgressEventDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.progressEvent, event);
    }
  }
}

export function broadcastJobs(jobs: BackgroundJobDto[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.jobUpdateEvent, jobs);
    }
  }
}

export function broadcastEnvInstallProgress(event: EnvInstallProgressDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.envInstallProgressEvent, event);
    }
  }
}

export function broadcastUpdateDownloadProgress(event: UpdateDownloadProgressDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.updateDownloadProgressEvent, event);
    }
  }
}

export function handleTrusted<T>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, rawArg: unknown) => Promise<T> | T,
): void {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, rawArg) => {
    assertTrustedIpcSender(event);
    return handler(event, rawArg);
  });
}
