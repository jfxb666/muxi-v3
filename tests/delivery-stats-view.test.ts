import { describe, expect, it } from "vitest";
import { statsLine, statsTone } from "../src/renderer/src/lib/delivery-stats-view";

const base = {
  total: 12,
  byStatus: { queued: 0, running: 0, verifying: 0, succeeded: 9, failed: 2, cancelled: 1 },
  decided: 11,
  successRate: 9 / 11,
  medianPortMs: 8000,
};

describe("统计行", () => {
  it("把次数与成功率写成一行", () => {
    expect(statsLine(base)).toBe("交付 12 次 · 成功 9 · 失败 2 · 取消 1 · 成功率 82%");
  });

  it("样本不足时明说，而不是显示 100%", () => {
    expect(
      statsLine({ ...base, total: 1, byStatus: { ...base.byStatus, succeeded: 1, failed: 0, cancelled: 0 }, decided: 1, successRate: null }),
    ).toBe("交付 1 次 · 成功 1 · 样本不足（1 次判定）");
  });

  it("一次判定都没有时说还没有判定过成败", () => {
    expect(
      statsLine({ ...base, total: 2, byStatus: { ...base.byStatus, succeeded: 0, failed: 0, cancelled: 2 }, decided: 0, successRate: null }),
    ).toBe("交付 2 次 · 取消 2 · 还没有判定过成败");
  });

  it("没有任何任务时不出这一行", () => {
    expect(statsLine(null)).toBeNull();
    expect(statsLine({ ...base, total: 0 })).toBeNull();
  });

  it("零次成功/失败/取消的项不写，避免噪音", () => {
    expect(
      statsLine({ ...base, total: 3, byStatus: { ...base.byStatus, succeeded: 3, failed: 0, cancelled: 0 }, decided: 3, successRate: 1 }),
    ).toBe("交付 3 次 · 成功 3 · 成功率 100%");
  });
});

describe("统计色调", () => {
  it("按成功率分档，样本不足用中性色", () => {
    expect(statsTone({ ...base, successRate: 1 })).toBe("mint");
    expect(statsTone({ ...base, successRate: 0.75 })).toBe("warning");
    expect(statsTone({ ...base, successRate: 0.4 })).toBe("danger");
    expect(statsTone({ ...base, successRate: null })).toBe("neutral");
    expect(statsTone(null)).toBe("neutral");
  });
});
