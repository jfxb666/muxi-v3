import { describe, it, expect } from "vitest";
import { estimateRenderBytes } from "../src/main/media/disk";

describe("render disk estimate", () => {
  it("always includes a safety margin", () => {
    const bytes = estimateRenderBytes({ width: 320, height: 240, fps: 30, durationMs: 1000, segmentCount: 1 });
    expect(bytes).toBeGreaterThan(100 * 1024 * 1024);
  });

  it("scales with duration and resolution", () => {
    const small = estimateRenderBytes({ width: 1280, height: 720, fps: 30, durationMs: 30_000, segmentCount: 1 });
    const large = estimateRenderBytes({ width: 1920, height: 1080, fps: 60, durationMs: 60_000, segmentCount: 1 });
    expect(large).toBeGreaterThan(small);
  });

  it("reserves more space for multi-segment temp files", () => {
    const single = estimateRenderBytes({ width: 1920, height: 1080, fps: 30, durationMs: 60_000, segmentCount: 1 });
    const multi = estimateRenderBytes({ width: 1920, height: 1080, fps: 30, durationMs: 60_000, segmentCount: 3 });
    expect(multi).toBeGreaterThan(single);
  });
});
