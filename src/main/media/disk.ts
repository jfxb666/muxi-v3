import fs from "node:fs";

export interface DiskEstimateInput {
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  segmentCount: number;
}

export function estimateRenderBytes(input: DiskEstimateInput): number {
  const durationSec = Math.max(1, input.durationMs / 1000);
  const pixelsPerSecond = Math.max(1, input.width) * Math.max(1, input.height) * Math.max(1, input.fps);
  const targetBitrate = pixelsPerSecond * 0.09;
  const outputBytes = (targetBitrate / 8) * durationSec;
  const tempFactor = input.segmentCount > 1 ? 2.2 : 1.35;
  return Math.ceil(outputBytes * tempFactor + 100 * 1024 * 1024);
}

export function getAvailableBytes(dirPath: string): number | null {
  try {
    const stat = fs.statfsSync(dirPath);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

export function assertDiskSpace(dirPath: string, requiredBytes: number): void {
  const available = getAvailableBytes(dirPath);
  if (available === null) return;
  if (available < requiredBytes) {
    const requiredMb = Math.ceil(requiredBytes / 1024 / 1024);
    const availableMb = Math.floor(available / 1024 / 1024);
    throw new Error(`磁盘空间不足：预计需要约 ${requiredMb} MB，当前可用 ${availableMb} MB。请清理磁盘或更换输出目录。`);
  }
}
