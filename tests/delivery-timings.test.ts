import { describe, expect, it } from "vitest";
import { baselineNote, formatMs, timingLine } from "../src/renderer/src/lib/delivery-timings";

const baseline = { samples: 7, medianPortMs: 8000, medianQaMs: 500, sufficient: true };
const thin = { samples: 1, medianPortMs: null, medianQaMs: null, sufficient: false };

describe("耗时格式化", () => {
  it("毫秒与秒的边界", () => {
    expect(formatMs(0)).toBe("0ms");
    expect(formatMs(999)).toBe("999ms");
    expect(formatMs(1000)).toBe("1.0s");
    expect(formatMs(31_240)).toBe("31.2s");
    expect(formatMs(1051)).toBe("1.1s");
  });

  it("非法值给短横线，而不是 0ms", () => {
    expect(formatMs(Number.NaN)).toBe("-");
    expect(formatMs(-5)).toBe("-");
  });
});

describe("倍数说明", () => {
  it("31.2 秒对着 8 秒中位数是 3.9 倍偏慢", () => {
    expect(baselineNote(31_200, baseline)).toBe("平时的 3.9 倍（偏慢）");
  });

  it("明显更快时说偏快，接近时说接近", () => {
    expect(baselineNote(2000, baseline)).toBe("平时的 0.25 倍（偏快）");
    expect(baselineNote(9000, baseline)).toBe("与平时接近");
  });

  it("没有基准时说还没有历史，而不是省略这一句", () => {
    expect(baselineNote(31_200, null)).toBe("还没有可比的历史");
    expect(baselineNote(31_200, thin)).toBe("还没有可比的历史");
  });

  it("值本身不可用时不加说明", () => {
    expect(baselineNote(null, baseline)).toBeNull();
    expect(baselineNote(-1, baseline)).toBeNull();
  });
});

describe("任务卡耗时行", () => {
  it("交付 + 检查 + 倍数", () => {
    expect(timingLine({ portMs: 31_200, qaMs: 480, baseline })).toBe(
      "交付 31.2s · 检查 480ms · 平时的 3.9 倍（偏慢）",
    );
  });

  it("没有检查耗时时只写交付", () => {
    expect(timingLine({ portMs: 8200, qaMs: null, baseline })).toBe("交付 8.2s · 与平时接近");
  });

  it("完全没有测量值返回 null，由调用方写「（无耗时记录）」", () => {
    expect(timingLine({ portMs: null, qaMs: 10, baseline })).toBeNull();
  });
});
