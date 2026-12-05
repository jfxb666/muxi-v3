import { describe, expect, it } from "vitest";
import { snapSummary } from "../src/renderer/src/lib/delivery-snap-view";
import type { SnapEditPlanResultDto } from "../src/shared/schemas/delivery-ipc";

/**
 * 吸附建议的措辞（SPEC §26.7）。
 *
 * 重点是「不吸的那几处」不能消失：只说可挪几处，会让人以为其余的都没问题。
 */

function result(overrides: Partial<SnapEditPlanResultDto> = {}): SnapEditPlanResultDto {
  return {
    editPlanId: "plan_01h455vb4pex5vsknk84ac3wuj",
    spec: {},
    changes: [],
    skipped: [],
    expectedDurationMs: 120_000,
    probedAssets: 2,
    ...overrides,
  };
}

describe("吸附建议文案", () => {
  it("什么都吸不动：说清「不是失败，是没地方可吸」", () => {
    const line = snapSummary(result());
    expect(line).toContain("2 个素材");
    expect(line).toContain("没有能吸附的切点");
  });

  it("可挪且时长不变：只报处数与最大位移", () => {
    const line = snapSummary(
      result({
        changes: [
          { segmentIndex: 0, edge: "out", fromMs: 30_000, toMs: 29_950, deltaMs: -50, silence: { startMs: 29_400, endMs: 29_990 } },
          { segmentIndex: 1, edge: "in", fromMs: 40_000, toMs: 40_080, deltaMs: 80, silence: { startMs: 40_010, endMs: 40_500 } },
        ],
        expectedDurationMs: 120_000,
      }),
      { previousDurationMs: 120_000 }
    );
    expect(line).toContain("2 处切点");
    expect(line).toContain("最大 80ms");
    expect(line).toContain("总时长不变");
    expect(line).toContain("未改动计划");
  });

  it("时长变了：明说变长还是变短", () => {
    const shorter = snapSummary(
      result({
        changes: [{ segmentIndex: 0, edge: "out", fromMs: 30_000, toMs: 29_900, deltaMs: -100, silence: { startMs: 29_000, endMs: 29_950 } }],
        expectedDurationMs: 119_900,
      }),
      { previousDurationMs: 120_000 }
    );
    expect(shorter).toContain("变短 100ms");
  });

  it("有不吸的：按原因归并计数，不逐条刷屏", () => {
    const line = snapSummary(
      result({
        changes: [{ segmentIndex: 0, edge: "out", fromMs: 30_000, toMs: 29_950, deltaMs: -50, silence: { startMs: 29_400, endMs: 29_990 } }],
        skipped: [
          { segmentIndex: 1, edge: "in", reason: "吸附后该段会短于最短时长" },
          { segmentIndex: 2, edge: "in", reason: "吸附后该段会短于最短时长" },
          { segmentIndex: 3, edge: "out", reason: "该素材没有静音区间数据" },
        ],
      })
    );
    expect(line).toContain("会短于下限 2 处");
    expect(line).toContain("该素材没有静音区间数据 1 处");
  });

  it("只有不吸的：不说「可挪」，只说为什么没吸", () => {
    const line = snapSummary(
      result({ skipped: [{ segmentIndex: 0, edge: "in", reason: "吸附后该段会短于最短时长" }] })
    );
    expect(line).not.toContain("可把");
    expect(line).toContain("1 处想吸但没吸");
    expect(line).toContain("会短于下限");
  });
});
