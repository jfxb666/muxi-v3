import { describe, expect, it } from "vitest";
import {
  computeActualCost,
  estimateCostRange,
  estimateRequestTokens,
  estimateTokensFromChars,
} from "../src/main/ai/cost-estimate";

describe("API cost estimation", () => {
  it("estimates tokens monotonically from prompt size and candidate count", () => {
    expect(estimateTokensFromChars(0)).toBe(1);
    expect(estimateTokensFromChars(3000)).toBe(1000);
    const small = estimateRequestTokens(600, 3);
    const large = estimateRequestTokens(6000, 10);
    expect(large.inputTokens).toBeGreaterThan(small.inputTokens);
    expect(large.outputTokens).toBeGreaterThan(small.outputTokens);
  });

  it("returns null cost when no prices are configured", () => {
    const tokens = { inputTokens: 1000, outputTokens: 500 };
    expect(estimateCostRange(tokens, { inputPricePerMillion: null, outputPricePerMillion: null })).toBeNull();
  });

  it("computes a cost range from per-million prices", () => {
    const range = estimateCostRange(
      { inputTokens: 1_000_000, outputTokens: 1_000_000 },
      { inputPricePerMillion: 2, outputPricePerMillion: 8 }
    );
    expect(range).not.toBeNull();
    expect(range!.minUsd).toBeCloseTo(7, 4);
    expect(range!.maxUsd).toBeCloseTo(13, 4);
    expect(range!.missingPrices).toEqual([]);
  });

  it("reports missing prices instead of pretending they are zero-cost known", () => {
    const range = estimateCostRange(
      { inputTokens: 1_000_000, outputTokens: 1_000_000 },
      { inputPricePerMillion: 2, outputPricePerMillion: null }
    );
    expect(range!.missingPrices).toContain("输出单价未设置");
    expect(range!.maxUsd).toBeCloseTo(2.6, 4);
  });

  it("computes actual cost from recorded token usage", () => {
    expect(computeActualCost(1_000_000, 500_000, { inputPricePerMillion: 2, outputPricePerMillion: 8 })).toBeCloseTo(6, 6);
    expect(computeActualCost(null, null, { inputPricePerMillion: 2, outputPricePerMillion: 8 })).toBeNull();
    expect(computeActualCost(1000, 500, { inputPricePerMillion: null, outputPricePerMillion: null })).toBeNull();
  });
});
