import { describe, expect, it } from "vitest";
import { planBench, policyBench, policyBenchText } from "../src/shared/policy-bench";

const segment = (srcInMs: number, srcOutMs: number) => ({ srcInMs, srcOutMs });

describe("待定口径的实测", () => {
  it("片尾占比按主轨算，模板缺口只在模板更短时才有", () => {
    const bench = planBench({
      segments: [segment(0, 30_000), segment(60_000, 90_000)],
      outro: { durationMs: 3_000 },
      template: { durationMs: 20_000 },
    });
    expect(bench.mainMs).toBe(60_000);
    expect(bench.outroMs).toBe(3_000);
    expect(bench.outroRatio).toBeCloseTo(0.05, 5);
    expect(bench.templateGapMs).toBe(40_000);
  });

  it("模板更长时不算缺口（不循环也不缺画面）", () => {
    expect(planBench({ segments: [segment(0, 10_000)], template: { durationMs: 12_000 } }).templateGapMs).toBe(0);
  });

  it("没有片尾/模板/时间码乱七八糟时一律按 0", () => {
    const bench = planBench({ segments: [{ srcInMs: "x", srcOutMs: null }], outro: null, template: null });
    expect(bench).toEqual({ mainMs: 0, outroMs: 0, outroRatio: 0, templateGapMs: 0 });
  });

  it("汇总只算主轨有长度的方案", () => {
    const bench = policyBench([
      { segments: [segment(0, 20_000)], outro: { durationMs: 2_000 } },
      { segments: [segment(0, 40_000)], outro: { durationMs: 4_000 }, template: { durationMs: 10_000 } },
      { segments: [], outro: { durationMs: 5_000 } },
    ]);
    expect(bench).toMatchObject({ plans: 3, withOutro: 2, outroMs: 6_000, outroOnMainMs: 60_000, templateShort: 1, templateGapMs: 30_000 });
  });

  it("一句话说清两条口径的代价", () => {
    const text = policyBenchText(policyBench([
      { segments: [segment(0, 60_000)], outro: { durationMs: 6_000 } },
      { segments: [segment(0, 100_000)], template: { durationMs: 40_000 } },
    ]));
    expect(text).toContain("带片尾 1/2 条");
    expect(text).toContain("主轨的 10%");
    expect(text).toContain("循环与否就差这么多");
  });

  it("没有计划、或都没有片尾与模板时各自给话", () => {
    expect(policyBenchText(policyBench([]))).toBeNull();
    expect(policyBenchText(policyBench([{ segments: [segment(0, 5_000)] }]))).toContain("暂时不影响结果");
  });
});
