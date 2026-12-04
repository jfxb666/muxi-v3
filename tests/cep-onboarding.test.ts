import { describe, expect, it } from "vitest";
import { onboardingComplete, onboardingSteps } from "../src/renderer/src/lib/delivery-onboarding";

const empty = { planCount: 0, selectedPlanId: null, planStatus: null, overall: null };

describe("首次使用的三步引导", () => {
  it("没有任何计划时指向「生成 CEP」，且只有一步是 current", () => {
    const steps = onboardingSteps(empty);
    expect(steps[0]!.current).toBe(true);
    expect(steps[0]!.detail).toContain("生成");
    expect(steps.filter((step) => step.current)).toHaveLength(1);
    expect(onboardingComplete(steps)).toBe(false);
  });

  it("有计划但没选中时，提示去计划表里选一版", () => {
    const steps = onboardingSteps({ planCount: 3, selectedPlanId: null, planStatus: null, overall: null });
    expect(steps[0]!.done).toBe(false);
    expect(steps[0]!.detail).toContain("选一版");
  });

  it("选中已校验的计划后，下一步变成开始交付", () => {
    const steps = onboardingSteps({ planCount: 1, selectedPlanId: "plan_x", planStatus: "validated", overall: null });
    expect(steps[0]!.done).toBe(true);
    expect(steps[1]!.done).toBe(true);
    expect(steps[2]!.current).toBe(true);
  });

  it("计划被拒时引导说清为什么拦在这里，而不是只说去校验", () => {
    const steps = onboardingSteps({ planCount: 1, selectedPlanId: "plan_x", planStatus: "rejected", overall: null });
    expect(steps[1]!.done).toBe(false);
    expect(steps[1]!.detail).toContain("校验未通过");
  });

  it("已提交过交付（哪怕失败）就算走完最后一步——引导不该在失败后重复教怎么开始", () => {
    const steps = onboardingSteps({ planCount: 1, selectedPlanId: "plan_x", planStatus: "locked", overall: "failed" });
    expect(steps[2]!.done).toBe(true);
    expect(onboardingComplete(steps)).toBe(true);
  });

  it("locked 与 validated 等价：锁定只是内容不可改，不代表不能交付", () => {
    const validated = onboardingSteps({ planCount: 1, selectedPlanId: "p", planStatus: "validated", overall: null });
    const locked = onboardingSteps({ planCount: 1, selectedPlanId: "p", planStatus: "locked", overall: null });
    expect(locked.map((step) => step.done)).toEqual(validated.map((step) => step.done));
  });
});
