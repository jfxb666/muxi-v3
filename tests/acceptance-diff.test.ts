import { describe, expect, it } from "vitest";
import { diffAcceptanceTables, renderAcceptanceDiff } from "../scripts/acceptance-report.mjs";

const prev = [
  { stage: "环境", status: "PASS" },
  { stage: "交付 (mp4)", status: "PASS" },
  { stage: "失败路径", status: "PASS" },
  { stage: "自检", status: "PASS" },
];

const meta = { generatedAt: "2026-12-05 17:00 +0800", head: "abc1234", passed: 4, total: 4 };

describe("验收快照对比（§26.39）", () => {
  it("没有变化时明确说「与上次相同」，而不是留空", () => {
    const text = renderAcceptanceDiff(diffAcceptanceTables(prev, prev), meta);
    expect(text).toContain("与上次相同");
    expect(text).toContain("HEAD abc1234");
  });

  it("由绿转红单独列，并排在新增之前（最该先看到的放在前面）", () => {
    const current = [
      { stage: "环境", status: "PASS" },
      { stage: "交付 (mp4)", status: "FAIL" },
      { stage: "失败路径", status: "PASS" },
      { stage: "自检", status: "PASS" },
      { stage: "新检查", status: "PASS" },
    ];
    const diff = diffAcceptanceTables(prev, current);
    expect(diff.turnedRed).toEqual([{ stage: "交付 (mp4)", status: "FAIL" }]);
    expect(diff.added).toEqual([{ stage: "新检查", status: "PASS" }]);
    const text = renderAcceptanceDiff(diff, meta);
    expect(text.indexOf("由绿转红")).toBeLessThan(text.indexOf("新增"));
  });

  it("消失的检查项要报出来——悄悄少一行最容易糊弄过去", () => {
    const current = prev.filter((row) => row.stage !== "自检");
    const diff = diffAcceptanceTables(prev, current);
    expect(diff.removed).toEqual([{ stage: "自检", status: "PASS" }]);
    expect(renderAcceptanceDiff(diff, meta)).toContain("自检");
  });

  it("由红转绿单独一类，不和「新增」混在一起", () => {
    const before = [{ stage: "交付 (mp4)", status: "FAIL" }];
    const current = [{ stage: "交付 (mp4)", status: "PASS" }];
    const diff = diffAcceptanceTables(before, current);
    expect(diff.turnedGreen).toEqual([{ stage: "交付 (mp4)", status: "PASS" }]);
    expect(diff.turnedRed).toEqual([]);
  });

  it("说明文字变了但结论没变，不算差异", () => {
    const current = prev.map((row) => ({ ...row, detail: "换了措辞" }));
    expect(diffAcceptanceTables(prev, current)).toEqual({ added: [], removed: [], turnedRed: [], turnedGreen: [] });
  });
});
