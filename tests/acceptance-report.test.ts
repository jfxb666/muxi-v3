import { describe, expect, it } from "vitest";
import { buildAcceptanceTable } from "../scripts/acceptance-report.mjs";

const meta = { generatedAt: "2026-12-05 17:00 +0800", head: "abc1234", node: "v24.21.0", ffmpeg: "9.0.1" };

describe("验收表格（§26.38）", () => {
  it("同一行被 stdout 与 stderr 各写一次时只保留一条", () => {
    const stat = buildAcceptanceTable(
      ["PASS | 环境 | node v24", "PASS | 环境 | node v24", "PASS | 素材 | 3 段"],
      meta,
    );
    expect(stat.totals).toEqual({ total: 2, passed: 2, failed: 0 });
    expect(stat.rows.map((row) => row.stage)).toEqual(["环境", "素材"]);
  });

  it("失败会把结论写成 FAIL 并计数", () => {
    const stat = buildAcceptanceTable(["PASS | 环境 | ok", "FAIL | 交付 (mp4) | status=failed"], meta);
    expect(stat.totals).toEqual({ total: 2, passed: 1, failed: 1 });
    expect(stat.markdown).toContain("1 项 FAIL（共 2 项）");
    expect(stat.markdown).toContain("| 2 | 交付 (mp4) | **FAIL** | status=failed |");
  });

  it("说明里的竖线被转义，表格不会因此错列", () => {
    const stat = buildAcceptanceTable(["PASS | 聚合 | overall=succeeded | note"], meta);
    expect(stat.markdown).toContain("overall=succeeded \\| note");
    expect(stat.rows[0]!.detail).toBe("overall=succeeded | note");
  });

  it("表头带 HEAD 与生成时间，翻报告的人不用再问是哪次跑的", () => {
    const stat = buildAcceptanceTable(["PASS | 环境 | ok"], meta);
    expect(stat.markdown).toContain("- HEAD：abc1234");
    expect(stat.markdown).toContain("- 生成时间：2026-12-05 17:00 +0800");
    expect(stat.markdown).toContain("**1/1 PASS**");
  });

  it("没有输出时不编造结论", () => {
    const stat = buildAcceptanceTable(["", "noise"], meta);
    expect(stat.totals).toEqual({ total: 0, passed: 0, failed: 0 });
    expect(stat.markdown).toContain("**0/0 PASS**");
  });
});
