import { describe, expect, it } from "vitest";
import {
  describeQualityGate,
  evaluateQualityGate,
  evidenceStrength,
  normalizeQualityThreshold,
  qualityGateNextStep,
  QUALITY_GATE_RULES,
} from "../src/main/services/planning-quality-gate";
import type { QualityBaseline } from "../src/main/services/planning-quality-service";

function baselineOf(averages: Partial<QualityBaseline["averages"]>, variantCount = 2): Pick<QualityBaseline, "variantCount" | "averages"> {
  return {
    variantCount,
    averages: {
      hookEvidence: 1,
      endingSuspense: 0,
      maxSimilarity: 0,
      densityPerMinute: 1,
      ...averages,
    },
  };
}

describe("SPEC-05 quality gate", () => {
  it("normalizes unknown or dirty thresholds to the default medium level", () => {
    expect(normalizeQualityThreshold("HIGH")).toBe("high");
    expect(normalizeQualityThreshold(" medium ")).toBe("medium");
    expect(normalizeQualityThreshold("")).toBe("medium");
    expect(normalizeQualityThreshold(null)).toBe("medium");
    expect(normalizeQualityThreshold("brutal")).toBe("medium");
  });

  it("passes a low-threshold batch when only evidence and rough diversity hold", () => {
    const gate = evaluateQualityGate(baselineOf({ endingSuspense: 0, maxSimilarity: 0.85 }), "low");
    expect(gate.threshold).toBe("low");
    expect(gate.passed).toBe(true);
    expect(gate.failures).toEqual([]);
  });

  it("fails medium when the batch ends without suspense and the project does track suspense", () => {
    const gate = evaluateQualityGate(baselineOf({ endingSuspense: 0, maxSimilarity: 0.4 }), "medium", { suspenseTracking: true });
    expect(gate.passed).toBe(false);
    expect(gate.failures.map((failure) => failure.metric)).toEqual(["endingSuspense"]);
    expect(gate.failures[0].message).toMatch(/留悬念的结尾/);
  });

  it("skips the suspense rule instead of failing when the project has no suspense threads", () => {
    const gate = evaluateQualityGate(baselineOf({ endingSuspense: 0, maxSimilarity: 0.4 }), "high", { suspenseTracking: false });
    // 没有悬念剧情线的项目无论怎么策划都满足不了这条，判失败只会制造无从修复的红灯。
    expect(gate.passed).toBe(true);
    expect(gate.skipped).toEqual([{ metric: "endingSuspense", reason: expect.stringContaining("还没有已确认的悬念剧情线") }]);
    expect(describeQualityGate(gate)).toMatch(/未评估：结尾悬念/);
  });

  it("fails high when the batch is too self-similar even with suspense endings", () => {
    const gate = evaluateQualityGate(baselineOf({ endingSuspense: 1, maxSimilarity: 0.62 }), "high", { suspenseTracking: true });
    expect(gate.passed).toBe(false);
    expect(gate.failures.map((failure) => failure.metric)).toEqual(["maxSimilarity"]);
    expect(gate.failures[0].required).toBe(QUALITY_GATE_RULES.high.maxAverageSimilarity);
    expect(qualityGateNextStep(gate)).toMatch(/补充更多不同素材/);
  });

  it("refuses to declare an empty batch as passing", () => {
    const gate = evaluateQualityGate(baselineOf({ hookEvidence: 0 }, 0), "low");
    expect(gate.passed).toBe(false);
    expect(gate.failures[0].metric).toBe("coverage");
    expect(qualityGateNextStep(gate)).toMatch(/剧情线/);
  });

  it("rejects a batch whose opening lacks traceable evidence at every level", () => {
    for (const level of ["low", "medium", "high"] as const) {
      const gate = evaluateQualityGate(baselineOf({ hookEvidence: 0.99 }), level, { suspenseTracking: false });
      expect(gate.failures.some((failure) => failure.metric === "hookEvidence")).toBe(true);
    }
  });

  it("ranks evidence strength from human-verified down to inferred", () => {
    expect(evidenceStrength("human_verified")).toBe(1);
    expect(evidenceStrength("verified")).toBeGreaterThan(evidenceStrength("scene_supported"));
    expect(evidenceStrength("scene_supported")).toBeGreaterThan(evidenceStrength("transcript_supported"));
    expect(evidenceStrength("visual_supported")).toBeGreaterThan(evidenceStrength("manual"));
    expect(evidenceStrength("inferred")).toBe(0);
    expect(evidenceStrength("")).toBe(0);
    expect(evidenceStrength(null)).toBe(0);
  });

  it("summarizes pass and fail states in one user-facing sentence", () => {
    const passed = evaluateQualityGate(baselineOf({ endingSuspense: 1, maxSimilarity: 0.2 }), "medium", { suspenseTracking: true });
    expect(describeQualityGate(passed)).toBe("质量门槛 medium 已达标（证据覆盖 100% · 悬念结尾 100% · 同批相似度 0.20）");
    expect(qualityGateNextStep(passed)).toBeNull();

    const failed = evaluateQualityGate(baselineOf({ endingSuspense: 0, maxSimilarity: 0.2 }), "medium", { suspenseTracking: true });
    expect(describeQualityGate(failed)).toMatch(/^质量门槛 medium 未达标：/);
    expect(qualityGateNextStep(failed)).toMatch(/悬念类剧情线/);
  });
});
