import { describe, it, expect } from "vitest";
import {
  computeVariantSimilarity,
  findDuplicatePairs,
  type VariantComposition,
} from "../src/main/services/variant-similarity";

function variant(id: string, segments: Array<[string, string, number, number]>): VariantComposition {
  return {
    id,
    segments: segments.map(([candidateId, assetId, startMs, endMs], index) => ({
      candidateId, assetId, startMs, endMs, orderIndex: index,
    })),
  };
}

describe("variant similarity", () => {
  it("flags identical compositions as duplicates", () => {
    const a = variant("a", [["c1", "as1", 0, 20_000], ["c2", "as1", 30_000, 45_000]]);
    const b = variant("b", [["c1", "as1", 0, 20_000], ["c2", "as1", 30_000, 45_000]]);
    const result = computeVariantSimilarity(a, b, 0.65);
    expect(result.duplicate).toBe(true);
    expect(result.score).toBe(1);
    expect(result.reasons).toContain("使用相同候选片段");
  });

  it("does not flag compositions with different content", () => {
    const a = variant("a", [["c1", "as1", 0, 20_000]]);
    const b = variant("b", [["c2", "as1", 60_000, 80_000]]);
    const result = computeVariantSimilarity(a, b, 0.65);
    expect(result.duplicate).toBe(false);
    expect(result.score).toBeLessThan(0.3);
  });

  it("flags reordered variants of the same candidates", () => {
    const a = variant("a", [["c1", "as1", 0, 20_000], ["c2", "as1", 30_000, 45_000]]);
    const b = variant("b", [["c2", "as1", 30_000, 45_000], ["c1", "as1", 0, 20_000]]);
    const result = computeVariantSimilarity(a, b, 0.65);
    expect(result.duplicate).toBe(true);
    expect(result.reasons).toContain("时间段高度重叠");
  });

  it("returns duplicate pairs for a batch", () => {
    const variants = [
      variant("a", [["c1", "as1", 0, 20_000]]),
      variant("b", [["c1", "as1", 0, 20_000]]),
      variant("c", [["c2", "as1", 50_000, 70_000]]),
    ];
    const pairs = findDuplicatePairs(variants, 0.65);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ aId: "a", bId: "b" });
  });
});
