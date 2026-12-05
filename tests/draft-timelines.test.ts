import { describe, expect, it } from "vitest";
import { mergedTimelines, timelineCostText } from "../src/shared/draft-timelines";

describe("合并草稿的时间线代价（§26.85）", () => {
  it("三条 30/35/30 秒的成片：条数、合计、最长最短都对", () => {
    const bench = mergedTimelines([
      { planId: "p1", planVersion: 1, programMs: 30_000 },
      { planId: "p2", planVersion: 1, programMs: 35_000 },
      { planId: "p3", planVersion: 1, programMs: 30_000 },
    ]);
    expect(bench).toEqual({ timelines: 3, totalMs: 95_000, longestMs: 35_000, shortestMs: 30_000 });
    expect(timelineCostText(bench)).toContain("3 条时间线");
    expect(timelineCostText(bench)).toContain("95 秒");
    expect(timelineCostText(bench)).toContain("30 秒–35 秒");
  });

  it("只有一条方案时不谈切换成本", () => {
    const bench = mergedTimelines([{ planId: "p1", planVersion: 1, programMs: 30_000 }]);
    expect(timelineCostText(bench)).toContain("没有区别");
  });

  it("没有方案 / 时长无效时不编数字", () => {
    expect(timelineCostText(mergedTimelines([]))).toBeNull();
    const bench = mergedTimelines([{ planId: "p1", planVersion: 1, programMs: 0 }]);
    expect(bench.totalMs).toBe(0);
    expect(timelineCostText(bench)).not.toContain("0 秒–");
  });
});
