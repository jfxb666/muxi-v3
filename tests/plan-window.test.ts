import { describe, expect, it } from "vitest";
import { batchWindow, formatSeconds, windowFill, windowState } from "../src/renderer/src/lib/plan-window";

describe("batchWindow", () => {
  it("秒转毫秒，正常批次行可用", () => {
    expect(batchWindow({ duration_min_sec: 30, duration_max_sec: 60 })).toEqual({ minMs: 30000, maxMs: 60000 });
  });

  it("缺列、非数字、上下限倒置都视为没有窗口", () => {
    expect(batchWindow({})).toBeNull();
    expect(batchWindow({ duration_min_sec: 30 })).toBeNull();
    expect(batchWindow({ duration_min_sec: "30", duration_max_sec: 60 })).toBeNull();
    expect(batchWindow({ duration_min_sec: 60, duration_max_sec: 60 })).toBeNull();
    expect(batchWindow(null)).toBeNull();
  });
});

describe("windowState", () => {
  const window = { minMs: 30000, maxMs: 60000 };

  it("区间内给 inside，并写出窗口范围", () => {
    const state = windowState(45000, window);
    expect(state.verdict).toBe("inside");
    expect(state.deltaMs).toBe(0);
    expect(state.note).toBe("在窗口内（30 秒–60 秒）");
  });

  it("超出上限时给出超出多少，并点明会变成 rejected", () => {
    const state = windowState(64000, window);
    expect(state.verdict).toBe("above");
    expect(state.deltaMs).toBe(4000);
    expect(state.note).toContain("超出窗口上限 4 秒");
    expect(state.note).toContain("batch_duration_window");
  });

  it("不足下限时给出还差多少", () => {
    const state = windowState(24000, window);
    expect(state.verdict).toBe("below");
    expect(state.deltaMs).toBe(6000);
    expect(state.note).toContain("不足窗口下限 6 秒");
  });

  it("恰好等于上下限时算在窗口内", () => {
    expect(windowState(30000, window).verdict).toBe("inside");
    expect(windowState(60000, window).verdict).toBe("inside");
  });

  it("没有窗口时说清楚是「不知道」，而不是猜一个结论", () => {
    const state = windowState(45000, null);
    expect(state.verdict).toBe("unknown");
    expect(state.note).toContain("无法判断");
  });
});

describe("windowFill / formatSeconds", () => {
  it("填充比例以上限为满刻度并夹在 0..1", () => {
    expect(windowFill(30000, { minMs: 30000, maxMs: 60000 })).toBeCloseTo(0.5, 5);
    expect(windowFill(90000, { minMs: 30000, maxMs: 60000 })).toBe(1);
    expect(windowFill(-100, { minMs: 30000, maxMs: 60000 })).toBe(0);
    expect(windowFill(45000, null)).toBe(0);
  });

  it("整秒不显示小数点", () => {
    expect(formatSeconds(4000)).toBe("4 秒");
    expect(formatSeconds(4500)).toBe("4.5 秒");
    expect(formatSeconds(0)).toBe("0 秒");
  });
});
