import { describe, expect, it, vi } from "vitest";
import {
  createUpdateCore,
  type UpdateFeedOptions,
  type UpdateLoggerLike,
  type UpdaterLike,
} from "../src/main/services/update-core";

type Listener = (...args: unknown[]) => void;

class FakeUpdater implements UpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  allowPrerelease = true;
  fullChangelog = true;
  logger: unknown = null;
  feed: UpdateFeedOptions | null = null;
  checks = 0;
  downloads = 0;
  installs: Array<{ silent: boolean | undefined; runAfter: boolean | undefined }> = [];
  private listeners = new Map<string, Listener[]>();

  setFeedURL(options: UpdateFeedOptions): void {
    this.feed = options;
  }

  async checkForUpdates(): Promise<unknown> {
    this.checks += 1;
    return null;
  }

  async downloadUpdate(): Promise<unknown> {
    this.downloads += 1;
    return null;
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.installs.push({ silent: isSilent, runAfter: isForceRunAfter });
  }

  on(event: string, listener: Listener): void {
    const current = this.listeners.get(event) ?? [];
    current.push(listener);
    this.listeners.set(event, current);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
}

function createLogger(): UpdateLoggerLike {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

const TOKEN = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";

describe("update core", () => {
  it("disables updates in development and never touches the feed", async () => {
    const updater = new FakeUpdater();
    const core = createUpdateCore({
      isPackaged: false,
      currentVersion: "0.1.1",
      owner: "jfxb666",
      repo: "muxi-v3",
      updater,
      logger: createLogger(),
    });

    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.allowPrerelease).toBe(false);
    expect(updater.fullChangelog).toBe(false);

    const initial = core.getStatus(false);
    expect(initial.phase).toBe("disabled");
    expect(initial.message).toContain("开发模式");
    expect(initial.canCheck).toBe(false);

    const checked = await core.check(TOKEN);
    expect(checked.phase).toBe("disabled");
    expect(updater.feed).toBeNull();
    expect(updater.checks).toBe(0);
  });

  it("rejects checks without a token on packaged builds", async () => {
    const updater = new FakeUpdater();
    const core = createUpdateCore({
      isPackaged: true, currentVersion: "0.1.0", owner: "jfxb666", repo: "muxi-v3", updater, logger: createLogger(),
    });

    const result = await core.check(null);
    expect(result.phase).toBe("error");
    expect(result.hasToken).toBe(false);
    expect(result.error).toContain("Token");
    expect(updater.feed).toBeNull();
    expect(updater.checks).toBe(0);
  });

  it("configures a private GitHub feed and reports available updates", async () => {
    const updater = new FakeUpdater();
    const core = createUpdateCore({
      isPackaged: true, currentVersion: "0.1.0", owner: "jfxb666", repo: "muxi-v3", updater, logger: createLogger(),
    });

    const checking = await core.check(TOKEN);
    expect(checking.phase).toBe("checking");
    expect(updater.checks).toBe(1);
    expect(updater.feed).toEqual({
      provider: "github",
      owner: "jfxb666",
      repo: "muxi-v3",
      private: true,
      token: TOKEN,
    });

    updater.emit("update-available", {
      version: "0.1.1",
      releaseDate: "2026-11-20T00:00:00.000Z",
      releaseNotes: "修复若干问题",
    });

    const available = core.getStatus(true);
    expect(available.phase).toBe("available");
    expect(available.availableVersion).toBe("0.1.1");
    expect(available.releaseNotes).toBe("修复若干问题");
    expect(available.canDownload).toBe(true);
    expect(available.canInstall).toBe(false);
  });

  it("tracks download progress and only installs after download completion", async () => {
    const updater = new FakeUpdater();
    const core = createUpdateCore({
      isPackaged: true, currentVersion: "0.1.0", owner: "jfxb666", repo: "muxi-v3", updater, logger: createLogger(),
    });

    await core.check(TOKEN);
    updater.emit("update-available", { version: "0.1.1" });

    const early = core.install();
    expect(early.phase).toBe("error");
    expect(early.canInstall).toBe(false);
    expect(updater.installs).toHaveLength(0);

    await core.download();
    expect(updater.downloads).toBe(1);

    updater.emit("download-progress", { percent: 42.6, transferred: 100, total: 200 });
    const downloading = core.getStatus(true);
    expect(downloading.phase).toBe("downloading");
    expect(downloading.progressPercent).toBeCloseTo(42.6);
    expect(downloading.message).toContain("43%");

    updater.emit("update-downloaded", { version: "0.1.1" });
    const downloaded = core.getStatus(true);
    expect(downloaded.phase).toBe("downloaded");
    expect(downloaded.progressPercent).toBe(100);
    expect(downloaded.canInstall).toBe(true);

    const installed = core.install();
    expect(installed.message).toContain("安装");
    expect(updater.installs).toEqual([{ silent: false, runAfter: true }]);
  });

  it("reports not-available and error states without pretending success", async () => {
    const updater = new FakeUpdater();
    const logger = createLogger();
    const core = createUpdateCore({
      isPackaged: true, currentVersion: "0.1.0", owner: "jfxb666", repo: "muxi-v3", updater, logger,
    });

    await core.check(TOKEN);
    updater.emit("update-not-available", { version: "0.1.0" });
    const latest = core.getStatus(true);
    expect(latest.phase).toBe("not-available");
    expect(latest.message).toContain("最新");
    expect(latest.canDownload).toBe(false);

    updater.emit("error", new Error("network unreachable"));
    const failed = core.getStatus(true);
    expect(failed.phase).toBe("error");
    expect(failed.error).toBe("network unreachable");
    expect(failed.canInstall).toBe(false);
    expect(logger.error).toHaveBeenCalled();
  });

  it("redacts sensitive fragments in update status errors (C-04)", async () => {
    const updater = new FakeUpdater();
    const logger = createLogger();
    const core = createUpdateCore({
      isPackaged: true, currentVersion: "0.1.0", owner: "jfxb666", repo: "muxi-v3", updater, logger,
    });

    await core.check("synthetic-readonly-token");
    updater.emit("error", new Error("download failed with sk-synthetic-abcdef1234567890"));
    const failed = core.getStatus(true);
    expect(failed.phase).toBe("error");
    expect(failed.error).not.toContain("sk-synthetic-abcdef1234567890");
    expect(failed.error).toContain("sk-***REDACTED***");
    expect(logger.error).toHaveBeenCalled();
  });

  it("allows retrying a download after a transient error", async () => {
    const updater = new FakeUpdater();
    const core = createUpdateCore({
      isPackaged: true, currentVersion: "0.1.0", owner: "jfxb666", repo: "muxi-v3", updater, logger: createLogger(),
    });

    await core.check(TOKEN);
    updater.emit("update-available", { version: "0.1.1" });
    await core.download();
    updater.emit("error", new Error("connection reset"));

    const failed = core.getStatus(true);
    expect(failed.phase).toBe("error");
    expect(failed.canDownload).toBe(true);

    await core.download();
    expect(updater.downloads).toBe(2);
  });
});
