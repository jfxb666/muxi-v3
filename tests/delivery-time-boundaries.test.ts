import { describe, expect, it } from "vitest";
import { elapsedSince, estimateRemaining, estimateRemainingMs, formatDuration } from "../src/renderer/src/lib/delivery-timing";
import { preflightAgeMinutes, preflightAgeLabel, preflightStaleNote } from "../src/renderer/src/lib/preflight-view";

/**
 * 时间类边界值（SPEC-10 §25.75）。
 *
 * 这些函数的共同点是「输入来自系统时钟与进度回调」——两者都可能给出荒谬值：
 * 时钟被改到过去、进度回调回退、percent 恰好落在阈值上。它们在界面上直接变成一句给人看的话，
 * 所以每条边界都得钉住，包括「宁可不说，也不说错」的那些。
 */

const NOW = Date.parse("2026-12-04T10:00:00.000Z");

describe("estimateRemainingMs：只在进度够时才开口", () => {
  it("低于 5% 一律不给值——2% 会把误差放大十几倍", () => {
    expect(estimateRemainingMs({ elapsedMs: 1000, percent: 4 })).toBeNull();
    expect(estimateRemainingMs({ elapsedMs: 1000, percent: 0 })).toBeNull();
  });

  it("恰好 5% 给值（阈值用 >=）", () => {
    expect(estimateRemainingMs({ elapsedMs: 5000, percent: 5 })).toBe(95000);
  });

  it("100% 与超过 100% 都不给值——已完成不该显示「还差 0」", () => {
    expect(estimateRemainingMs({ elapsedMs: 60000, percent: 100 })).toBeNull();
    expect(estimateRemainingMs({ elapsedMs: 60000, percent: 120 })).toBeNull();
  });

  it("缺少放在任意一侧都不猜", () => {
    expect(estimateRemainingMs({ elapsedMs: null, percent: 50 })).toBeNull();
    expect(estimateRemainingMs({ elapsedMs: 1000, percent: null })).toBeNull();
  });

  it("非有限数（NaN/Infinity）不给值", () => {
    expect(estimateRemainingMs({ elapsedMs: Number.NaN, percent: 50 })).toBeNull();
    expect(estimateRemainingMs({ elapsedMs: 1000, percent: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it("50% 时剩余等于已用，四舍五入到整数毫秒", () => {
    expect(estimateRemainingMs({ elapsedMs: 333, percent: 50 })).toBe(333);
    expect(estimateRemainingMs({ elapsedMs: 1001, percent: 50 })).toBe(1001);
  });
});

describe("elapsedSince：时钟被改到过去时不显示负数", () => {
  it("开始时间晚于现在（时钟回拨）→ 0，不是负数", () => {
    expect(elapsedSince(new Date(NOW + 60_000).toISOString(), NOW)).toBe(0);
  });

  it("没有开始时间或不可解析 → null，不猜 0", () => {
    expect(elapsedSince(null, NOW)).toBeNull();
    expect(elapsedSince("not-a-date", NOW)).toBeNull();
  });

  it("正常区间按毫秒差返回", () => {
    expect(elapsedSince(new Date(NOW - 30_000).toISOString(), NOW)).toBe(30_000);
  });
});

describe("formatDuration：三段进位与非法输入", () => {
  it("负数与 NaN 显示破折号，而不是 -3 秒", () => {
    expect(formatDuration(-1)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
  });

  it("999ms 走毫秒档，1000ms 走秒档", () => {
    expect(formatDuration(999)).toBe("999 毫秒");
    expect(formatDuration(1000)).toBe("1 秒");
  });

  it("整分钟不写 0 秒，跨小时补零", () => {
    expect(formatDuration(120_000)).toBe("2 分");
    expect(formatDuration(125_000)).toBe("2 分 5 秒");
    expect(formatDuration(3_600_000)).toBe("1 时 00 分");
    expect(formatDuration(3_900_000)).toBe("1 时 05 分");
  });
});

describe("预检时效：时钟回拨与阈值", () => {
  it("结论时间在未来（时钟回拨）→ 0 分钟，不说「-5 分钟前」", () => {
    expect(preflightAgeMinutes(new Date(NOW + 5 * 60_000).toISOString(), NOW)).toBe(0);
    expect(preflightAgeLabel(new Date(NOW + 5 * 60_000).toISOString(), NOW)).toBe("结论来自刚才");
  });

  it("不可解析 → null 与「时间未知」，并且不提示重跑", () => {
    expect(preflightAgeMinutes("nope", NOW)).toBeNull();
    expect(preflightAgeLabel("nope", NOW)).toBe("结论时间未知");
    expect(preflightStaleNote("nope", NOW)).toBeNull();
  });

  it("阈值是「到点才算旧」：9 分钟不提示、10 分钟提示", () => {
    expect(preflightStaleNote(new Date(NOW - 9 * 60_000).toISOString(), NOW)).toBeNull();
    expect(preflightStaleNote(new Date(NOW - 10 * 60_000).toISOString(), NOW)).toContain("建议重跑");
  });

  it("取整到分钟：30 秒会显示 1 分钟前（既有行为，记录在此）", () => {
    expect(preflightAgeMinutes(new Date(NOW - 30_000).toISOString(), NOW)).toBe(1);
  });
});

describe("estimateRemaining：没有进度时用历史中位数，并说清来源", () => {
  it("进度够就走本次比例，不看基准", () => {
    expect(estimateRemaining({ elapsedMs: 5000, percent: 50, baselineMedianMs: 8000 })).toEqual({
      ms: 5000,
      source: "progress",
      exceeded: false,
    });
  });

  it("进度还没到 5% 时改用中位数减去已用", () => {
    expect(estimateRemaining({ elapsedMs: 2000, percent: 2, baselineMedianMs: 8000 })).toEqual({
      ms: 6000,
      source: "baseline",
      exceeded: false,
    });
  });

  it("没有进度但有中位数也给值，来源标成 baseline", () => {
    expect(estimateRemaining({ elapsedMs: 0, percent: null, baselineMedianMs: 31_000 })).toEqual({
      ms: 31_000,
      source: "baseline",
      exceeded: false,
    });
  });

  it("已用时间超过中位数时剩余记 0 并标 exceeded", () => {
    expect(estimateRemaining({ elapsedMs: 40_000, percent: null, baselineMedianMs: 31_000 })).toEqual({
      ms: 0,
      source: "baseline",
      exceeded: true,
    });
  });

  it("本次进度到 100% 时不预测——那是「该出结果了」", () => {
    expect(estimateRemaining({ elapsedMs: 9000, percent: 100, baselineMedianMs: 31_000 }).ms).toBeNull();
  });

  it("中位数不可用（0/负数/NaN/缺失）时 source 是 none", () => {
    for (const median of [0, -1, Number.NaN, null, undefined]) {
      expect(estimateRemaining({ elapsedMs: 1000, percent: null, baselineMedianMs: median }).source).toBe("none");
    }
  });

  it("已用时间缺失时也不拿中位数硬算", () => {
    expect(estimateRemaining({ elapsedMs: null, percent: null, baselineMedianMs: 31_000 }).source).toBe("none");
  });
});
