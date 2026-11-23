import { spawn } from "node:child_process";
import fs from "node:fs";
import { resolveFfmpegPath } from "./ffmpeg";

export interface SceneBoundary {
  timeMs: number;
  score: number;
}

const MIN_SCENE_MS = 800;

export function buildSceneRanges(
  boundariesMs: number[],
  durationMs: number
): Array<{ startMs: number; endMs: number }> {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const cuts = [0];
  for (const timeMs of [...boundariesMs].sort((a, b) => a - b)) {
    if (timeMs < MIN_SCENE_MS || timeMs > durationMs - MIN_SCENE_MS) continue;
    const last = cuts[cuts.length - 1];
    if (timeMs - last >= MIN_SCENE_MS) cuts.push(timeMs);
  }
  cuts.push(durationMs);
  if (cuts.length > 2 && durationMs - cuts[cuts.length - 2] < MIN_SCENE_MS) {
    cuts.splice(cuts.length - 2, 1);
  }

  const ranges: Array<{ startMs: number; endMs: number }> = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    if (cuts[i + 1] > cuts[i]) ranges.push({ startMs: cuts[i], endMs: cuts[i + 1] });
  }
  return ranges;
}

export function parseSceneMetadata(output: string): SceneBoundary[] {
  const boundaries: SceneBoundary[] = [];
  let pendingTimeMs: number | null = null;

  for (const line of output.split(/\r?\n/)) {
    const timeMatch = line.match(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/);
    if (timeMatch) {
      pendingTimeMs = Math.round(Number(timeMatch[1]) * 1000);
      continue;
    }
    const scoreMatch = line.match(/lavfi\.scene_score=([0-9]+(?:\.[0-9]+)?)/);
    if (scoreMatch && pendingTimeMs !== null) {
      boundaries.push({ timeMs: pendingTimeMs, score: Number(scoreMatch[1]) });
      pendingTimeMs = null;
    }
  }

  if (boundaries.length === 0) {
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/);
      if (match) boundaries.push({ timeMs: Math.round(Number(match[1]) * 1000), score: 0 });
    }
  }

  const seen = new Set<number>();
  return boundaries
    .filter((item) => {
      if (seen.has(item.timeMs)) return false;
      seen.add(item.timeMs);
      return true;
    })
    .sort((a, b) => a.timeMs - b.timeMs);
}

export async function detectScenes(
  inputPath: string,
  options: { threshold?: number; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<SceneBoundary[]> {
  const threshold = options.threshold ?? 0.32;
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;

  return new Promise((resolve, reject) => {
    const args = [
      "-hide_banner",
      "-nostdin",
      "-nostats",
      "-i",
      inputPath,
      "-map",
      "0:v:0",
      "-vf",
      `select='gt(scene,${threshold})',metadata=print:file=-`,
      "-an",
      "-sn",
      "-f",
      "null",
      "-",
    ];

    const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(parseSceneMetadata(stdout || stderr));
    };

    const onAbort = () => {
      proc.kill();
      try { fs.rmSync(outputPath, { force: true }); } catch { /* best-effort cleanup */ }
      finish(new Error("SCENE_DETECT_CANCELLED"));
    };

    const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      proc.kill();
      finish(new Error("场景检测超时"));
    }, timeoutMs);

    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });

    proc.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    proc.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    proc.on("error", (err) => finish(new Error(`FFmpeg 场景检测启动失败: ${err.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        finish(new Error(`FFmpeg 场景检测退出码 ${code}: ${stderr.slice(-500)}`));
        return;
      }
      finish();
    });
  });
}

export async function extractKeyframe(
  inputPath: string,
  timeMs: number,
  outputPath: string,
  width = 320,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      "-y",
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "error",
      "-ss",
      (timeMs / 1000).toFixed(3),
      "-i",
      inputPath,
      "-frames:v",
      "1",
      "-vf",
      `scale=${width}:-2`,
      "-q:v",
      "4",
      outputPath,
    ];

    const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });
    let stderr = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => {
      proc.kill();
      finish(new Error("SCENE_DETECT_CANCELLED"));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    proc.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    proc.on("error", (err) => finish(new Error(`关键帧启动失败: ${err.message}`)));
    proc.on("close", (code) => {
      if (signal?.aborted) {
        finish(new Error("SCENE_DETECT_CANCELLED"));
        return;
      }
      if (code !== 0) {
        finish(new Error(`关键帧提取失败 (${code}): ${stderr.slice(-300)}`));
        return;
      }
      if (!fs.existsSync(outputPath)) {
        finish(new Error("关键帧提取失败: 输出文件不存在"));
        return;
      }
      finish();
    });
  });
}
