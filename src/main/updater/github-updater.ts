import fs from "node:fs";
import path from "node:path";
import type {
  UpdateCheckResultDto,
  UpdateDownloadProgressDto,
  UpdateDownloadResultDto,
  UpdateInstallerAssetDto,
} from "../../shared/duanju-ipc";
import { resolveDataDir } from "../storage/app-store";
import { logDiagnostic } from "../storage/diagnostic-log";

export const GITHUB_REPO_OWNER = "jfxb666";
export const GITHUB_REPO_NAME = "muxi-v3";
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases`;

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

function parseSemverTuple(raw: string): [number, number, number] {
  const cleaned = (raw || "").trim().replace(/^v/i, "").split("-")[0];
  const parts = cleaned.split(".").map((n) => {
    const v = Number.parseInt(n, 10);
    return Number.isFinite(v) && v >= 0 ? v : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/**
 * 严格 Semver 比较（忽略前导 v 与 pre-release 后缀）：a > b 返回 1，相等返回 0，a < b 返回 -1。
 */
export function compareSemver(a: string, b: string): number {
  const [aMaj, aMin, aPat] = parseSemverTuple(a);
  const [bMaj, bMin, bPat] = parseSemverTuple(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

export function classifyUpdateTier(
  currentVersion: string,
  latestVersion: string,
): "major" | "minor" | "patch" {
  const [cMaj, cMin] = parseSemverTuple(currentVersion);
  const [lMaj, lMin] = parseSemverTuple(latestVersion);
  if (lMaj > cMaj) return "major";
  if (lMin > cMin) return "minor";
  return "patch";
}

/**
 * 严格白名单校验更新包下载地址，仅允许官方 GitHub Releases HTTPS 域名，严防任意 URL 下载风险。
 */
export function isAllowedGitHubDownloadUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function isAllowedGitHubReleasePageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return (
      u.protocol === "https:" &&
      u.hostname.toLowerCase() === "github.com" &&
      u.pathname.toLowerCase().startsWith(`/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`.toLowerCase())
    );
  } catch {
    return false;
  }
}

interface RawGitHubAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface RawGitHubRelease {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  assets?: RawGitHubAsset[];
}

export function selectInstallerAsset(
  assets: RawGitHubAsset[] | undefined,
): UpdateInstallerAssetDto | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const valid = assets.filter(
    (a): a is Required<Pick<RawGitHubAsset, "name" | "browser_download_url">> & { size?: number } =>
      typeof a?.name === "string" &&
      typeof a?.browser_download_url === "string" &&
      isAllowedGitHubDownloadUrl(a.browser_download_url),
  );
  const preferred =
    valid.find((a) => /^MUXI-Setup-.*\.exe$/i.test(a.name)) ??
    valid.find((a) => /\.exe$/i.test(a.name));
  if (!preferred) return null;
  return {
    name: preferred.name,
    downloadUrl: preferred.browser_download_url,
    sizeBytes: Number(preferred.size ?? 0) || 0,
  };
}

/**
 * 通过 GitHub Releases API 检查最新版本、更新类型与更新说明（10s 超时，无网或尚未发布 Release 时优雅降级绝不报错崩溃）。
 */
export async function checkForGitHubUpdates(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UpdateCheckResultDto> {
  const checkedAt = new Date().toISOString();
  const cleanCurrent = (currentVersion || "1.2.0").replace(/^v/i, "");
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": `MUXI-Desktop/${cleanCurrent}`,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    let release: RawGitHubRelease | null = null;
    const latestUrl = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;
    const resp = await fetchImpl(latestUrl, { headers, signal: controller.signal });

    if (resp.ok) {
      release = (await resp.json()) as RawGitHubRelease;
    } else if (resp.status === 404) {
      const listResp = await fetchImpl(
        `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases?per_page=5`,
        { headers, signal: controller.signal },
      );
      if (listResp.ok) {
        const list = (await listResp.json()) as RawGitHubRelease[];
        release = Array.isArray(list) ? list.find((r) => !r.draft) ?? null : null;
      }
      if (!release) {
        return {
          status: "no_release_yet",
          currentVersion: cleanCurrent,
          latestVersion: cleanCurrent,
          hasUpdate: false,
          updateTier: "patch",
          releaseName: `v${cleanCurrent}`,
          publishedAt: null,
          releaseNotes: "当前 GitHub 仓库尚未发布正式 Release 安装包，待发布后即可自动检测更新。",
          releasePageUrl: GITHUB_RELEASES_URL,
          installerAsset: null,
          checkedAt,
        };
      }
    } else {
      throw new Error(`GitHub API 返回 HTTP ${resp.status}`);
    }

    const latestVersion = (release?.tag_name || release?.name || cleanCurrent).replace(/^v/i, "");
    const hasUpdate = compareSemver(latestVersion, cleanCurrent) > 0;
    const updateTier = classifyUpdateTier(cleanCurrent, latestVersion);
    const installerAsset = selectInstallerAsset(release?.assets);
    const releasePageUrl =
      release?.html_url && isAllowedGitHubReleasePageUrl(release.html_url)
        ? release.html_url
        : GITHUB_RELEASES_URL;

    return {
      status: hasUpdate ? "update_available" : "up_to_date",
      currentVersion: cleanCurrent,
      latestVersion,
      hasUpdate,
      updateTier,
      releaseName: release?.name?.trim() || `MUXI v${latestVersion}`,
      publishedAt: release?.published_at ?? null,
      releaseNotes:
        release?.body?.trim() ||
        (hasUpdate ? "本次发布包含新功能与稳定性优化，点击前往 GitHub 查看详情。" : "当前已是最新版本。"),
      releasePageUrl,
      installerAsset,
      checkedAt,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logDiagnostic("warn", "github-updater", `检查 GitHub 更新失败: ${msg}`);
    return {
      status: "error",
      currentVersion: cleanCurrent,
      latestVersion: cleanCurrent,
      hasUpdate: false,
      updateTier: "patch",
      releaseName: `v${cleanCurrent}`,
      publishedAt: null,
      releaseNotes: "",
      releasePageUrl: GITHUB_RELEASES_URL,
      installerAsset: null,
      checkedAt,
      errorMessage: msg.includes("abort")
        ? "连接 GitHub 超时，请检查网络或稍后重试"
        : `检查更新失败：${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 流式下载 GitHub Release 的 Windows NSIS 安装包，并调用系统打开启动无缝覆盖升级。
 */
export async function downloadAndLaunchGitHubUpdate(options: {
  downloadUrl: string;
  fileName: string;
  onProgress?: (evt: UpdateDownloadProgressDto) => void;
  launchFile: (filePath: string) => Promise<string>;
}): Promise<UpdateDownloadResultDto> {
  if (!isAllowedGitHubDownloadUrl(options.downloadUrl)) {
    throw new Error("更新包地址不在官方 GitHub Releases 白名单内，已拒绝下载");
  }

  const safeName =
    options.fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100) || "MUXI-Setup-Update.exe";
  if (!safeName.toLowerCase().endsWith(".exe")) {
    throw new Error("仅允许自动下载并启动 Windows .exe 安装程序");
  }

  const updatesDir = path.join(resolveDataDir(), "updates");
  fs.mkdirSync(updatesDir, { recursive: true });
  const destPath = path.join(updatesDir, safeName);
  const partPath = `${destPath}.part`;

  options.onProgress?.({
    percent: 2,
    downloadedBytes: 0,
    totalBytes: 0,
    message: `正在连接 GitHub 下载 ${safeName}…`,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000);
  try {
    const resp = await fetch(options.downloadUrl, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "MUXI-Desktop-Updater" },
    });
    if (!resp.ok || !resp.body) {
      throw new Error(`下载更新包失败：HTTP ${resp.status}`);
    }
    const totalBytes = Number(resp.headers.get("content-length") || 0);
    const reader = resp.body.getReader();
    const out = fs.createWriteStream(partPath);
    let downloadedBytes = 0;
    let lastEmitMs = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          downloadedBytes += value.byteLength;
          out.write(Buffer.from(value));
          const now = Date.now();
          if (now - lastEmitMs > 200) {
            lastEmitMs = now;
            const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 50;
            const mbDone = (downloadedBytes / (1024 * 1024)).toFixed(1);
            const mbTot = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : " MB";
            options.onProgress?.({
              percent: pct,
              downloadedBytes,
              totalBytes,
              message: `正在下载新版本安装包（${mbDone}${mbTot}）`,
            });
          }
        }
      }
      await new Promise<void>((res, rej) => {
        out.end(() => res());
        out.on("error", rej);
      });
    } catch (err) {
      out.destroy();
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        // ignore
      }
      throw err;
    }

    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    fs.renameSync(partPath, destPath);

    options.onProgress?.({
      percent: 100,
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
      message: "下载完成，正在启动安装向导…",
    });

    const openErr = await options.launchFile(destPath);
    return {
      ok: !openErr,
      filePath: destPath,
      launched: !openErr,
      message: openErr
        ? `安装包已下载至 ${destPath}，但未能自动启动：${openErr}`
        : `已启动 ${safeName} 安装向导，请按提示完成覆盖升级`,
    };
  } finally {
    clearTimeout(timer);
  }
}
