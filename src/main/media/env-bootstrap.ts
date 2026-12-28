import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  EnvAuditReportDto,
  EnvComponentId,
  EnvComponentStatusDto,
  EnvInstallProgressDto,
  EnvInstallResultDto,
} from "../../shared/duanju-ipc";
import { logDiagnostic } from "../storage/diagnostic-log";
import {
  checkBinaryExecutable,
  detectJianyingDraftsRoot,
  detectJianyingExecutablePath,
  resolveFfmpegPath,
  resolveFfprobePath,
  resolveUserRuntimeDir,
  resolveWhisperPaths,
  resolveWinOcrScriptPath,
} from "./bundled-paths";
import { detectHardwareH264Encoder, invalidateHardwareEncoderCache } from "./ffmpeg";

export const OFFICIAL_JIANYING_URL = "https://www.capcut.cn/";

const FFMPEG_DOWNLOAD_URLS = [
  "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
  "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
];

const WHISPER_BIN_URL =
  "https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip";
const WHISPER_BIN_SHA256 =
  "6BA69E3482D7826214F90A6A9C84CA07782AEC1E1D0C6A7C30C994FD5D816CCB";

const WHISPER_MODEL_URLS = [
  "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin?download=true",
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
];
const WHISPER_MODEL_SHA256 =
  "60ED5BC3DD14EEA856493D334349B405782DDCAF0028D4B5DF4088345FBA2EFE";

export function verifyFileSha256(filePath: string, expectedHex: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!fs.existsSync(filePath)) {
      resolve(false);
      return;
    }
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk: string | Buffer) => {
      hash.update(chunk);
    });
    stream.on("error", () => resolve(false));
    stream.on("end", () => {
      const actual = hash.digest("hex").toLowerCase();
      resolve(actual === expectedHex.trim().toLowerCase());
    });
  });
}

function runPowerShellAsync(
  script: string,
  timeoutMs = 5000,
): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      resolve({ code: -1, stdout: "", stderr: "non-win32", timedOut: false });
      return;
    }
    let settled = false;
    let stdout = "";
    let stderr = "";
    const proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true },
    );
    const finish = (code: number, timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(-1, true);
    }, timeoutMs);
    proc.stdout.on("data", (c: Buffer) => {
      stdout += c.toString("utf8");
    });
    proc.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    proc.on("error", (err) => {
      stderr += err.message;
      finish(-1, false);
    });
    proc.on("close", (code) => finish(code ?? -1, false));
  });
}

/**
 * 异步探测本机 Windows WinRT OCR 是否已安装中文语言包（非阻塞，带 5 秒超时）。
 */
export async function probeWindowsZhOcrAvailable(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const script = `
    $ErrorActionPreference = 'SilentlyContinue';
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime];
    $langs = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag });
    $hasZh = $langs | Where-Object { $_ -match '^zh(-|$)' };
    if ($hasZh) { Write-Output 'ZH_OK' } else { Write-Output 'ZH_MISSING' }
  `;
  const res = await runPowerShellAsync(script, 5000);
  return res.code === 0 && res.stdout.includes("ZH_OK");
}

async function downloadFileWithProgress(options: {
  urls: string[];
  destPath: string;
  label: string;
  componentId: EnvComponentId;
  startPercent: number;
  endPercent: number;
  onProgress?: (evt: EnvInstallProgressDto) => void;
}): Promise<void> {
  fs.mkdirSync(path.dirname(options.destPath), { recursive: true });
  const partPath = `${options.destPath}.part`;
  let lastError = "未知下载错误";

  for (let idx = 0; idx < options.urls.length; idx++) {
    const url = options.urls[idx];
    try {
      options.onProgress?.({
        componentId: options.componentId,
        stage: "downloading",
        percent: options.startPercent,
        message: `正在连接下载源 (${idx + 1}/${options.urls.length})：${options.label}…`,
      });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
      try {
        const resp = await fetch(url, { redirect: "follow", signal: controller.signal });
        if (!resp.ok || !resp.body) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const totalBytes = Number(resp.headers.get("content-length") || 0);
        const reader = resp.body.getReader();
        const out = fs.createWriteStream(partPath);
        let downloaded = 0;
        let lastEmitMs = 0;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              downloaded += value.byteLength;
              out.write(Buffer.from(value));
              const now = Date.now();
              if (now - lastEmitMs > 250) {
                lastEmitMs = now;
                const ratio = totalBytes > 0 ? Math.min(1, downloaded / totalBytes) : 0.5;
                const pct = Math.round(
                  options.startPercent + (options.endPercent - options.startPercent) * ratio,
                );
                const mbDone = (downloaded / (1024 * 1024)).toFixed(1);
                const mbTotal = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : " MB";
                options.onProgress?.({
                  componentId: options.componentId,
                  stage: "downloading",
                  percent: pct,
                  message: `正在下载 ${options.label}（${mbDone}${mbTotal}）`,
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
          throw err;
        }

        if (fs.existsSync(options.destPath)) {
          fs.unlinkSync(options.destPath);
        }
        fs.renameSync(partPath, options.destPath);
        return;
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        // ignore
      }
      logDiagnostic("warn", "env-bootstrap", `下载源失败 (${options.label}): ${lastError}`, { url });
    }
  }

  throw new Error(`${options.label} 下载失败：${lastError}`);
}

function findFileRecursive(rootDir: string, targetFileNameLower: string): string | null {
  if (!fs.existsSync(rootDir)) return null;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === targetFileNameLower) {
      return full;
    }
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, targetFileNameLower);
      if (found) return found;
    }
  }
  return null;
}

