import { app } from "electron";
import { autoUpdater } from "electron-updater";
import { deleteSecret, getSecret, hasSecret, setSecret } from "./secret-store";
import { log, sanitizeLogMessage } from "./logger";
import { createUpdateCore, type UpdateCore, type UpdaterLike } from "./update-core";

export const UPDATE_TOKEN_KEY = "__github_release_token__";
const UPDATE_OWNER = "jfxb666";
const UPDATE_REPO = "muxi-v3";

let core: UpdateCore | null = null;

function logger() {
  return {
    info: (value?: unknown) => log.info(`[updater] ${sanitizeLogMessage(String(value ?? ""))}`),
    warn: (value?: unknown) => log.warn(`[updater] ${sanitizeLogMessage(String(value ?? ""))}`),
    error: (value?: unknown) => log.error(`[updater] ${sanitizeLogMessage(String(value ?? ""))}`),
    debug: (value?: unknown) => log.info(`[updater:debug] ${sanitizeLogMessage(String(value ?? ""))}`),
  };
}

function getCore(): UpdateCore {
  if (!core) {
    core = createUpdateCore({
      isPackaged: app.isPackaged,
      currentVersion: app.getVersion(),
      owner: UPDATE_OWNER,
      repo: UPDATE_REPO,
      updater: autoUpdater as unknown as UpdaterLike,
      logger: logger(),
    });
  }
  return core;
}

export function getUpdateStatus() {
  return getCore().getStatus(hasSecret(UPDATE_TOKEN_KEY));
}

export function setUpdateToken(token: string) {
  const value = token.trim();
  if (value.length < 20) throw new Error("GitHub Token 长度不正确");
  setSecret(UPDATE_TOKEN_KEY, value);
  return getUpdateStatus();
}

export function clearUpdateToken() {
  deleteSecret(UPDATE_TOKEN_KEY);
  return getUpdateStatus();
}

export async function checkForUpdates() {
  return getCore().check(getSecret(UPDATE_TOKEN_KEY));
}

export async function downloadUpdate() {
  return getCore().download();
}

export function installUpdate() {
  return getCore().install();
}

export function scheduleAutoUpdateCheck(delayMs = 8000): void {
  if (!app.isPackaged || !hasSecret(UPDATE_TOKEN_KEY)) return;
  const timer = setTimeout(() => {
    void checkForUpdates();
  }, delayMs);
  timer.unref();
}
