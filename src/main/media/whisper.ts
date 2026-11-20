import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Converter } from "opencc-js";
import { resolveFfmpegPath } from "./ffmpeg";

export interface WhisperStatus {
  ready: boolean;
  cliPath: string;
  modelPath: string;
  modelName: string;
  error?: string;
}

export interface WhisperSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface WhisperTranscription {
  language: string;
  model: string;
  segments: WhisperSegment[];
  elapsedMs: number;
}

interface WhisperJson {
  model?: { type?: string };
  result?: { language?: string };
  transcription?: Array<{
    offsets?: { from?: number; to?: number };
    text?: string;
  }>;
}

interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

const toSimplified = Converter({ from: "t", to: "cn" });

function packagedWhisperRoot(): string | null {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (!resourcesPath) return null;
  const candidate = path.join(resourcesPath, "whisper");
  return fs.existsSync(candidate) ? candidate : null;
}

function devWhisperRoot(): string {
  const candidates = [
    path.resolve(process.cwd(), "resources", "whisper"),
    path.resolve(__dirname, "..", "..", "resources", "whisper"),
    path.resolve(__dirname, "..", "..", "..", "resources", "whisper"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

export function resolveWhisperRoot(): string {
  return process.env.MUXI_WHISPER_ROOT || packagedWhisperRoot() || devWhisperRoot();
}

export function resolveWhisperCliPath(): string {
  return process.env.MUXI_WHISPER_PATH
    || path.join(resolveWhisperRoot(), "bin", "Release", "whisper-cli.exe");
}

export function resolveWhisperModelPath(): string {
  return process.env.MUXI_WHISPER_MODEL_PATH
    || path.join(resolveWhisperRoot(), "ggml-base.bin");
}

export function getWhisperStatus(): WhisperStatus {
  const cliPath = resolveWhisperCliPath();
  const modelPath = resolveWhisperModelPath();
  const missing: string[] = [];
  if (!fs.existsSync(cliPath)) missing.push("whisper-cli.exe");
  if (!fs.existsSync(modelPath)) missing.push(path.basename(modelPath));
  return {
    ready: missing.length === 0,
    cliPath,
    modelPath,
    modelName: path.basename(modelPath, ".bin"),
    error: missing.length > 0
      ? `本地 ASR 未就绪，缺少 ${missing.join("、")}。可运行 npm run setup:whisper，或设置 MUXI_WHISPER_PATH / MUXI_WHISPER_MODEL_PATH。`
      : undefined,
  };
}

function runProcess(
  executable: string,
  args: string[],
  options: { cwd?: string; timeoutMs: number; signal?: AbortSignal }
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(executable, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (error?: Error, result?: ProcessResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(result!);
    };

    const onAbort = () => {
      proc.kill();
      finish(new Error("ASR_CANCELLED"));
    };

    const timer = setTimeout(() => {
      proc.kill();
      finish(new Error("本地语音识别超时"));
    }, options.timeoutMs);

    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });

    proc.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    proc.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    proc.on("error", (err) => finish(new Error(`启动本地语音识别失败: ${err.message}`)));
    proc.on("close", (code) => finish(undefined, { code: code ?? -1, stdout, stderr }));
  });
}

export function parseWhisperJson(
  raw: string,
  options: { durationMs?: number | null; simplifyChinese?: boolean } = {}
): { language: string; model: string; segments: WhisperSegment[] } {
  const parsed = JSON.parse(raw) as WhisperJson;
  const language = parsed.result?.language || "unknown";
  const model = parsed.model?.type || "whisper";
  const maxMs = options.durationMs && options.durationMs > 0 ? options.durationMs : null;
  const shouldSimplify = options.simplifyChinese ?? language.toLowerCase().startsWith("zh");
  const segments: WhisperSegment[] = [];

  for (const item of parsed.transcription ?? []) {
    const text = (item.text || "").trim();
    if (!text) continue;
    const rawStart = Number(item.offsets?.from ?? 0);
    const rawEnd = Number(item.offsets?.to ?? 0);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    let startMs = Math.max(0, Math.round(rawStart));
    let endMs = Math.max(startMs + 1, Math.round(rawEnd));
    if (maxMs !== null) {
      startMs = Math.min(startMs, maxMs - 1);
      endMs = Math.min(endMs, maxMs);
    }
    if (endMs <= startMs) continue;
    segments.push({
      startMs,
      endMs,
      text: shouldSimplify ? toSimplified(text) : text,
    });
  }

  return { language, model, segments };
}

async function extractAudio(inputPath: string, outputPath: string, signal?: AbortSignal): Promise<void> {
  const result = await runProcess(resolveFfmpegPath(), [
    "-hide_banner",
    "-loglevel", "error",
    "-y",
    "-i", inputPath,
    "-vn",
    "-ac", "1",
    "-ar", "16000",
    "-c:a", "pcm_s16le",
    outputPath,
  ], { timeoutMs: 30 * 60 * 1000, signal });
  if (result.code !== 0) {
    throw new Error(`提取音频失败（FFmpeg 退出码 ${result.code}）: ${result.stderr.slice(0, 500)}`);
  }
}

export async function transcribeLocalAudio(
  inputPath: string,
  options: { durationMs?: number | null; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<WhisperTranscription> {
  const status = getWhisperStatus();
  if (!status.ready) throw new Error(status.error || "本地 ASR 未就绪");

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-asr-"));
  const audioPath = path.join(tempDir, "audio.wav");
  const outputBase = path.join(tempDir, "result");
  const outputJsonPath = `${outputBase}.json`;
  const startedAt = Date.now();

  try {
    await extractAudio(inputPath, audioPath, options.signal);
    const threads = Math.max(1, Math.min(8, os.cpus().length));
    const result = await runProcess(status.cliPath, [
      "-m", status.modelPath,
      "-f", audioPath,
      "-l", "zh",
      "-t", String(threads),
      "-ng",
      "-oj",
      "-of", outputBase,
      "-np",
    ], {
      cwd: path.dirname(status.cliPath),
      timeoutMs: options.timeoutMs ?? 60 * 60 * 1000,
      signal: options.signal,
    });
    if (result.code !== 0) {
      throw new Error(`本地语音识别失败（退出码 ${result.code}）: ${result.stderr.slice(0, 500)}`);
    }
    if (!fs.existsSync(outputJsonPath)) {
      throw new Error("本地语音识别没有生成 JSON 结果");
    }
    const parsed = parseWhisperJson(fs.readFileSync(outputJsonPath, "utf8"), {
      durationMs: options.durationMs,
    });
    return {
      ...parsed,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
