import { describe, expect, it } from "vitest";
import {
  checkContinuousSegments,
  expandContinuousRange,
  expandToDuration,
  type SeriesAsset,
} from "../src/main/services/continuous-range";

// SPEC-09：连续成片模型的最小单元测试——成片必须是原片的一段连续区间，中间不剪。
const series: SeriesAsset[] = [
  { assetId: "a1", index: 0, path: "ep01.mp4", durationMs: 100_000 },
  { assetId: "a2", index: 1, path: "ep02.mp4", durationMs: 120_000 },
  { assetId: "a3", index: 2, path: "ep03.mp4", durationMs: 90_000 },
];

describe("expandContinuousRange", () => {
  it("keeps a same-episode range as a single segment", () => {
    const result = expandContinuousRange(series, { assetId: "a1", ms: 30_000 }, { assetId: "a1", ms: 75_000 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.segments).toEqual([{ assetId: "a1", startMs: 30_000, endMs: 75_000 }]);
    expect(result.totalMs).toBe(45_000);
  });

  it("plays to the end of the episode, then whole episodes, then from zero", () => {
    const result = expandContinuousRange(series, { assetId: "a1", ms: 90_000 }, { assetId: "a3", ms: 20_000 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.segments).toEqual([
      { assetId: "a1", startMs: 90_000, endMs: 100_000 },
      { assetId: "a2", startMs: 0, endMs: 120_000 },
      { assetId: "a3", startMs: 0, endMs: 20_000 },
    ]);
    expect(result.totalMs).toBe(150_000);
    expect(checkContinuousSegments(result.segments, series)).toEqual([]);
  });

  it("refuses an ending that sits on an earlier episode", () => {
    const result = expandContinuousRange(series, { assetId: "a3", ms: 0 }, { assetId: "a1", ms: 10_000 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("结尾所在集早于开头所在集");
  });
});

describe("expandToDuration", () => {
  it("fills the target duration forward without skipping anything", () => {
    const result = expandToDuration(series, { assetId: "a1", ms: 40_000 }, 100_000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.segments).toEqual([
      { assetId: "a1", startMs: 40_000, endMs: 100_000 },
      { assetId: "a2", startMs: 0, endMs: 40_000 },
    ]);
    expect(result.totalMs).toBe(100_000);
    expect(checkContinuousSegments(result.segments, series)).toEqual([]);
  });

  it("returns the shorter available length when the series runs out", () => {
    const result = expandToDuration(series, { assetId: "a3", ms: 10_000 }, 500_000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.segments).toEqual([{ assetId: "a3", startMs: 10_000, endMs: 90_000 }]);
    expect(result.totalMs).toBe(80_000);
  });

  it("rejects an unknown start asset or a non-positive target", () => {
    expect(expandToDuration(series, { assetId: "missing", ms: 0 }, 10_000).ok).toBe(false);
    expect(expandToDuration(series, { assetId: "a1", ms: 0 }, 0).ok).toBe(false);
  });
});

describe("checkContinuousSegments", () => {
  it("accepts a straight continuous run", () => {
    expect(
      checkContinuousSegments(
        [
          { assetId: "a1", startMs: 10_000, endMs: 100_000 },
          { assetId: "a2", startMs: 0, endMs: 120_000 },
        ],
        series
      )
    ).toEqual([]);
  });

  it("flags a skipped episode in the middle", () => {
    const errors = checkContinuousSegments(
      [
        { assetId: "a1", startMs: 10_000, endMs: 100_000 },
        { assetId: "a3", startMs: 0, endMs: 30_000 },
      ],
      series
    );
    expect(errors.join("；")).toContain("跳过了剧集内容");
  });

  it("flags a middle cut inside one episode and reused material", () => {
    const errors = checkContinuousSegments(
      [
        { assetId: "a1", startMs: 10_000, endMs: 40_000 },
        { assetId: "a1", startMs: 60_000, endMs: 90_000 },
      ],
      series
    );
    expect(errors.join("；")).toContain("跳过了剧集内容");
    expect(errors.join("；")).toContain("重复使用");
  });
});
