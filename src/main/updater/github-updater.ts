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
): string | null {
  const escapedName = assetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (checksumText) {
    // Format: "<64hex>  MUXI-Setup-1.3.0.exe" or "<64hex> *MUXI-Setup-1.3.0.exe"
    const namedRe = new RegExp(`\\b([0-9a-fA-F]{64})\\s+\\*?[^\\r\\n]*${escapedName}\\b`, "i");
    const mNamed = checksumText.match(namedRe);
    if (mNamed?.[1]) return mNamed[1].toLowerCase();
    // Single-hash file (e.g. MUXI-Setup-1.3.0.exe.sha256)
    const lines = checksumText.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 1) {
      const mSingle = lines[0].match(/\b([0-9a-fA-F]{64})\b/);
      if (mSingle?.[1]) return mSingle[1].toLowerCase();
    }
  }
  if (releaseBody) {
    const bodyNamed = releaseBody.match(
      new RegExp(`${escapedName}[^\\r\\n]*?([0-9a-fA-F]{64})|([0-9a-fA-F]{64})[^\\r\\n]*?${escapedName}`, "i"),
    );
    const hit = bodyNamed?.[1] || bodyNamed?.[2];
    if (hit) return hit.toLowerCase();
    const generic = releaseBody.match(/sha-?256\s*[:=]\s*`?([0-9a-fA-F]{64})`?/i);
    if (generic?.[1]) return generic[1].toLowerCase();
  }
  return null;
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
    if (installerAsset) {
      let checksumText: string | undefined;
      const checksumAsset = (release?.assets ?? []).find(
        (a) =>
          typeof a?.name === "string" &&
          typeof a?.browser_download_url === "string" &&
          isAllowedGitHubDownloadUrl(a.browser_download_url) &&
          (a.name.toLowerCase() === "sha256sums.txt" ||
            a.name.toLowerCase() === `${installerAsset.name.toLowerCase()}.sha256` ||
            a.name.toLowerCase() === "checksums.txt"),
      );
      if (checksumAsset?.browser_download_url) {
        try {
          const sumResp = await fetchImpl(checksumAsset.browser_download_url, {
            headers: { "User-Agent": `MUXI-Desktop/${cleanCurrent}` },
            signal: controller.signal,
          });
          if (sumResp.ok) {
            checksumText = await sumResp.text();
          }
        } catch {
          // Best-effort checksum lookup; fallback to release body
        }
      }
      installerAsset.expectedSha256 = extractExpectedSha256(
        release?.body,
        installerAsset.name,
        checksumText,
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

/**
 * 流式下载 GitHub Release 的 Windows NSIS 安装包，并调用系统打开启动无缝覆盖升级。
 */
export async function downloadAndLaunchGitHubUpdate(options: {
  downloadUrl: string;
  fileName: string;
  expectedSha256?: string | null;
  fetchImpl?: typeof fetch;
  onProgress?: (evt: UpdateDownloadProgressDto) => void;
  launchFile: (filePath: string) => Promise<string>;
}): Promise<UpdateDownloadResultDto> {
  if (!isAllowedGitHubDownloadUrl(options.downloadUrl)) {
    throw new Error("更新包地址不在官方 GitHub Releases 白名单内，已拒绝下载");
  }
  const expectedSha256 = requireExpectedSha256(options.expectedSha256);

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
  const fetchFn = options.fetchImpl ?? systemFetch;
  try {
    const resp = await fetchFn(options.downloadUrl, {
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
    const hasher = crypto.createHash("sha256");
    let downloadedBytes = 0;
    let lastEmitMs = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const buf = Buffer.from(value);
          downloadedBytes += buf.byteLength;
          hasher.update(buf);
          out.write(buf);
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

    const actualSha256 = hasher.digest("hex").toLowerCase();
    if (actualSha256 !== expectedSha256) {
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        // ignore
      }
      logDiagnostic("error", "github-updater", "安装包 SHA-256 校验不匹配，已拦截启动", {
        expected: expectedSha256.slice(0, 16),
        actual: actualSha256.slice(0, 16),
      });
      throw new Error("安装包 SHA-256 校验失败（文件可能损坏或被篡改），已中止安装");
    }

    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    fs.renameSync(partPath, destPath);

    options.onProgress?.({
      percent: 100,
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
      message: "SHA-256 校验通过，正在启动安装向导…",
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
  } finally {
    clearTimeout(timer);
  }
}
