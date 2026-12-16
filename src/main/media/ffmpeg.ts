import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { resolveFfmpegPath, resolveFfprobePath } from "./bundled-paths";

export interface MediaProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string;
}

function parseFrameRate(raw?: string): number {
  if (!raw || raw === "0/0" || raw === "N/A") return 0;
  if (raw.includes("/")) {
    const [n, d] = raw.split("/").map(Number);
    return Number.isFinite(n) && Number.isFinite(d) && d !== 0 ? n / d : 0;
  }
  const v = Number(raw);
  return Number.isFinite(v) ? v : 0;
}

export function probeMedia(filePath: string): Promise<MediaProbeInfo> {
  const args = [
    "-v", "error",
    "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,duration:format=duration",
    "-of", "json",
    filePath,
  ];
  return new Promise((resolve, reject) => {
    const proc = spawn(resolveFfprobePath(), args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    proc.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
    proc.on("error", (err) => reject(new Error(`无法启动 FFprobe: ${err.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`探测媒体失败 (${path.basename(filePath)}): ${stderr.slice(0, 300)}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout || "{}") as {
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            avg_frame_rate?: string;
            r_frame_rate?: string;
            duration?: string;
          }>;
          format?: { duration?: string };
        };
        const streams = parsed.streams ?? [];
        const v = streams.find((s) => s.codec_type === "video");
        const a = streams.find((s) => s.codec_type === "audio");
        const fmtDur = Number(parsed.format?.duration ?? 0);
        const vidDur = Number(v?.duration ?? 0);
        const durationSec = Number.isFinite(fmtDur) && fmtDur > 0
          ? fmtDur
          : Number.isFinite(vidDur) && vidDur > 0
          ? vidDur
          : 0;
        const fps = parseFrameRate(v?.avg_frame_rate) || parseFrameRate(v?.r_frame_rate) || 30;
        resolve({
          durationSec: Math.round(durationSec * 1000) / 1000,
          width: v?.width ?? 0,
          height: v?.height ?? 0,
          fps: Math.round(fps * 1000) / 1000,
          hasAudio: Boolean(a),
          videoCodec: v?.codec_name ?? "",
          audioCodec: a?.codec_name ?? "",
        });
      } catch (err) {
        reject(new Error(`解析媒体信息失败 (${path.basename(filePath)}): ${String(err)}`));
      }
    });
  });
}

export function runFfmpegBuffer(args: string[], signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("TASK_CANCELLED"));
      return;
    }
    const proc = spawn(resolveFfmpegPath(), args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = "";
    const onAbort = () => {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2000);
    });
    proc.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error(`无法启动 FFmpeg: ${err.message}`));
    });
    proc.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(new Error("TASK_CANCELLED"));
        return;
      }
      if (code !== 0) {
        reject(new Error(`FFmpeg 执行失败 (code ${code}): ${stderr.slice(-500)}`));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });
}

export async function runFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
  await runFfmpegBuffer(args, signal);
}

/**
 * 解码视频音轨为 16kHz 单声道 Int16 PCM 采样数组（供 20ms RMS 能量包络计算）。
 */
export async function decodeMono16kPcm(
  videoPath: string,
  options?: { startSec?: number; durationSec?: number; signal?: AbortSignal },
): Promise<Int16Array> {
  const args = ["-v", "error"];
  if (options?.startSec !== undefined && options.startSec > 0) {
    args.push("-ss", options.startSec.toFixed(3));
  }
  if (options?.durationSec !== undefined && options.durationSec > 0) {
    args.push("-t", options.durationSec.toFixed(3));
  }
  args.push("-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1");
  const buf = await runFfmpegBuffer(args, options?.signal);
  const sampleCount = Math.floor(buf.byteLength / 2);
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

/**
 * 使用 FFmpeg 解码任意图片/视频单帧为原始 RGBA 像素缓冲。
 */
export async function decodeImageRgba(
  imagePath: string,
  signal?: AbortSignal,
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const info = await probeMedia(imagePath);
  if (info.width <= 0 || info.height <= 0) {
    throw new Error(`无法读取图像尺寸: ${imagePath}`);
  }
  const buf = await runFfmpegBuffer(
    ["-v", "error", "-i", imagePath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    signal,
  );
  const expected = info.width * info.height * 4;
  if (buf.byteLength < expected) {
    throw new Error(`图像像素解码长度不足: 期望 ${expected}, 实际 ${buf.byteLength}`);
  }
  return {
    width: info.width,
    height: info.height,
    rgba: new Uint8Array(buf.buffer, buf.byteOffset, expected),
  };
}

export async function extractVideoFramePng(
  videoPath: string,
  atSec: number,
  outPngPath: string,
  signal?: AbortSignal,
): Promise<void> {
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
  await runFfmpeg(
    [
      "-y", "-v", "error",
      "-ss", Math.max(0, atSec).toFixed(3),
      "-i", videoPath,
      "-frames:v", "1",
      outPngPath,
    ],
    signal,
  );
}

// ---------------- 纯 Node 内置 zlib 的零依赖 RGBA PNG 编码器 ----------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodeRgbaToPngBuffer(width: number, height: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // color type 6 = RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const rawScanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    rawScanlines[rowOut] = 0; // filter type 0 (None)
    const rowIn = y * stride;
    Buffer.from(rgba.buffer, rgba.byteOffset + rowIn, stride).copy(rawScanlines, rowOut + 1);
  }
  const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function writeRgbaPng(filePath: string, width: number, height: number, rgba: Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, encodeRgbaToPngBuffer(width, height, rgba));
}
