import { describe, expect, it } from "vitest";
import type { EnvironmentHealthDto } from "../src/shared/schemas/delivery-ipc";
import { ageText, healthChip } from "../src/renderer/src/lib/delivery-health-view";

function health(overrides: Partial<EnvironmentHealthDto> = {}): EnvironmentHealthDto {
  return {
    state: "ready",
    checkedAt: "2026-12-04T10:00:00.000Z",
    ageMinutes: 5,
    ready: true,
    fails: [],
    warns: [],
    ...overrides,
  };
}

describe("环境健康 chip 的措辞", () => {
  it("没查过不能被显示成绿灯", () => {
    const chip = healthChip(null);
    expect(chip.label).toBe("环境未检查");
    expect(chip.tone).toBe("neutral");
    expect(healthChip(health({ state: "unknown" })).tone).toBe("neutral");
  });

  it("可用带出「多久以前」与提醒数", () => {
    const chip = healthChip(health({ warns: [{ id: "a", message: "x" }, { id: "b", message: "y" }] }));
    expect(chip.label).toBe("环境可用");
    expect(chip.tone).toBe("mint");
    expect(chip.detail).toContain("5 分钟前");
    expect(chip.detail).toContain("2 项提醒");
  });

  it("有问题时把第一条失败摆到最前面，多条给出数量", () => {
    const chip = healthChip(
      health({
        state: "blocked",
        ready: false,
        fails: [
          { id: "draft_library", message: "库里没有 5.9.x 种子工程" },
          { id: "disk_space", message: "剩余空间不足" },
        ],
      }),
    );
    expect(chip.tone).toBe("danger");
    expect(chip.label).toContain("等 2 项");
    expect(chip.detail).toContain("5.9.x");
  });

  it("过期用 warning 而不是 danger，并说明可刷新", () => {
    const chip = healthChip(health({ state: "stale", ageMinutes: 95 }));
    expect(chip.tone).toBe("warning");
    expect(chip.label).toBe("环境结论已过期");
    expect(chip.detail).toContain("1 小时前");
    expect(chip.detail).toContain("重新预检");
  });

  it("检查时间不可得时不编造时间", () => {
    expect(healthChip(health({ ageMinutes: null })).detail).toContain("检查时间未知");
  });
});

describe("年龄文案", () => {
  it("覆盖分钟/小时/天与非法值", () => {
    expect(ageText(0)).toBe("刚刚");
    expect(ageText(0.6)).toBe("刚刚");
    expect(ageText(42)).toBe("42 分钟前");
    expect(ageText(60)).toBe("1 小时前");
    // 48 小时以内仍按小时说：30 小时写「30 小时前」比「1 天前」更接近事实。
    expect(ageText(60 * 30)).toBe("30 小时前");
    expect(ageText(60 * 49)).toBe("2 天前");
    expect(ageText(-1)).toBeNull();
    expect(ageText(Number.NaN)).toBeNull();
  });
});
