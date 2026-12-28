import { execFile } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  UpdateCheckResultDto,
  UpdateDownloadProgressDto,
  UpdateDownloadResultDto,
  UpdateInstallerAssetDto,
} from "../../shared/duanju-ipc";
import { systemFetch } from "../net/system-fetch";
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
    if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
    if (u.hostname === "github.com") return u.href.startsWith(GITHUB_RELEASES_URL + "/download/");
    const host = u.hostname.toLowerCase();
    return ALLOWED_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function isAllowedGitHubReleasePageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) return false;
    const page = u.origin + u.pathname.replace(/\/$/, "");
    return page === GITHUB_RELEASES_URL || page.startsWith(GITHUB_RELEASES_URL + "/tag/");
  } catch {
    return false;
  }
}

function requireExpectedSha256(raw: string | null | undefined): string {
  const normalized = raw?.trim().toLowerCase() ?? "";
  if (!normalized) {
    throw new Error("SHA-256 校验值缺失，已拒绝自动安装。请打开 Release 页面手动确认安装包。");
  }
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new Error("SHA-256 校验值格式无效，已拒绝自动安装。请重新检查 Release 资产。");
  }
  return normalized;
}

interface RawGitHubAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
  digest?: string | null;
}

interface RawGitHubRelease {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: RawGitHubAsset[];
}

function isOfficialInstaller(name: string, url: string, releaseVersion?: string): boolean {
  const version = /^MUXI-Setup-(\d+\.\d+\.\d+)\.exe$/.exec(name)?.[1];
  if (!version || (releaseVersion && version !== releaseVersion)) return false;
  return url === GITHUB_RELEASES_URL + "/download/v" + version + "/" + name;
}

export function selectInstallerAsset(
  assets: RawGitHubAsset[] | undefined,
  releaseVersion?: string,
): UpdateInstallerAssetDto | null {
  if (!Array.isArray(assets)) return null;
  const preferred = assets.find((asset) =>
    asset?.name && asset.browser_download_url &&
    isOfficialInstaller(asset.name, asset.browser_download_url, releaseVersion),
  );
  if (!preferred?.name || !preferred.browser_download_url) return null;
  return {
    name: preferred.name,
    downloadUrl: preferred.browser_download_url,
    sizeBytes: Number(preferred.size ?? 0) || 0,
    expectedSha256: null,
  };
}

/**
 * 从 SHA256SUMS.txt 附件或 Release 正文中提取目标安装包的 64 位 SHA-256 期望摘要。
 */
export function extractExpectedSha256(
  releaseBody: string | undefined,
  assetName: string,
  checksumText?: string,
  assetDigest?: string | null,
): string | null {
  const hashes = new Set<string>();
  if (checksumText !== undefined) {
    const lines = checksumText.trim().split(/\r?\n/);
    if (lines.length === 1 && /^[a-f\d]{64}$/i.test(lines[0])) hashes.add(lines[0].toLowerCase());
    for (const line of lines) {
      const match = /^([a-f\d]{64})\s+\*?(.+)$/i.exec(line.trim());
      if (match?.[2] === assetName) hashes.add(match[1].toLowerCase());
    }
    if (hashes.size !== 1) return null;
  }
  for (const line of releaseBody?.split(/\r?\n/) ?? []) {
    const names = line.match(/[\w.-]+\.exe\b/gi);
    if (names && (names.length !== 1 || names[0] !== assetName)) continue;
    const hash = names
      ? line.match(/\b([a-f\d]{64})\b/i)
      : line.trim().match(/^sha-?256\s*[:=]\s*\x60?([a-f\d]{64})\x60?$/i);
    if (hash) hashes.add(hash[1].toLowerCase());
  }
  if (assetDigest != null) {
    const digest = /^sha256:([a-f\d]{64})$/i.exec(assetDigest);
    if (!digest) return null;
    hashes.add(digest[1].toLowerCase());
  }
  return hashes.size === 1 ? [...hashes][0] : null;
}

