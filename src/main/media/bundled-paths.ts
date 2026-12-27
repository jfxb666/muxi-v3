import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 统一解析内置二进制与脚本路径（同时兼容开发态、Vitest 纯 Node 态、Electron 打包态）。
 * 严禁使用 process.cwd() 假设工作目录在仓库根。
 */

export function resolveUserRuntimeDir(): string {
  if (process.env.MUXI_USER_DATA_DIR?.trim()) {
    return path.join(path.resolve(process.env.MUXI_USER_DATA_DIR.trim()), "runtime");
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as { app?: { getPath?: (name: string) => string } };
    if (electron?.app && typeof electron.app.getPath === "function") {
      return path.join(electron.app.getPath("userData"), "runtime");
    }
  } catch {
    // Running inside Vitest / pure Node
  }
  return path.join(os.tmpdir(), "muxi-simple-dev-data", "runtime");
}

function candidateResourceRoots(): string[] {
  const roots: string[] = [];
  const procWithRes = process as NodeJS.Process & { resourcesPath?: string };
  if (typeof procWithRes.resourcesPath === "string" && procWithRes.resourcesPath.length > 0) {
    roots.push(procWithRes.resourcesPath);
  }
  // Auto-bootstrapped per-user runtime binaries (downloaded automatically on fresh PCs)
  roots.push(resolveUserRuntimeDir());
  // __dirname in compiled dist/main/media or source src/main/media -> ../../../resources
  roots.push(path.resolve(__dirname, "../../../resources"));
  roots.push(path.resolve(__dirname, "../../resources"));
  return [...new Set(roots)];
}

function findOnPath(exeName: string): string | null {
  const cmd = process.platform === "win32" ? "where.exe" : "which";
  const res = spawnSync(cmd, [exeName], { encoding: "utf8", windowsHide: true });
  if (res.status === 0 && res.stdout) {
    const first = res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && fs.existsSync(line));
    if (first) return first;
  }
  return null;
}

export function resolveFfmpegPath(): string {
  const envPath = process.env.MUXI_FFMPEG_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  for (const root of candidateResourceRoots()) {
    const p = path.join(root, "ffmpeg", exe);
    if (fs.existsSync(p)) return p;
  }

  const fromPath = findOnPath(exe);
  if (fromPath) return fromPath;

  return exe;
}

export function resolveFfprobePath(): string {
  const envPath = process.env.MUXI_FFPROBE_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  const exe = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
  for (const root of candidateResourceRoots()) {
    const p = path.join(root, "ffmpeg", exe);
    if (fs.existsSync(p)) return p;
  }

  const fromPath = findOnPath(exe);
  if (fromPath) return fromPath;

  return exe;
}

