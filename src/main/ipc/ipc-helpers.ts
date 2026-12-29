import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  IPC_CHANNELS,
  type IpcEventKey,
  type IpcEventPayload,
  type IpcRequest,
  type IpcRequestKey,
  type IpcResponse,
  type UiErrorDto,
  parseIpcRequest,
  toSafeUiError,
} from "../../shared/duanju-ipc";
import { logDiagnostic } from "../storage/diagnostic-log";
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

class IpcHandlerError extends Error implements UiErrorDto {
  readonly code: UiErrorDto["code"];
  readonly safeMessage: string;
  readonly diagnosticId: string;
  readonly retryable: boolean;

  constructor(dto: UiErrorDto) {
    // Electron may forward only the message across invoke().
    super(dto.safeMessage);
    this.code = dto.code;
    this.safeMessage = dto.safeMessage;
    this.diagnosticId = dto.diagnosticId;
    this.retryable = dto.retryable;
  }
}

export function handleTrusted<K extends IpcRequestKey>(
  key: K,
  handler: (event: IpcMainInvokeEvent, input: IpcRequest<K>) => IpcResponse<K> | Promise<IpcResponse<K>>,
): void {
  const channel = IPC_CHANNELS[key];
  const fail = (err: unknown): never => {
    const dto = toSafeUiError(err);
    logDiagnostic("error", "ipc", dto.safeMessage, { channel: key, ...dto });
    throw new IpcHandlerError(dto);
  };
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, (event, rawArg: unknown) => {
    assertTrustedIpcSender(event);
    const input = parseIpcRequest(key, rawArg);
    try {
      const result = handler(event, input);
      return result instanceof Promise ? result.catch(fail) : result;
    } catch (err) {
      return fail(err);
    }
  });
}
