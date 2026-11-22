import { sanitizeLogMessage } from "./logger";

export type UpdatePhase =
  | "disabled"
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface UpdateStatus {
  currentVersion: string;
  isPackaged: boolean;
  hasToken: boolean;
  phase: UpdatePhase;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  progressPercent: number | null;
  transferredBytes: number | null;
  totalBytes: number | null;
  message: string;
  error: string | null;
  canCheck: boolean;
  canDownload: boolean;
  canInstall: boolean;
}

export interface UpdateFeedOptions {
  provider: "github";
  owner: string;
  repo: string;
  private: true;
  token: string;
}

export interface UpdateInfoLike {
  version: string;
  releaseDate?: string;
  releaseNotes?: string | Array<{ note?: string; version?: string }> | null;
}

export interface ProgressInfoLike {
  percent: number;
  transferred: number;
  total: number;
}

export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  fullChangelog: boolean;
  logger: unknown;
  setFeedURL(options: UpdateFeedOptions): void;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface UpdateLoggerLike {
  info(message?: unknown): void;
  warn(message?: unknown): void;
  error(message?: unknown): void;
  debug?(message?: unknown): void;
}

export interface UpdateCoreOptions {
  isPackaged: boolean;
  currentVersion: string;
  owner: string;
  repo: string;
  updater: UpdaterLike;
  logger: UpdateLoggerLike;
}

export interface UpdateCore {
  getStatus(hasToken: boolean): UpdateStatus;
  check(token: string | null): Promise<UpdateStatus>;
  download(): Promise<UpdateStatus>;
  install(): UpdateStatus;
}

function errorMessage(error: unknown): string {
  // C-04：更新状态 error 经 IPC 返回 UI 并写入数据库，来源异常时必须先脱敏。
  const text = error instanceof Error ? error.message : String(error);
  return sanitizeLogMessage(text);
}

function normalizeReleaseNotes(notes: UpdateInfoLike["releaseNotes"]): string | null {
  if (typeof notes === "string") return notes.trim() || null;
  if (Array.isArray(notes)) {
    const text = notes
      .map((item) => item.note?.trim())
      .filter((value): value is string => Boolean(value))
      .join("\n\n");
    return text || null;
  }
  return null;
}

export function createUpdateCore(options: UpdateCoreOptions): UpdateCore {
  const { isPackaged, currentVersion, owner, repo, updater, logger } = options;
  let phase: UpdatePhase = isPackaged ? "idle" : "disabled";
  let availableVersion: string | null = null;
  let releaseDate: string | null = null;
  let releaseNotes: string | null = null;
  let progressPercent: number | null = null;
  let transferredBytes: number | null = null;
  let totalBytes: number | null = null;
  let message = isPackaged ? "尚未检查更新。" : "开发模式不连接更新源；请安装打包版后使用自动更新。";
  let error: string | null = null;

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.fullChangelog = false;
  updater.logger = logger;

  const status = (hasToken: boolean): UpdateStatus => ({
    currentVersion,
    isPackaged,
    hasToken,
    phase,
    availableVersion,
    releaseDate,
    releaseNotes,
    progressPercent,
    transferredBytes,
    totalBytes,
    message,
    error,
    canCheck: isPackaged && hasToken && phase !== "checking" && phase !== "downloading",
    canDownload: isPackaged && (phase === "available" || (phase === "error" && availableVersion !== null)),
    canInstall: isPackaged && phase === "downloaded",
  });

  updater.on("checking-for-update", () => {
    phase = "checking";
    message = "正在检查更新…";
    error = null;
  });

  updater.on("update-available", (...args: unknown[]) => {
    const info = args[0] as UpdateInfoLike;
    phase = "available";
    availableVersion = info?.version ?? null;
    releaseDate = info?.releaseDate ?? null;
    releaseNotes = normalizeReleaseNotes(info?.releaseNotes);
    progressPercent = null;
    transferredBytes = null;
    totalBytes = null;
    message = availableVersion ? `发现新版本 v${availableVersion}，可手动下载。` : "发现新版本，可手动下载。";
    error = null;
  });

  updater.on("update-not-available", (...args: unknown[]) => {
    const info = args[0] as UpdateInfoLike;
    phase = "not-available";
    availableVersion = info?.version ?? null;
    message = "当前已是最新版本。";
    error = null;
  });

  updater.on("download-progress", (...args: unknown[]) => {
    const info = args[0] as ProgressInfoLike;
    phase = "downloading";
    progressPercent = Number.isFinite(info?.percent) ? info.percent : null;
    transferredBytes = Number.isFinite(info?.transferred) ? info.transferred : null;
    totalBytes = Number.isFinite(info?.total) ? info.total : null;
    message = progressPercent === null ? "正在下载更新…" : `正在下载更新：${Math.round(progressPercent)}%`;
    error = null;
  });

  updater.on("update-downloaded", (...args: unknown[]) => {
    const info = args[0] as UpdateInfoLike;
    phase = "downloaded";
    availableVersion = info?.version ?? availableVersion;
    progressPercent = 100;
    message = "更新已下载，点击安装后会启动安装程序。";
    error = null;
  });

  updater.on("error", (...args: unknown[]) => {
    const failure = errorMessage(args[0] ?? "更新失败");
    phase = "error";
    error = failure;
    message = "更新检查或下载失败。";
    logger.error(`[updater] ${failure}`);
  });

  return {
    getStatus: status,
    async check(token: string | null) {
      if (!isPackaged) {
        phase = "disabled";
        message = "开发模式不连接更新源；请安装打包版后使用自动更新。";
        error = null;
        return status(Boolean(token));
      }
      if (!token) {
        phase = "error";
        message = "私有 GitHub 仓库需要配置 Token 后才能检查更新。";
        error = "未配置 GitHub Token。";
        return status(false);
      }
      if (phase === "downloading") {
        message = "更新正在下载，请等待下载结束。";
        return status(true);
      }
      try {
        updater.setFeedURL({ provider: "github", owner, repo, private: true, token });
        phase = "checking";
        message = "正在检查更新…";
        error = null;
        await updater.checkForUpdates();
      } catch (failure) {
        phase = "error";
        error = errorMessage(failure);
        message = "更新检查失败。";
        logger.error(`[updater] ${error}`);
      }
      return status(true);
    },
    async download() {
      if (!isPackaged) {
        phase = "disabled";
        message = "开发模式不下载更新；请安装打包版。";
        error = null;
        return status(false);
      }
      if (phase !== "available" && !(phase === "error" && availableVersion !== null)) {
        phase = "error";
        error = "当前没有可下载的更新。";
        message = "下载失败。";
        return status(true);
      }
      try {
        phase = "downloading";
        progressPercent = 0;
        message = "正在下载更新…";
        error = null;
        await updater.downloadUpdate();
      } catch (failure) {
        phase = "error";
        error = errorMessage(failure);
        message = "更新下载失败。";
        logger.error(`[updater] ${error}`);
      }
      return status(true);
    },
    install() {
      if (!isPackaged) {
        phase = "disabled";
        message = "开发模式不安装更新；请安装打包版。";
        error = null;
        return status(false);
      }
      if (phase !== "downloaded") {
        phase = "error";
        error = "更新尚未下载完成。";
        message = "安装失败。";
        return status(true);
      }
      message = "正在启动安装程序…";
      error = null;
      updater.quitAndInstall(false, true);
      return status(true);
    },
  };
}
