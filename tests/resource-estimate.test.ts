import { describe, it, expect } from "vitest";
import { estimateRenderResources } from "../src/main/services/resource-estimate";

describe("render resource estimates", () => {
  it("returns ranges and disk usage for 1080p output", () => {
    const estimate = estimateRenderResources({
      width: 1920,
      height: 1080,
      fps: 30,
      durationMs: 10_000,
      segmentCount: 1,
    });
    expect(estimate.cpuCoreSecondsMin).toBeGreaterThan(0);
    expect(estimate.cpuCoreSecondsMax).toBeGreaterThan(estimate.cpuCoreSecondsMin);
    expect(estimate.memoryMbMin).toBeGreaterThan(0);
    expect(estimate.memoryMbMax).toBeGreaterThan(estimate.memoryMbMin);
    expect(estimate.diskMb).toBeGreaterThan(0);
    expect(estimate.recommendedConcurrency).toBe(1);
    expect(estimate.assumptions.length).toBeGreaterThan(0);
  });

  it("scales CPU and disk with resolution", () => {
    const small = estimateRenderResources({ width: 640, height: 360, fps: 30, durationMs: 10_000, segmentCount: 1 });
    const large = estimateRenderResources({ width: 1920, height: 1080, fps: 30, durationMs: 10_000, segmentCount: 1 });
    expect(large.cpuCoreSecondsMax).toBeGreaterThan(small.cpuCoreSecondsMax);
    expect(large.diskMb).toBeGreaterThan(small.diskMb);
    expect(large.memoryMbMax).toBeGreaterThan(small.memoryMbMax);
  });

  it("adds per-segment overhead for multi-segment renders", () => {
    const single = estimateRenderResources({ width: 1080, height: 1920, fps: 30, durationMs: 30_000, segmentCount: 1 });
    const multi = estimateRenderResources({ width: 1080, height: 1920, fps: 30, durationMs: 30_000, segmentCount: 4 });
    expect(multi.cpuCoreSecondsMax).toBeGreaterThan(single.cpuCoreSecondsMax);
    expect(multi.diskMb).toBeGreaterThan(single.diskMb);
    expect(multi.memoryMbMax).toBeGreaterThan(single.memoryMbMax);
  });
});
