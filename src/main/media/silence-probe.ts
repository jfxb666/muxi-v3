import { spawn } from "node:child_process";
import { resolveFfmpegPath } from "./ffmpeg";

/**
 * 静音区间探测（SPEC §26.7）：把旧版 `audio-index` 阶段用到的
 * `ffmpeg silencedetect` 抽成一个可单独调用的服务。
 *
 * 为什么需要它：旧版在写草稿前会先把切点吸到静音里（audio-snap），新版此前直接
 * 用方案原始时间码，等于把那一步丢了。吸附本身是纯函数（`edit-plan/audio-snap.ts`），
 * 这里只负责给出「每个素材哪儿是安静的」这一份证据。
 */

export interface SilenceRange {
  startMs: number;
  endMs: number;
}

export interface SilenceProbeOptions {
  /** 低于这个响度算安静，默认 -35dB（与旧版 audio-index 默认一致）。 */
  noiseDb?: number;
  /** 短于这个长度的安静不算（避免把换气当静音），默认 0.25s。 */
  minDurationSec?: number;
  signal?: AbortSignal;
}

const DEFAULT_NOISE_DB = -35;
const DEFAULT_MIN_DURATION_SEC = 0.25;

/** 解析 silencedetect 的 stderr；结尾没有 silence_end 时按文件尾部收口。 */
export function parseSilenceOutput(text: string, durationMs: number | null = null): SilenceRange[] {
  const ranges: SilenceRange[] = [];
  let open: number | null = null;
  for (const match of text.matchAll(/silence_(start|end):\s*(-?[0-9]+(?:\.[0-9]+)?)/g)) {
    const seconds = Number(match[2]);
    if (!Number.isFinite(seconds)) continue;
    if (match[1] === "start") {
      open = seconds;
    } else if (open !== null && seconds >= open) {
      ranges.push({ startMs: Math.round(open * 1000), endMs: Math.round(seconds * 1000) });
      open = null;
    }
  }
  // 素材以静音收尾时只有 start：不补这一段，「切在文件末尾」本来也没有可吸的余地。
  if (open !== null && durationMs !== null && durationMs > open * 1000) {
    ranges.push({ startMs: Math.round(open * 1000), endMs: Math.round(durationMs) });
  }
  return ranges;
}

export async function detectSilence(filePath: string, options: SilenceProbeOptions = {}): Promise<SilenceRange[]> {
  const noiseDb = options.noiseDb ?? DEFAULT_NOISE_DB;
  const minDurationSec = options.minDurationSec ?? DEFAULT_MIN_DURATION_SEC;
  const args = [
    "-hide_banner",
    "-nostats",
    "-i",
    filePath,
    "-vn",
    "-af",
    `silencedetect=noise=${noiseDb}dB:d=${minDurationSec}`,
    "-f",
    "null",
    "-",
  ];
  const text = await new Promise<string>((resolve, reject) => {
    const child = spawn(resolveFfmpegPath(), args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(stderr);
    };
    const abort = () => {
      child.kill();
      finish(new Error("静音探测已取消"));
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-200_000);
    });
    child.on("error", (error) => finish(new Error(`ffmpeg 静音探测启动失败：${error.message}`)));
    child.on("close", (code) => {
      if (options.signal?.aborted) finish(new Error("静音探测已取消"));
      else if (code !== 0) finish(new Error(`ffmpeg 静音探测退出码 ${code}`));
      else finish();
    });
  });
  return parseSilenceOutput(text);
}