async function fetchReleaseAsset(
  fetchImpl: typeof fetch, url: string, init: RequestInit,
): Promise<Response> {
  for (let hop = 0; hop <= 5; hop++) {
    if (!isAllowedGitHubDownloadUrl(url)) throw new Error("拒绝非 GitHub 资产重定向");
    const response = await fetchImpl(url, { ...init, redirect: "manual" });
    if (response.url && !isAllowedGitHubDownloadUrl(response.url)) {
      await response.body?.cancel();
      throw new Error("拒绝非 GitHub 资产重定向");
    }
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("GitHub 资产重定向地址缺失");
    url = new URL(location, url).href;
  }
  throw new Error("GitHub 资产重定向次数过多");
}

/**
 * 通过 GitHub Releases API 检查最新版本、更新类型与更新说明（10s 超时，无网或尚未发布 Release 时优雅降级绝不报错崩溃）。
 */
export async function checkForGitHubUpdates(
  currentVersion: string,
  fetchImpl: typeof fetch = systemFetch,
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
    const resp = await fetchImpl(latestUrl, { headers, signal: controller.signal, redirect: "error" });

    if (resp.ok) {
      release = (await resp.json()) as RawGitHubRelease;
    } else if (resp.status === 404) {
      const listResp = await fetchImpl(
        `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases?per_page=5`,
        { headers, signal: controller.signal, redirect: "error" },
      );
      if (listResp.ok) {
        const list = (await listResp.json()) as RawGitHubRelease[];
        release = Array.isArray(list) ? list.find((r) => !r.draft && !r.prerelease) ?? null : null;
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

    if (!release?.tag_name || !/^v\d+\.\d+\.\d+$/.test(release.tag_name) || release.draft || release.prerelease) {
      throw new Error("GitHub 正式版本标签无效");
    }
    const latestVersion = release.tag_name.slice(1);
    const hasUpdate = compareSemver(latestVersion, cleanCurrent) > 0;
    const updateTier = classifyUpdateTier(cleanCurrent, latestVersion);
    const installerAsset = selectInstallerAsset(release?.assets, latestVersion);
    if (installerAsset) {
      let checksumText: string | undefined;
      const checksumAsset = (release?.assets ?? []).find(
        (a) =>
          typeof a?.name === "string" &&
          typeof a?.browser_download_url === "string" &&
          a.browser_download_url === GITHUB_RELEASES_URL + "/download/v" + latestVersion + "/" + a.name &&
          (a.name.toLowerCase() === "sha256sums.txt" ||
            a.name.toLowerCase() === `${installerAsset.name.toLowerCase()}.sha256` ||
            a.name.toLowerCase() === "checksums.txt"),
      );
      if (checksumAsset?.browser_download_url) {
        // A listed checksum is mandatory even when the release body contains a hash.
        checksumText = "";
        try {
          const sumResp = await fetchReleaseAsset(fetchImpl, checksumAsset.browser_download_url, {
            headers: { "User-Agent": `MUXI-Desktop/${cleanCurrent}` },
            signal: controller.signal,
          });
          if (sumResp.ok) {
            checksumText = await sumResp.text();
          }
        } catch {
          // Keep manual release viewing available when the checksum cannot be fetched.
        }
      }
      installerAsset.expectedSha256 = extractExpectedSha256(
        release?.body,
        installerAsset.name,
        checksumText,
        release.assets?.find((asset) => asset?.browser_download_url === installerAsset.downloadUrl)?.digest,
      );
    }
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

/** 仅允许有效的 Authenticode 签名。已签名版本还要求安装包与本应用的发布者一致。 */
export async function verifyWindowsInstaller(filePath: string): Promise<void> {
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$installer = Get-AuthenticodeSignature -LiteralPath $env:MUXI_UPDATE_FILE",
    "if ($installer.Status -ne 'Valid') { exit 1 }",
    "$app = Get-AuthenticodeSignature -LiteralPath $env:MUXI_CURRENT_APP",
    "if ($app.Status -ne 'NotSigned' -and ($app.Status -ne 'Valid' -or $installer.SignerCertificate.Subject -ne $app.SignerCertificate.Subject)) { exit 2 }",
  ].join("\n");
  try {
    await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, MUXI_UPDATE_FILE: filePath, MUXI_CURRENT_APP: process.execPath },
      timeout: 30_000,
      windowsHide: true,
    });
  } catch {
    throw new Error("安装包 Authenticode 签名或发布者校验失败，已中止安装");
  }
}

