import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  IPC_CHANNELS,
  type IpcEventKey,
  type IpcEventPayload,
  type IpcRequest,
  type IpcRequestKey,
  type IpcResponse,
  parseIpcRequest,
} from "../../shared/duanju-ipc";
import { assertTrustedIpcSender } from "./trusted-sender";

function broadcast<K extends IpcEventKey>(key: K, payload: IpcEventPayload<K>): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS[key], payload);
  }
}

export const broadcastProgress = (event: IpcEventPayload<"progressEvent">) => broadcast("progressEvent", event);
export const broadcastJobs = (jobs: IpcEventPayload<"jobUpdateEvent">) => broadcast("jobUpdateEvent", jobs);
export const broadcastEnvInstallProgress = (event: IpcEventPayload<"envInstallProgressEvent">) =>
  broadcast("envInstallProgressEvent", event);
export const broadcastUpdateDownloadProgress = (event: IpcEventPayload<"updateDownloadProgressEvent">) =>
  broadcast("updateDownloadProgressEvent", event);

export function handleTrusted<K extends IpcRequestKey>(
  key: K,
  handler: (event: IpcMainInvokeEvent, input: IpcRequest<K>) => IpcResponse<K> | Promise<IpcResponse<K>>,
): void {
  const channel = IPC_CHANNELS[key];
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, (event, rawArg: unknown) => {
    assertTrustedIpcSender(event);
    return handler(event, parseIpcRequest(key, rawArg));
  });
}
