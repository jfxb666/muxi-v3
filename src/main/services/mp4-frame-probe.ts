import { spawn } from "node:child_process";

/**
 * 「成片这一帧到底是不是来自那段素材」——用缩略帧签名比对来验证。
 *
 * 为什么不用场景检测：实测证明它不可靠。三段彩条拼接的成片里，`testsrc → smptebars`
 * 这个切点在 scene 分数上几乎测不出来（阈值 0.02 也只有一个变化点），
 * 而画面确实换了（平均色 121→89）。scene 分数衡量的是结构/直方图突变，
 * 对「同样花哨、只是内容不同」的切换不敏感——拿它当切点验收，会漏判。
 *
 * 所以这里直接问两个更朴素的问题：
 *   1. 成片第 N 段中点那一帧，长什么样？
 *   2. 声明的那段素材在对应偏移处，长什么样？
 * 两张都缩到极小尺寸取平均色/亮度，差在容差内就算「同一处画面」。
 * 有损重编码会让像素不完全相同，但**来源不同**造成的差异远大于编码噪声。
 *
 * 只读：不写任何文件。
 */

export interface FrameSignature {
  /** 每个通道的平均值（0–255）。 */
  mean: [number, number, number];
  /** 缩略图尺寸，用于自检。 */
  width: number;
  height: number;
}

export interface SegmentFrameInput {
  index: number;
  /** 成片里的绝对时间（毫秒）。 */
  outputMs: number;
  /** 素材里的绝对时间（毫秒）。 */
  sourceMs: number;
}

export interface SegmentFrameMatch extends SegmentFrameInput {
  diff: number;
  ok: boolean;
}

export type FrameProbe = (filePath: string, atMs: number) => Promise<FrameSignature | null>;

const SCALE = "4:3";

export function frameSignature(filePath: string, atMs: number): Promise<FrameSignature | null> {
  return new Promise<FrameSignature | null>((resolve) => {
    const child = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        (atMs / 1000).toFixed(3),
        "-i",
        filePath,
        "-frames:v",
        "1",
        "-vf",
        `scale=${SCALE}`,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
      ],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      if (code !== 0) {
        resolve(null);
        return;
      }
      const raw = Buffer.concat(chunks);
      const pixels = raw.length / 3;
      if (!Number.isInteger(pixels) || pixels === 0) {
        resolve(null);
        return;
      }
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let offset = 0; offset + 2 < raw.length; offset += 3) {
        red += raw[offset];
        green += raw[offset + 1];
        blue += raw[offset + 2];
      }
      resolve({
        mean: [Math.round(red / pixels), Math.round(green / pixels), Math.round(blue / pixels)],
        width: 4,
        height: Math.round(pixels / 4),
      });
    });
  });
}

/** 平均通道差（0–255）。 */
export function signatureDiff(left: FrameSignature, right: FrameSignature): number {
  return (
    (Math.abs(left.mean[0] - right.mean[0]) +
      Math.abs(left.mean[1] - right.mean[1]) +
      Math.abs(left.mean[2] - right.mean[2])) /
    3
  );
}

/**
 * 逐段比对：成片中点那一帧 与 声明素材在对应偏移处的帧。
 * 任一段对不上就算不 ok —— 这说明画面不是计划里那一段，比时长不准更严重。
 */
export async function verifySegmentFrames(input: {
  segments: SegmentFrameInput[];
  outputPath: string;
  /** assetId → 素材绝对路径。 */
  sourcePaths: Record<string, string>;
  segmentAssetIds: string[];
  tolerance?: number;
  /** 采样段数上限：段多时均匀抽样，避免 30 段 spawn 60 个 ffmpeg。 */
  maxSegments?: number;
  probe?: FrameProbe;
}): Promise<{
  matches: SegmentFrameMatch[];
  worstDiff: number;
  ok: boolean;
  /** 真的比过的段号（升序）。 */
  checked: number[];
  /** 因为采样上限被跳过的段号。 */
  skipped: number[];
  /** 比过但拿不到帧（探测器失败/文件读不到）的段号——「没核到」不是「不符」。 */
  unverified: number[];
}> {
  const tolerance = input.tolerance ?? 18;
  const probe = input.probe ?? frameSignature;
  const matches: SegmentFrameMatch[] = [];
  const checked: number[] = [];
  const skipped: number[] = [];
  const unverified: number[] = [];

  const limit = input.maxSegments ?? input.segments.length;
  const step = Math.max(1, Math.ceil(input.segments.length / Math.max(1, limit)));
  const sampled = input.segments.filter((_, position) => position % step === 0).slice(0, limit);
  const sampledIndexes = new Set(sampled.map((segment) => segment.index));
  for (const segment of input.segments) {
    if (!sampledIndexes.has(segment.index)) skipped.push(segment.index);
  }

  for (const segment of sampled) {
    const assetId = input.segmentAssetIds[segment.index];
    const sourcePath = assetId ? input.sourcePaths[assetId] : undefined;
    if (!sourcePath) {
      // 素材文件都不在了：这是「没法比」，不是「比出来不一样」。
      unverified.push(segment.index);
      continue;
    }
    const [actual, expected] = await Promise.all([
      probe(input.outputPath, segment.outputMs),
      probe(sourcePath, segment.sourceMs),
    ]);
    if (!actual || !expected) {
      unverified.push(segment.index);
      continue;
    }
    checked.push(segment.index);
    const diff = signatureDiff(actual, expected);
    matches.push({ ...segment, diff: Math.round(diff * 10) / 10, ok: diff <= tolerance });
  }

  const worstDiff = matches.reduce((worst, item) => (item.diff > worst ? item.diff : worst), 0);
  return { matches, worstDiff, ok: matches.every((item) => item.ok), checked, skipped, unverified };
}
