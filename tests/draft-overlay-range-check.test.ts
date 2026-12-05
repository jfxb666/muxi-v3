import { describe, expect, it } from "vitest";
import { buildJianyingChecks, type JianyingFacts } from "../src/main/services/delivery-qa";

/**
 * `draft_overlay_range` 的四种结论（§26.134）。
 *
 * 关键边界：**读不到**不是通过、**轨不存在**也不在这里定罪（那条归 draft_tracks）。
 */
const base: JianyingFacts = {
  draftPathExists: true,
  sidecarPresent: true,
  sidecarStatus: "ready",
  expectedTimelineCount: 1,
  actualTimelineCount: 1,
  expectedDurationMs: 7000,
  actualDurationUs: 7000000,
  lintExitCode: 0,
  capcutCliVersion: "0.36.0",
  draftName: "MUXI-p1-run-abcdef12",
};

const rangeCheck = (facts: JianyingFacts) =>
  buildJianyingChecks(facts).find((check) => check.id === "draft_overlay_range");

describe("草稿里覆盖层位置（§26.134）", () => {
  it("位置与 CEP 一致时给 pass", () => {
    const check = rangeCheck({
      ...base,
      overlayPlan: { outro: { startMs: 4000, durationMs: 3000 } },
      overlayRanges: [{ role: "outro", startMs: 4000, durationMs: 3000, segments: 1 }],
    });
    expect(check).toMatchObject({ status: "pass" });
    expect(check?.message).toContain("片尾");
  });

  it("容差内的帧对齐不算错位（100ms 以内）", () => {
    const check = rangeCheck({
      ...base,
      overlayPlan: { outro: { startMs: 4000, durationMs: 3000 } },
      overlayRanges: [{ role: "outro", startMs: 4040, durationMs: 2960, segments: 1 }],
    });
    expect(check).toMatchObject({ status: "pass" });
  });

  it("片尾被放到开头时判 fail，并写出期望与实际", () => {
    const check = rangeCheck({
      ...base,
      overlayPlan: { outro: { startMs: 4000, durationMs: 3000 } },
      overlayRanges: [{ role: "outro", startMs: 0, durationMs: 3000, segments: 1 }],
    });
    expect(check).toMatchObject({ status: "fail" });
    expect(check?.message).toContain("片尾位置不对");
    expect(check?.message).toContain("4000ms");
  });

  it("模板只铺了前一段也判 fail", () => {
    const check = rangeCheck({
      ...base,
      overlayPlan: { template: { startMs: 0, durationMs: 7000 } },
      overlayRanges: [{ role: "template", startMs: 0, durationMs: 3000, segments: 1 }],
    });
    expect(check).toMatchObject({ status: "fail" });
    expect(check?.message).toContain("模板位置不对");
  });

  it("读不到时间范围时给 warn：没核到不能说位置正确", () => {
    const check = rangeCheck({
      ...base,
      overlayPlan: { outro: { startMs: 4000, durationMs: 3000 } },
      overlayRanges: null,
    });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("没核到");
  });

  it("读到轨但没有期望的那条时也只在没核到的口径里说，不重复定罪", () => {
    const check = rangeCheck({
      ...base,
      overlayPlan: { outro: { startMs: 4000, durationMs: 3000 } },
      overlayRanges: [{ role: "template", startMs: 0, durationMs: 7000, segments: 1 }],
    });
    expect(check).toMatchObject({ status: "warn" });
    expect(check?.message).toContain("找不到期望的覆盖层轨");
  });

  it("方案没有片尾/模板时不出这条检查", () => {
    expect(rangeCheck({ ...base, overlayPlan: {} })).toBeUndefined();
  });
});
