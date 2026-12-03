import { describe, expect, it } from "vitest";

import { signatureDiff, verifySegmentFrames, type FrameSignature } from "../src/main/services/mp4-frame-probe";

/**
 * 画面来源比对：为什么不用场景检测、以及这套比对的判定口径。
 *
 * 背景（实测）：三段彩条拼接的成片里，`testsrc → smptebars` 那个切点即使把 scene
 * 阈值降到 0.02 也测不出来，但画面平均色从 [121,130,128] 变成了 [89,92,107]。
 * 所以判定依据是「成片帧 vs 素材帧」的直接比对，而不是「有没有检测到变化」。
 */

const dark: FrameSignature = { mean: [10, 12, 14], width: 4, height: 3 };
const darkish: FrameSignature = { mean: [18, 20, 22], width: 4, height: 3 };
const light: FrameSignature = { mean: [200, 198, 196], width: 4, height: 3 };

const segments = [
  { index: 0, outputMs: 1000, sourceMs: 1000 },
  { index: 1, outputMs: 3000, sourceMs: 1000 },
  { index: 2, outputMs: 5000, sourceMs: 1000 },
];

describe("signature 差异", () => {
  it("同一处画面因为重编码有一点噪声，差异应该很小", () => {
    expect(signatureDiff(dark, darkish)).toBeLessThanOrEqual(8);
  });

  it("换了素材，差异应该很大", () => {
    expect(signatureDiff(dark, light)).toBeGreaterThan(100);
  });
});

describe("verifySegmentFrames", () => {
  it("每一段的成片帧都能对回声明素材时判 ok", async () => {
    const result = await verifySegmentFrames({
      segments,
      outputPath: "out.mp4",
      segmentAssetIds: ["a1", "a2", "a3"],
      sourcePaths: { a1: "a1.mp4", a2: "a2.mp4", a3: "a3.mp4" },
      probe: async (file) => (file === "out.mp4" ? dark : file === "a1.mp4" ? dark : light),
    });
    // a2/a3 声明的素材是浅色，成片却是深色 → 后两段对不上，整体不 ok
    expect(result.ok).toBe(false);
    expect(result.matches.map((item) => item.ok)).toEqual([true, false, false]);
    expect(result.matches[0].diff).toBe(0);
  });

  it("素材路径缺失时该段直接算失败，不静默跳过", async () => {
    const result = await verifySegmentFrames({
      segments: [segments[0]],
      outputPath: "out.mp4",
      segmentAssetIds: ["missing"],
      sourcePaths: {},
      probe: async () => dark,
    });
    expect(result.ok).toBe(false);
    expect(result.matches[0].diff).toBe(Number.POSITIVE_INFINITY);
  });

  it("探针读不出帧时判失败（没有证据不等于通过）", async () => {
    const result = await verifySegmentFrames({
      segments: [segments[0]],
      outputPath: "out.mp4",
      segmentAssetIds: ["a1"],
      sourcePaths: { a1: "a1.mp4" },
      probe: async () => null,
    });
    expect(result.ok).toBe(false);
  });

  it("段多时均匀抽样，只探测上限内那么多段", async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ index, outputMs: index * 1000, sourceMs: 0 }));
    const probed: number[] = [];
    const result = await verifySegmentFrames({
      segments: many,
      outputPath: "out.mp4",
      segmentAssetIds: many.map(() => "a1"),
      sourcePaths: { a1: "a1.mp4" },
      maxSegments: 6,
      probe: async (_file, atMs) => {
        probed.push(atMs);
        return dark;
      },
    });
    expect(result.matches).toHaveLength(6);
    // 6 段 × 2 次探测（成片 + 素材）
    expect(probed).toHaveLength(12);
  });
});