async function expandZipWindows(zipPath: string, destDir: string): Promise<void> {
  fs.mkdirSync(destDir, { recursive: true });
  const escZip = zipPath.replace(/'/g, "''");
  const escDst = destDir.replace(/'/g, "''");
  const res = await runPowerShellAsync(
    `Expand-Archive -LiteralPath '${escZip}' -DestinationPath '${escDst}' -Force`,
    120_000,
  );
  if (res.code !== 0) {
    throw new Error(`解压失败：${res.stderr.slice(0, 200) || `exit ${res.code}`}`);
  }
}

async function installFfmpegAuto(onProgress?: (evt: EnvInstallProgressDto) => void): Promise<void> {
  const runtimeFfmpegDir = path.join(resolveUserRuntimeDir(), "ffmpeg");
  fs.mkdirSync(runtimeFfmpegDir, { recursive: true });
  const zipPath = path.join(runtimeFfmpegDir, "ffmpeg-download.zip");
  const extractDir = path.join(runtimeFfmpegDir, "_extract");

  try {
    await downloadFileWithProgress({
      urls: FFMPEG_DOWNLOAD_URLS,
      destPath: zipPath,
      label: "FFmpeg + FFprobe 媒体引擎",
      componentId: "ffmpeg",
      startPercent: 5,
      endPercent: 75,
      onProgress,
    });

    onProgress?.({
      componentId: "ffmpeg",
      stage: "extracting",
      percent: 80,
      message: "正在解压 FFmpeg 与 FFprobe…",
    });
    try {
      if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    await expandZipWindows(zipPath, extractDir);

    const srcFfmpeg = findFileRecursive(extractDir, "ffmpeg.exe");
    const srcFfprobe = findFileRecursive(extractDir, "ffprobe.exe");
    if (!srcFfmpeg || !srcFfprobe) {
      throw new Error("解压包内未找到 ffmpeg.exe 或 ffprobe.exe");
    }

    const dstFfmpeg = path.join(runtimeFfmpegDir, "ffmpeg.exe");
    const dstFfprobe = path.join(runtimeFfmpegDir, "ffprobe.exe");
    fs.copyFileSync(srcFfmpeg, dstFfmpeg);
    fs.copyFileSync(srcFfprobe, dstFfprobe);

    onProgress?.({
      componentId: "ffmpeg",
      stage: "verifying",
      percent: 94,
      message: "正在验证 FFmpeg / FFprobe 可执行性…",
    });
    if (!checkBinaryExecutable(dstFfmpeg) || !checkBinaryExecutable(dstFfprobe)) {
      throw new Error("已安装但二进制校验未通过，请检查杀毒软件拦截");
    }

    onProgress?.({
      componentId: "ffmpeg",
      stage: "done",
      percent: 100,
      message: "FFmpeg / FFprobe 自动安装完成",
    });
  } finally {
    try {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(extractDir)) fs.rmSync(extractDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function installWhisperAuto(onProgress?: (evt: EnvInstallProgressDto) => void): Promise<void> {
  const runtimeWhisperDir = path.join(resolveUserRuntimeDir(), "whisper");
  const binDir = path.join(runtimeWhisperDir, "bin");
  const cliPath = path.join(binDir, "Release", "whisper-cli.exe");
  const zipPath = path.join(runtimeWhisperDir, "whisper-bin-x64.zip");
  const modelPath = path.join(runtimeWhisperDir, "ggml-base.bin");
  fs.mkdirSync(runtimeWhisperDir, { recursive: true });

  if (!fs.existsSync(cliPath)) {
    const zipValid = await verifyFileSha256(zipPath, WHISPER_BIN_SHA256);
    if (!zipValid) {
      await downloadFileWithProgress({
        urls: [WHISPER_BIN_URL],
        destPath: zipPath,
        label: "Whisper.cpp Windows 引擎",
        componentId: "whisper",
        startPercent: 5,
        endPercent: 35,
        onProgress,
      });
    }
    const postValid = await verifyFileSha256(zipPath, WHISPER_BIN_SHA256);
    if (!postValid) {
      throw new Error("whisper-bin-x64.zip SHA-256 校验失败，请重试");
    }
    onProgress?.({
      componentId: "whisper",
      stage: "extracting",
      percent: 40,
      message: "正在解压 Whisper 语音识别引擎…",
    });
    await expandZipWindows(zipPath, binDir);
    try {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    } catch {
      // ignore
    }
  }

  const modelValid = await verifyFileSha256(modelPath, WHISPER_MODEL_SHA256);
  if (!modelValid) {
    await downloadFileWithProgress({
      urls: WHISPER_MODEL_URLS,
      destPath: modelPath,
      label: "Whisper ggml-base 离线语音模型 (~141MB)",
      componentId: "whisper",
      startPercent: 45,
      endPercent: 92,
      onProgress,
    });
    const postModelValid = await verifyFileSha256(modelPath, WHISPER_MODEL_SHA256);
    if (!postModelValid) {
      throw new Error("ggml-base.bin 模型 SHA-256 校验失败，请检查网络后重试");
    }
  }

  onProgress?.({
    componentId: "whisper",
    stage: "verifying",
    percent: 96,
    message: "正在验证 Whisper 引擎与模型…",
  });
  if (!fs.existsSync(cliPath) || !fs.existsSync(modelPath)) {
    throw new Error("Whisper 引擎或模型文件缺失");
  }

  onProgress?.({
    componentId: "whisper",
    stage: "done",
    percent: 100,
    message: "离线 Whisper 语音引擎安装完成",
  });
}

async function installWindowsZhOcrAuto(
  onProgress?: (evt: EnvInstallProgressDto) => void,
): Promise<void> {
  if (process.platform !== "win32") {
    throw new Error("仅 Windows 10/11 支持自动安装系统中文 OCR 语言包");
  }
  onProgress?.({
    componentId: "win_ocr",
    stage: "downloading",
    percent: 25,
    message: "正在请求 Windows 管理员授权安装中文 OCR 语言包（请在系统 UAC 弹窗点击「是」）…",
  });
  const res = await runPowerShellAsync(
    `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -Command "Add-WindowsCapability -Online -Name Language.OCR~~~zh-CN~0.0.1.0"'`,
    180_000,
  );
  onProgress?.({
    componentId: "win_ocr",
    stage: "verifying",
    percent: 88,
    message: "正在重新检测 Windows 中文 OCR 语言包…",
  });
  const ok = await probeWindowsZhOcrAvailable();
  if (!ok) {
    const reason =
      res.code !== 0
        ? "未获得管理员授权或精简版系统无法联网安装中文 OCR（不影响内置 Whisper 与视觉直出模式）"
        : "安装指令已返回但系统尚未激活中文 OCR，重启电脑后或开启 Windows 更新后重试（不影响内置 Whisper 与视觉直出）";
    throw new Error(reason);
  }
  onProgress?.({
    componentId: "win_ocr",
    stage: "done",
    percent: 100,
    message: "Windows 中文 OCR 语言包已激活",
  });
}

/**
 * 全面体检当前电脑运行环境（FFmpeg/FFprobe、Whisper、Windows 中文 OCR、GPU 硬编、剪映专业版）。
 */
export async function auditRuntimeEnvironment(): Promise<EnvAuditReportDto> {
  const runtimeDir = resolveUserRuntimeDir();
  const ffmpegPath = resolveFfmpegPath();
  const ffprobePath = resolveFfprobePath();
  const ffmpegOk = checkBinaryExecutable(ffmpegPath) && checkBinaryExecutable(ffprobePath);

  const whisperPaths = resolveWhisperPaths();
  let whisperOk = false;
  if (whisperPaths) {
    try {
      const modelSize = fs.statSync(whisperPaths.modelPath).size;
      whisperOk = modelSize > 50 * 1024 * 1024;
    } catch {
      whisperOk = false;
    }
  }

  const ocrScript = resolveWinOcrScriptPath();
  const zhOcrOk = Boolean(ocrScript) && (await probeWindowsZhOcrAvailable());

  const hw = ffmpegOk ? await detectHardwareH264Encoder() : null;

  const jianyingExe = detectJianyingExecutablePath();
  const draftsRoot = detectJianyingDraftsRoot();

  const components: EnvComponentStatusDto[] = [
    {
      id: "ffmpeg",
      name: "FFmpeg & FFprobe 媒体引擎",
      status: ffmpegOk ? "ready" : "missing",
      autoInstallable: true,
      detail: ffmpegOk
        ? "音视频解码、去黑边、04 音频门禁与 MP4 渲染已就绪"
        : "未检测到可执行媒体引擎，可点击一键自动下载安装（无需配置 PATH）",
      path: ffmpegOk ? ffmpegPath : undefined,
    },
    {
      id: "whisper",
      name: "离线 Whisper 语音识别 + ggml-base 模型",
      status: whisperOk ? "ready" : "missing",
      autoInstallable: true,
      detail: whisperOk
        ? "本地离线高精度语音转字幕已就绪（支持中英混合短剧与混剪对白对齐）"
        : "缺少离线语音引擎或模型，可点击一键自动拉取（含 SHA-256 完整性校验）",
      path: whisperPaths?.cliPath,
    },
    {
      id: "win_ocr",
      name: "Windows 系统中文 OCR 字幕识别",
      status: zhOcrOk ? "ready" : "missing",
      autoInstallable: process.platform === "win32" && Boolean(ocrScript),
      detail: zhOcrOk
        ? "系统 WinRT 中文烧录字幕识别已就绪"
        : ocrScript
        ? "系统未启用中文 OCR 语言包，可自动补装（不装也可使用内置 Whisper 或视觉直出）"
        : "非 Windows 环境不支持系统 WinRT OCR",
      path: ocrScript ?? undefined,
    },
    {
      id: "gpu_encoder",
      name: "显卡 H.264 硬件编码加速",
      status: "optional_info",
      autoInstallable: false,
      detail: !hw
        ? "媒体引擎就绪后可检测 GPU 硬件编码能力"
        : hw.encoder !== "libx264"
          ? `${hw.label} 已通过 H.264 单帧编码实测`
          : "未检测到可用的 H.264 硬编，可使用 CPU 软编 (libx264)",
    },
    {
      id: "jianying",
      name: "剪映专业版（唯一需自行下载）",
      status: jianyingExe ? "ready" : "manual_required",
      autoInstallable: false,
      detail: jianyingExe
        ? `已检测到剪映专业版，草稿目录：${draftsRoot}`
        : "未检测到剪映专业版；如需导入多时间线草稿请前往官网免费下载（不装也可直接渲染 MP4 成片）",
      path: jianyingExe ?? undefined,
      actionUrl: OFFICIAL_JIANYING_URL,
    },
  ];

  const missingAutoCount = components.filter(
    (c) => c.status === "missing" && c.autoInstallable,
  ).length;

  return {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    runtimeDir,
    allAutoReady: missingAutoCount === 0,
    missingAutoCount,
    components,
  };
}

/**
 * 一键自动安装缺失组件（除剪映外全部自动下载、校验、解压并即时生效）。
 */
export async function installRuntimeEnvironment(options?: {
  components?: Array<"ffmpeg" | "whisper" | "win_ocr">;
  onProgress?: (evt: EnvInstallProgressDto) => void;
}): Promise<EnvInstallResultDto> {
  const onProgress = options?.onProgress;
  onProgress?.({
    componentId: "all",
    stage: "checking",
    percent: 2,
    message: "正在检查本机缺失组件…",
  });

  const before = await auditRuntimeEnvironment();
  const targets: Array<"ffmpeg" | "whisper" | "win_ocr"> = options?.components?.length
    ? options.components
    : before.components
        .filter(
          (c): c is EnvComponentStatusDto & { id: "ffmpeg" | "whisper" | "win_ocr" } =>
            c.status === "missing" &&
            c.autoInstallable &&
            (c.id === "ffmpeg" || c.id === "whisper" || c.id === "win_ocr"),
        )
        .map((c) => c.id);

  const installed: EnvComponentId[] = [];
  const failed: Array<{ id: EnvComponentId; error: string }> = [];

  for (const id of targets) {
    try {
      if (id === "ffmpeg") {
        await installFfmpegAuto(onProgress);
        invalidateHardwareEncoderCache();
      } else if (id === "whisper") {
        await installWhisperAuto(onProgress);
      } else if (id === "win_ocr") {
        await installWindowsZhOcrAuto(onProgress);
      }
      installed.push(id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failed.push({ id, error: msg });
      logDiagnostic("error", "env-bootstrap", `组件 ${id} 自动安装失败: ${msg}`);
      onProgress?.({
        componentId: id,
        stage: "error",
        percent: 100,
        message: `${id} 安装未完成：${msg}`,
      });
    }
  }

  const report = await auditRuntimeEnvironment();
  onProgress?.({
    componentId: "all",
    stage: failed.length === 0 ? "done" : "error",
    percent: 100,
    message:
      failed.length === 0
        ? installed.length > 0
          ? `已自动安装完成 ${installed.length} 项组件，运行环境已就绪`
          : "全部可自动安装的组件均已就绪"
        : `完成 ${installed.length} 项，${failed.length} 项需关注`,
  });

  return {
    ok: failed.length === 0,
    installed,
    failed,
    report,
  };
}