export function resolveWinOcrScriptPath(): string | null {
  if (process.platform !== "win32") return null;
  for (const root of candidateResourceRoots()) {
    const p = path.join(root, "ocr", "win-ocr-batch.ps1");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function resolveWhisperPaths(): { cliPath: string; modelPath: string } | null {
  const exe = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  for (const root of candidateResourceRoots()) {
    const cliCandidates = [
      path.join(root, "whisper", "bin", "Release", exe),
      path.join(root, "whisper", exe),
    ];
    const modelPath = path.join(root, "whisper", "ggml-base.bin");
    const cliPath = cliCandidates.find((c) => fs.existsSync(c));
    if (cliPath && fs.existsSync(modelPath)) {
      return { cliPath, modelPath };
    }
  }
  return null;
}

export function checkBinaryExecutable(binPath: string, versionArg = "-version"): boolean {
  try {
    const res = spawnSync(binPath, [versionArg], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * 自动探测本机剪映专业版草稿根目录：
 * 1) 读取剪映全局配置或默认 root_meta_info.json 中的自定义草稿路径
 * 2) 检查常见自定义盘符目录（如 D:\草稿\JianyingPro Drafts）
 * 3) 回退到剪映默认草稿目录
 */
export function detectJianyingDraftsRoot(): string {
  if (process.env.MUXI_TEST_DRAFTS_ROOT) return path.resolve(process.env.MUXI_TEST_DRAFTS_ROOT);
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const defaultDraftDir = path.join(
    localAppData,
    "JianyingPro",
    "User Data",
    "Projects",
    "com.lveditor.draft",
  );

  // 1) Check JianyingPro globalSetting / root_meta_info for custom draft root
  const configIni = path.join(localAppData, "JianyingPro", "User Data", "Config", "globalSetting");
  if (fs.existsSync(configIni)) {
    try {
      const content = fs.readFileSync(configIni, "utf8");
      const match = content.match(/customDraftPath\s*=\s*(.+)/i);
      if (match?.[1]) {
        const candidate = match[1].trim().replace(/^["']|["']$/g, "");
        if (candidate && fs.existsSync(candidate)) {
          return path.normalize(candidate);
        }
      }
    } catch {
      // ignore
    }
  }

  // 2) Common custom draft directories on Windows drives
  for (const drive of ["D:", "E:", "C:", "F:"]) {
    for (const sub of [
      path.join(drive, "草稿", "JianyingPro Drafts"),
      path.join(drive, "JianyingPro Drafts"),
      path.join(drive, "剪映草稿", "JianyingPro Drafts"),
    ]) {
      if (fs.existsSync(sub)) return sub;
    }
  }

  if (fs.existsSync(defaultDraftDir)) {
    return defaultDraftDir;
  }

  return path.join(os.homedir(), "Documents", "JianyingPro Drafts");
}

export function detectDefaultOutrosDir(): string {
  if (process.env.MUXI_TEST_DRAFTS_ROOT) return "";
  for (const candidate of [
    "D:\\片尾\\片尾",
    "D:\\片尾",
    "E:\\片尾\\片尾",
    "E:\\片尾",
  ]) {
    if (fs.existsSync(candidate)) {
      try {
        const hasVideo = fs
          .readdirSync(candidate)
          .some((f) => /\.(mp4|mov|mkv)$/i.test(f));
        if (hasVideo) return candidate;
      } catch {
        // ignore
      }
    }
  }
  return "";
}

export function isJianyingRunning(): boolean {
  if (process.platform !== "win32") return false;
  try {
    const res = spawnSync(
      "tasklist.exe",
      ["/FI", "IMAGENAME eq JianyingPro.exe", "/NH"],
      { encoding: "utf8", timeout: 4000, windowsHide: true },
    );
    return (res.stdout || "").toLowerCase().includes("jianyingpro.exe");
  } catch {
    return false;
  }
}

/**
 * 探测本机剪映专业版可执行文件路径（JianyingPro.exe），用于一键重启/打开草稿。
 */
export function detectJianyingExecutablePath(): string | null {
  if (process.platform !== "win32") return null;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const candidates = [
    path.join(localAppData, "JianyingPro", "Apps", "JianyingPro.exe"),
    "C:\\Program Files\\JianyingPro\\Apps\\JianyingPro.exe",
    "D:\\JianyingPro\\Apps\\JianyingPro.exe",
    "D:\\Program Files\\JianyingPro\\Apps\\JianyingPro.exe",
    "E:\\JianyingPro\\Apps\\JianyingPro.exe",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  // Check versioned subdirs inside %LOCALAPPDATA%\JianyingPro\Apps\<ver>\JianyingPro.exe
  const appsDir = path.join(localAppData, "JianyingPro", "Apps");
  if (fs.existsSync(appsDir)) {
    try {
      const dirs = fs
        .readdirSync(appsDir)
        .map((d) => path.join(appsDir, d, "JianyingPro.exe"))
        .filter((p) => fs.existsSync(p));
      if (dirs.length > 0) return dirs[dirs.length - 1];
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * 安全关闭剪映专业版进程：先尝试常规关闭，若未退出则强制结束进程树，避免剪映占锁或缓存旧草稿。
 */
export async function closeJianyingProcess(): Promise<{
  ok: boolean;
  running: boolean;
  message: string;
}> {
  if (process.platform !== "win32") {
    return { ok: false, running: false, message: "当前仅支持在 Windows 上自动关闭剪映进程" };
  }
  if (!isJianyingRunning()) {
    return { ok: true, running: false, message: "剪映专业版当前未运行" };
  }

  // First try graceful window close
  try {
    spawnSync("taskkill.exe", ["/IM", "JianyingPro.exe"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
  } catch {
    // ignore
  }

  await new Promise((r) => setTimeout(r, 900));

  // If still alive (e.g. unsaved draft prompt or tray process), force terminate
  if (isJianyingRunning()) {
    try {
      spawnSync("taskkill.exe", ["/F", "/T", "/IM", "JianyingPro.exe"], {
        encoding: "utf8",
        timeout: 5000,
        windowsHide: true,
      });
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  const stillRunning = isJianyingRunning();
  if (stillRunning) {
    return {
      ok: false,
      running: true,
      message: "未能完全关闭剪映（可能以管理员权限运行），请手动退出剪映后再试",
    };
  }
  return {
    ok: true,
    running: false,
    message: "已安全关闭剪映专业版，现在可以写入新草稿或重新打开剪映",
  };
}
