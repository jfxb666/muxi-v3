import { describe, expect, it } from "vitest";
import type { EditPlanViewDto } from "../src/shared/schemas/delivery-ipc";
import { describePlanDelta, planChainDeltas, specShape } from "../src/renderer/src/lib/plan-chain-delta";

/** 只造列表用得到的字段：spec 里放 segments，sha 单独给，便于构造「同形状不同内容」。 */
function plan(overrides: Partial<EditPlanViewDto> & { segments?: number[] } = {}): EditPlanViewDto {
  const durations = overrides.segments ?? [30_000, 30_000, 30_000];
  return {
    id: overrides.id ?? "plan_a",
    projectId: "p1",
    // `??` 会把显式传入的 null 兜回默认值——这里必须区分「没传」与「传了 null」。
    batchId: "batchId" in overrides ? (overrides.batchId ?? null) : "b1",
    variantId: "variantId" in overrides ? (overrides.variantId ?? null) : "v1",
    schemaVersion: 1,
    planVersion: overrides.planVersion ?? 1,
    specSha256: overrides.specSha256 ?? "a".repeat(64),
    expectedDurationMs: 90_000,
    status: overrides.status ?? "validated",
    envelope: {},
    spec: {
      segments: durations.map((duration: number, index: number) => ({
        index,
        srcInMs: index * 30_000,
        srcOutMs: index * 30_000 + duration,
      })),
    },
    checks: [],
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lockedAt: null,
    supersedesPlanId: overrides.supersedesPlanId ?? null,
    isHead: overrides.isHead ?? true,
  };
}

describe("列表里的链内差异摘要（SPEC-10 §25.100）", () => {
  it("specShape 数段并累加时长；缺 segments 时三项都是 null", () => {
    expect(specShape(plan({ segments: [1000, 2000] }).spec)).toEqual({
      segmentCount: 2,
      totalMs: 3000,
      durationText: "3 秒",
    });
    expect(specShape({})).toEqual({ segmentCount: null, totalMs: null, durationText: null });
  });

  it("没有上一版时写「首版」", () => {
    expect(describePlanDelta(null, plan())).toBe("首版");
  });

  it("sha 相同就写「与上一版完全相同」，不再比较形状", () => {
    const prev = plan({ segments: [30_000] });
    const next = plan({ segments: [55_000] }); // 形状不同但 sha 相同：sha 优先
    expect(describePlanDelta(prev, next)).toBe("与上一版完全相同");
  });

  it("段数变化时报「片段 3 → 4」", () => {
    const prev = plan({ specSha256: "1".repeat(64), segments: [30_000, 30_000, 30_000] });
    const next = plan({ specSha256: "2".repeat(64), segments: [30_000, 30_000, 30_000, 30_000] });
    expect(describePlanDelta(prev, next)).toContain("片段 3 → 4");
  });

  it("只改时长时报「总时长 90 秒 → 120 秒」", () => {
    const prev = plan({ specSha256: "1".repeat(64), segments: [30_000, 30_000, 30_000] });
    const next = plan({ specSha256: "2".repeat(64), segments: [40_000, 40_000, 40_000] });
    expect(describePlanDelta(prev, next)).toBe("总时长 90 秒 → 120 秒");
  });

  it("段数与时长都没变但 sha 变了，写「片段内容有调整」而不是编一个原因", () => {
    const prev = plan({ specSha256: "1".repeat(64), segments: [30_000, 30_000] });
    const next = plan({ specSha256: "2".repeat(64), segments: [30_000, 30_000] });
    expect(describePlanDelta(prev, next)).toBe("片段内容有调整");
  });

  it("按方案分链、按版本排序：每个版本对比它自己的前驱", () => {
    const v1 = plan({ id: "plan_1", planVersion: 1, specSha256: "1".repeat(64) });
    const v2 = plan({ id: "plan_2", planVersion: 2, specSha256: "2".repeat(64), segments: [30_000] });
    const v3 = plan({ id: "plan_3", planVersion: 3, specSha256: "3".repeat(64), segments: [30_000, 30_000] });

    const deltas = planChainDeltas([v2, v3, v1]);
    expect(deltas.get(v1.id)).toBe("首版");
    expect(deltas.get(v2.id)).toContain("片段 3 → 1");
    expect(deltas.get(v3.id)).toContain("片段 1 → 2");
  });

  it("不同方案的版本互为陌生人：不会拿别条链的版本当前驱", () => {
    const a = plan({ id: "plan_a", variantId: "v1", planVersion: 5, specSha256: "1".repeat(64) });
    const b = plan({ id: "plan_b", variantId: "v2", planVersion: 1, specSha256: "2".repeat(64) });

    const deltas = planChainDeltas([a, b]);
    expect(deltas.get(a.id)).toBe("首版");
    expect(deltas.get(b.id)).toBe("首版");
  });

  it("没有方案也没有批次的计划自成一链", () => {
    const lo = plan({ id: "plan_lo", variantId: null, batchId: null, planVersion: 1 });
    const hi = plan({
      id: "plan_hi",
      variantId: null,
      batchId: null,
      planVersion: 2,
      specSha256: "9".repeat(64),
    });

    const deltas = planChainDeltas([lo, hi]);
    expect(deltas.get(lo.id)).toBe("首版");
    expect(deltas.get(hi.id)).toBe("首版");
  });
});
