import { spawn } from "node:child_process";
import path from "node:path";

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

  const outDir = path.dirname(outputPath);
  const args = [
    "-y",
    "-ss", startSec,
    "-i", inputPath,
    "-t", durationSec,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-c:a", "aac",
    "-b:a", "128k",
    "-movflags", "+faststart",
    "-f", "mp4",
    "-progress", "pipe:1",
    "-nostats",
    outputPath,
  ];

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

