import { describe, expect, it } from "vitest";
import {
  breaksJoin,
  MAX_SEGMENT_MS,
  MIN_SEGMENT_MS,
  nudgeOutPoint,
  segmentDuration,
  totalDuration,
} from "../src/renderer/src/lib/plan-segment-nudge";

function seg(srcInMs: number, srcOutMs: number, assetId = "a1") {
  return { assetId, srcInMs, srcOutMs };
}

describe("segmentDuration / totalDuration", () => {
  it("单段时长为出点减入点，总时长为各段之和", () => {
    const segments = [seg(0, 8000), seg(8000, 20000)];
    expect(segmentDuration(segments[0]!)).toBe(8000);
    expect(totalDuration(segments)).toBe(20000);
  });

  it("出点小于入点时按 0 计，不返回负数", () => {
    expect(segmentDuration(seg(5000, 1000))).toBe(0);
  });
});

describe("nudgeOutPoint", () => {
  it("往后挪 500ms 时只改该段的出点", () => {
    const segments = [seg(0, 8000), seg(0, 4000)];
    const result = nudgeOutPoint(segments, 0, 500);
    expect(result.applied).toBe(500);
    expect(result.reason).toBe("ok");
    expect(result.segments[0]).toMatchObject({ srcInMs: 0, srcOutMs: 8500 });
    expect(result.segments[1]).toBe(segments[1]);
  });

  it("已经贴在下限时挪不动，报 min_duration", () => {
    const result = nudgeOutPoint([seg(0, MIN_SEGMENT_MS)], 0, -500);
    expect(result.applied).toBe(0);
    expect(result.reason).toBe("min_duration");
  });

  it("接近下限时只夹取到 500ms，而不是整体拒绝", () => {
    const result = nudgeOutPoint([seg(0, 700)], 0, -500);
    expect(result.applied).toBe(-200);
    expect(result.reason).toBe("ok");
    expect(result.segments[0]).toMatchObject({ srcOutMs: 500 });
    expect(MIN_SEGMENT_MS).toBe(500);
  });

  it("超过 480 秒时夹在上限并报 max_duration", () => {
    const result = nudgeOutPoint([seg(0, MAX_SEGMENT_MS)], 0, 500);
    expect(result.applied).toBe(0);
    expect(result.reason).toBe("max_duration");
    expect(result.segments[0]).toMatchObject({ srcOutMs: MAX_SEGMENT_MS });
  });

  it("索引越界时原样返回，不改任何段", () => {
    const segments = [seg(0, 1000)];
    const result = nudgeOutPoint(segments, 5, 500);
    expect(result.applied).toBe(0);
    expect(result.reason).toBe("out_of_range");
    expect(result.segments).toBe(segments);
  });

  it("不修改传入数组（纯函数）", () => {
    const segments = [seg(0, 1000)];
    nudgeOutPoint(segments, 0, 500);
    expect(segments[0]).toMatchObject({ srcOutMs: 1000 });
  });
});

describe("breaksJoin", () => {
  it("下一段入点等于本段出点时算相接，挪出点会拆开", () => {
    const segments = [seg(0, 8000), seg(8000, 12000)];
    expect(breaksJoin(segments, 0)).toBe(true);
    const nudged = nudgeOutPoint(segments, 0, 500);
    expect(breaksJoin(nudged.segments, 0)).toBe(false);
  });

  it("本来就不相接、或没有下一段时，不算拆开", () => {
    expect(breaksJoin([seg(0, 8000), seg(9000, 12000)], 0)).toBe(false);
    expect(breaksJoin([seg(0, 8000)], 0)).toBe(false);
  });
});