export async function downloadAndLaunchGitHubUpdate(options: {
  downloadUrl: string;
  fileName: string;
  expectedSha256?: string | null;
  fetchImpl?: typeof fetch;
  onProgress?: (evt: UpdateDownloadProgressDto) => void;
  launchFile: (filePath: string) => Promise<string>;
}): Promise<UpdateDownloadResultDto> {
  if (!isOfficialInstaller(options.fileName, options.downloadUrl)) {
    throw new Error("更新包地址不在官方 GitHub Releases 白名单内，已拒绝下载");
  }
  const expectedSha256 = requireExpectedSha256(options.expectedSha256);

  const safeName = options.fileName;
  const updatesDir = path.join(resolveDataDir(), "updates");
  fs.mkdirSync(updatesDir, { recursive: true });
  const downloadDir = fs.mkdtempSync(path.join(updatesDir, "release-"));
  const destPath = path.join(downloadDir, safeName);
  const partPath = destPath + ".part";

  options.onProgress?.({
    percent: 2,
    downloadedBytes: 0,
    totalBytes: 0,
    message: `正在连接 GitHub 下载 ${safeName}…`,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000);
  const fetchFn = options.fetchImpl ?? systemFetch;
  try {
    const resp = await fetchReleaseAsset(fetchFn, options.downloadUrl, {
      signal: controller.signal,
      headers: { "User-Agent": "MUXI-Desktop-Updater" },
    });
    if (!resp.ok || !resp.body) {
      throw new Error(`下载更新包失败：HTTP ${resp.status}`);
    }
    const totalBytes = Number(resp.headers.get("content-length") || 0);
    const hasher = crypto.createHash("sha256");
    let downloadedBytes = 0;
    let lastEmitMs = 0;
    const reader = resp.body.getReader();
    async function* chunks() {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          downloadedBytes += value.byteLength;
          hasher.update(value);
          yield value;
          const now = Date.now();
          if (now - lastEmitMs < 200) continue;
          lastEmitMs = now;
          const mbDone = (downloadedBytes / (1024 * 1024)).toFixed(1);
          options.onProgress?.({
            percent: totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 50,
            downloadedBytes,
            totalBytes,
            message: "正在下载新版本安装包（" + mbDone + " MB）",
          });
        }
      } finally {
        reader.releaseLock();
      }
    }
    await pipeline(chunks(), fs.createWriteStream(partPath, { flags: "wx" }), { signal: controller.signal });
    const actualSha256 = hasher.digest("hex").toLowerCase();
    if (actualSha256 !== expectedSha256) {
      logDiagnostic("error", "github-updater", "安装包 SHA-256 校验不匹配，已拦截启动", {
        expected: expectedSha256.slice(0, 16),
        actual: actualSha256.slice(0, 16),
      });
      throw new Error("安装包 SHA-256 校验失败（文件可能损坏或被篡改），已中止安装");
    }

    fs.renameSync(partPath, destPath);

    options.onProgress?.({
      percent: 100,
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
      message: "SHA-256 校验通过，正在验证 Windows 签名…",
    });

    const openErr = await options.launchFile(destPath);
    return {
      ok: !openErr,
      filePath: destPath,
      launched: !openErr,
      sha256: actualSha256,
      message: openErr
        ? `安装包已下载至 ${destPath}，但未能自动启动：${openErr}`
        : `已启动 ${safeName} 安装向导（SHA-256 校验通过），请按提示完成覆盖升级`,
    };
  } catch (error) {
    controller.abort();
    await fs.promises.rm(downloadDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
