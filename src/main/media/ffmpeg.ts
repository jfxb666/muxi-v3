import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * 分段渲染失败：带上「第几段、哪段素材、素材内哪一段」。上层若只拿到
 * 「FFmpeg 退出码非 0」，用户看到的是一串 stderr，不知道坏在哪一段。
 */
export class SegmentRenderError extends Error {
  readonly segmentIndex: number;
  readonly inputPath: string;
  readonly startMs: number;
  readonly endMs: number;

  constructor(segmentIndex: number, inputPath: string, startMs: number, endMs: number, detail: string) {
    super(
      `第 ${segmentIndex + 1} 段渲染失败（${path.basename(inputPath)} ${startMs}-${endMs}ms）：${detail}`,
    );
    this.name = "SegmentRenderError";
    this.segmentIndex = segmentIndex;
    this.inputPath = inputPath;
    this.startMs = startMs;
    this.endMs = endMs;
  }
}

export interface ProbeResult {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  hasAudio: boolean;
  fileSizeBytes: number | null;
}

export interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
}

export interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string; size?: string };
}

function parseFps(rate: string | undefined): number | null {
  if (!rate) return null;
  const parts = rate.split("/");
  if (parts.length !== 2) return null;
  const num = Number(parts[0]);
  const den = Number(parts[1]);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

export function resolveFfprobePath(): string {
  return process.env.MUXI_FFPROBE_PATH || "ffprobe";
}

export function resolveFfmpegPath(): string {
  return process.env.MUXI_FFMPEG_PATH || "ffmpeg";
}

export function ffprobeMedia(filePath: string): Promise<ProbeResult> {
  const args = ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath];
  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfprobePath(), args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    proc.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    proc.on("error", (err) => reject(new Error(`FFprobe 启动失败: ${err.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`FFprobe 退出码 ${code}: ${stderr.slice(0, 500)}`));
        return;
      }
      try {
        const parsed: FfprobeOutput = JSON.parse(stdout);
        const streams = parsed.streams ?? [];
        const videoStream = streams.find((s) => s.codec_type === "video");
        const audioStream = streams.find((s) => s.codec_type === "audio");
        const durationSec = parsed.format?.duration ? Number(parsed.format.duration) : null;
        resolve({
          durationMs: durationSec !== null && Number.isFinite(durationSec) ? Math.round(durationSec * 1000) : null,
          width: videoStream?.width ?? null,
          height: videoStream?.height ?? null,
          fps: parseFps(videoStream?.avg_frame_rate ?? videoStream?.r_frame_rate),
          videoCodec: videoStream?.codec_name ?? null,
          audioCodec: audioStream?.codec_name ?? null,
          hasAudio: !!audioStream,
          fileSizeBytes: parsed.format?.size ? Number(parsed.format.size) : null,
        });
      } catch {
        reject(new Error(`FFprobe 输出解析失败: ${stdout.slice(0, 200)}`));
      }
    });
  });
}

export interface RenderOptions {
  inputPath: string;
  outputPath: string;
  startMs: number;
  endMs: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  crf?: number;
  preset?: string;
  onProgress?: (percent: number, timemarkSec: number) => void;
  onStderr?: (line: string) => void;
  signal?: AbortSignal;
}

export interface RenderResult {
  exitCode: number;
  outputPath: string;
  durationMs: number;
}

export function ffmpegRenderClip(options: RenderOptions): Promise<RenderResult> {
  const { inputPath, outputPath, startMs, endMs, onProgress, onStderr, signal } = options;
  const durationMs = endMs - startMs;
  const startSec = (startMs / 1000).toFixed(3);
  const durationSec = (durationMs / 1000).toFixed(3);

  const args = [
    "-y",
    "-ss", startSec,
    "-i", inputPath,
  ];

  if (options.hasAudio === false) {
    args.push("-f", "lavfi", "-t", durationSec, "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
  }

  args.push(
    "-t", durationSec,
    "-map", "0:v:0",
  );
  if (options.hasAudio === false) {
    args.push("-map", "1:a:0", "-shortest");
  } else {
    args.push("-map", "0:a:0?");
  }

  const filters: string[] = [];
  if (options.width && options.height) {
    filters.push(
      `scale=${options.width}:${options.height}:force_original_aspect_ratio=decrease`,
      `pad=${options.width}:${options.height}:(ow-iw)/2:(oh-ih)/2`,
      "setsar=1"
    );
  }
  if (options.fps) filters.push(`fps=${options.fps}`);
  if (filters.length > 0) args.push("-vf", filters.join(","));

  args.push(
    "-c:v", "libx264",
    "-preset", options.preset || "veryfast",
    "-crf", String(options.crf ?? 23),
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-ac", "2",
    "-ar", "48000",
    "-b:a", "128k",
    "-video_track_timescale", "90000",
    "-movflags", "+faststart",
    "-f", "mp4",
    "-progress", "pipe:1",
    "-nostats",
    outputPath,
  );

  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });
    let stderrTail = "";
    let lastTimemarkSec = 0;

    const abortHandler = () => {
      proc.kill("SIGTERM");
      setTimeout(() => {
        if (!proc.killed) proc.kill("SIGKILL");
      }, 5000);
    };
    signal?.addEventListener("abort", abortHandler, { once: true });

    proc.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      const timeMatch = text.match(/out_time_ms=(\d+)/);
      if (timeMatch) {
        const outTimeMs = Number(timeMatch[1]);
        lastTimemarkSec = outTimeMs / 1_000_000;
        if (durationMs > 0 && onProgress) {
          const pct = Math.min(100, Math.max(0, (outTimeMs / durationMs) * 100));
          onProgress(pct, lastTimemarkSec);
        }
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line) {
        stderrTail = (stderrTail + "\n" + line).slice(-2000);
        onStderr?.(line);
      }
    });

    proc.on("error", (err) => {
      signal?.removeEventListener("abort", abortHandler);
      reject(new Error(`FFmpeg 启动失败: ${err.message}`));
    });

    proc.on("close", (code) => {
      signal?.removeEventListener("abort", abortHandler);
      if (signal?.aborted) {
        reject(new Error("FFMPEG_CANCELLED"));
        return;
      }
      if (code !== 0) {
        reject(new Error(`FFmpeg 退出码 ${code}: ${stderrTail.slice(-500)}`));
        return;
      }
      resolve({ exitCode: 0, outputPath, durationMs: Math.round(lastTimemarkSec * 1000) });
    });
  });
}

export interface RenderSegmentInput {
  inputPath: string;
  startMs: number;
  endMs: number;
  hasAudio: boolean;
}

export interface RenderSegmentsOptions {
  segments: RenderSegmentInput[];
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
  preset?: string;
  onProgress?: (percent: number, timemarkSec: number) => void;
  onStderr?: (line: string) => void;
  signal?: AbortSignal;
  workingDir?: string;
  resumeCompleted?: number;
  onSegmentComplete?: (completedCount: number) => void;
}

function escapeConcatPath(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, "/").replace(/'/g, "'\\''");
}

async function ffmpegConcatParts(
  partPaths: string[],
  outputPath: string,
  signal?: AbortSignal
): Promise<void> {
  const listPath = `${outputPath}.concat.txt`;
  fs.writeFileSync(listPath, partPaths.map((item) => `file '${escapeConcatPath(item)}'`).join("\n"), "utf8");
  try {
    await new Promise<void>((resolve, reject) => {
      const args = [
        "-y", "-hide_banner", "-nostdin",
        "-f", "concat", "-safe", "0", "-i", listPath,
        "-c", "copy",
        "-movflags", "+faststart",
        "-f", "mp4",
        outputPath,
      ];
      const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });
      let stderrTail = "";
      const abortHandler = () => proc.kill("SIGTERM");
      signal?.addEventListener("abort", abortHandler, { once: true });
      proc.stderr.on("data", (chunk) => (stderrTail = (stderrTail + chunk.toString()).slice(-2000)));
      proc.on("error", (err) => {
        signal?.removeEventListener("abort", abortHandler);
        reject(new Error(`FFmpeg 拼接启动失败: ${err.message}`));
      });
      proc.on("close", (code) => {
        signal?.removeEventListener("abort", abortHandler);
        if (signal?.aborted) {
          reject(new Error("FFMPEG_CANCELLED"));
        } else if (code !== 0) {
          reject(new Error(`FFmpeg 拼接退出码 ${code}: ${stderrTail.slice(-500)}`));
        } else {
          resolve();
        }
      });
    });
  } finally {
    try { fs.unlinkSync(listPath); } catch { /* ignore */ }
  }
}

export async function ffmpegRenderSegments(options: RenderSegmentsOptions): Promise<RenderResult> {
  const { segments, outputPath, onProgress, onStderr, signal } = options;
  if (segments.length === 0) throw new Error("没有可渲染片段");

  const durations = segments.map((segment) => segment.endMs - segment.startMs);
  const totalMs = durations.reduce((sum, value) => sum + value, 0);

  if (segments.length === 1) {
    return ffmpegRenderClip({
      inputPath: segments[0].inputPath,
      outputPath,
      startMs: segments[0].startMs,
      endMs: segments[0].endMs,
      width: options.width,
      height: options.height,
      fps: options.fps,
      hasAudio: segments[0].hasAudio,
      crf: options.crf,
      preset: options.preset,
      onProgress,
      onStderr,
      signal,
    });
  }

  const tempDir = options.workingDir || `${outputPath}.segments`;
  fs.mkdirSync(tempDir, { recursive: true });
  const partPaths: string[] = [];
  let completedMs = 0;
  let startIndex = Math.min(options.resumeCompleted ?? 0, segments.length);

  try {
    for (let index = 0; index < startIndex; index++) {
      const partPath = path.join(tempDir, `part_${String(index + 1).padStart(3, "0")}.mp4`);
      if (!fs.existsSync(partPath)) {
        startIndex = index;
        break;
      }
      partPaths.push(partPath);
      completedMs += durations[index];
    }

    for (let index = startIndex; index < segments.length; index++) {
      if (signal?.aborted) throw new Error("FFMPEG_CANCELLED");
      const segment = segments[index];
      const partPath = path.join(tempDir, `part_${String(index + 1).padStart(3, "0")}.mp4`);
      partPaths.push(partPath);
      const durationMs = durations[index];
      try {
        await ffmpegRenderClip({
          inputPath: segment.inputPath,
          outputPath: partPath,
          startMs: segment.startMs,
          endMs: segment.endMs,
          width: options.width,
          height: options.height,
          fps: options.fps,
          hasAudio: segment.hasAudio,
          crf: options.crf,
          preset: options.preset,
          signal,
          onStderr,
          onProgress: (percent, timemarkSec) => {
            const overall = ((completedMs + (durationMs * percent) / 100) / totalMs) * 95;
            onProgress?.(Math.min(95, overall), timemarkSec);
          },
        });
      } catch (error) {
        if (error instanceof Error && error.message === "FFMPEG_CANCELLED") throw error;
        throw new SegmentRenderError(
          index,
          segment.inputPath,
          segment.startMs,
          segment.endMs,
          error instanceof Error ? error.message : String(error),
        );
      }
      completedMs += durationMs;
      options.onSegmentComplete?.(index + 1);
    }

    onProgress?.(97, totalMs / 1000);
    await ffmpegConcatParts(partPaths, outputPath, signal);
    onProgress?.(100, totalMs / 1000);
    return { exitCode: 0, outputPath, durationMs: totalMs };
  } catch (err) {
    if (!(err instanceof Error) || err.message !== "FFMPEG_CANCELLED") {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    throw err;
  } finally {
    if (!signal?.aborted) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}


export interface BurnSubtitlesOptions {
  inputPath: string;
  srtPath: string;
  outputPath: string;
  fontSize?: number;
  marginV?: number;
  signal?: AbortSignal;
}

/**
 * 把 SRT 烧进画面（§25.124）。
 *
 * 单独一遍而不是并进 `ffmpegRenderSegments`：烧录要在**拼接完成之后**做，字幕时间才
 * 对齐整条时间线；并进拼接那一遍会按段各烧一次，跨界字幕会被切成两半。
 */
export async function ffmpegBurnSubtitles(options: BurnSubtitlesOptions): Promise<void> {
  const { inputPath, srtPath, outputPath, fontSize = 18, marginV = 36, signal } = options;
  if (signal?.aborted) throw new Error("FFMPEG_CANCELLED");
  const style = [
    `FontSize=${fontSize}`,
    `Outline=1`,
    `Shadow=0`,
    `MarginV=${marginV}`,
    "Alignment=2",
  ].join(",");
  const filter = `subtitles=@SRT@:force_style='${style}'`.replace("@SRT@", escapeSubtitlesPath(srtPath));
  await new Promise<void>((resolve, reject) => {
    const args = [
      "-y", "-hide_banner", "-nostdin",
      "-i", inputPath,
      "-vf", filter,
      "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
      "-c:a", "copy",
      "-movflags", "+faststart",
      "-f", "mp4",
      outputPath,
    ];
    const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });
    let stderrTail = "";
    const abortHandler = () => proc.kill("SIGKILL");
    signal?.addEventListener("abort", abortHandler, { once: true });
    proc.stderr.on("data", (chunk) => (stderrTail = (stderrTail + chunk.toString()).slice(-2000)));
    proc.on("error", (err) => {
      signal?.removeEventListener("abort", abortHandler);
      reject(new Error(`FFmpeg 字幕烧录启动失败: ${err.message}`));
    });
    proc.on("close", (code) => {
      signal?.removeEventListener("abort", abortHandler);
      if (signal?.aborted) reject(new Error("FFMPEG_CANCELLED"));
      else if (code !== 0) reject(new Error(`FFmpeg 字幕烧录退出码 ${code}: ${stderrTail.slice(-500)}`));
      else resolve();
    });
  });
}

/** filtergraph 里的文件名：先转正斜杠，再转义 `:` 与 `'`，整体加单引号。 */
function escapeSubtitlesPath(filePath: string): string {
  const normalized = path.resolve(filePath).replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  return `'${normalized}'`;
}
