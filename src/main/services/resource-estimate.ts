import { estimateRenderBytes } from "../media/disk";

export interface RenderResourceInput {
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  segmentCount: number;
}

export interface RenderResourceEstimate {
  cpuCoreSecondsMin: number;
  cpuCoreSecondsMax: number;
  memoryMbMin: number;
  memoryMbMax: number;
  diskMb: number;
  recommendedConcurrency: number;
  baseline: string;
  assumptions: string[];
}

const BASELINE_PIXELS_PER_SEC = 1920 * 1080 * 30;
const BASELINE_CORE_SECONDS_PER_SEC = 1.2;

/**
 * CPU/内存/磁盘估算。没有历史渲染速度时，按 1080p30 + x264 veryfast 保守基准折算，
 * 输出区间而不是单点承诺（PRD FR-004 / FR-006）。
 */
export function estimateRenderResources(input: RenderResourceInput): RenderResourceEstimate {
  const width = Math.max(1, input.width);
  const height = Math.max(1, input.height);
  const fps = Math.max(1, input.fps);
  const durationSec = Math.max(0.1, input.durationMs / 1000);
  const segmentCount = Math.max(1, input.segmentCount);

  const pixelRatio = (width * height * fps) / BASELINE_PIXELS_PER_SEC;
  const encodeCoreSeconds = durationSec * BASELINE_CORE_SECONDS_PER_SEC * Math.pow(pixelRatio, 0.85);
  const segmentOverheadSeconds = (segmentCount - 1) * 0.6;
  const totalCoreSeconds = Math.max(1, encodeCoreSeconds + segmentOverheadSeconds);

  const memoryBaseMb = 220 + (width * height * 60) / 1_000_000 + Math.min(60, (fps / 30) * 20);
  const memoryFactor = segmentCount > 1 ? 1.2 : 1;
  const diskMb = Math.ceil(estimateRenderBytes({ width, height, fps, durationMs: input.durationMs, segmentCount }) / (1024 * 1024));

  return {
    cpuCoreSecondsMin: Math.round(totalCoreSeconds * 0.7),
    cpuCoreSecondsMax: Math.round(totalCoreSeconds * 1.6),
    memoryMbMin: Math.round(memoryBaseMb * memoryFactor * 0.8),
    memoryMbMax: Math.round(memoryBaseMb * memoryFactor * 1.4),
    diskMb,
    recommendedConcurrency: 1,
    baseline: "初次估算：按 x264 veryfast / 1080p30 基准折算",
    assumptions: [
      "本地尚未积累历史渲染速度，使用保守基准",
      "CPU 与内存随素材编码复杂度、滤镜和磁盘性能波动",
      "并发保持 1，避免 CPU-only 机器上渲染抢占界面",
    ],
  };
}
