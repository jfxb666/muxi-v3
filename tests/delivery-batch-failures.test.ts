import { describe, expect, it } from "vitest";
import { batchFailureItems, failureScopeText } from "../src/renderer/src/lib/delivery-batch-failures";

const PLANS = [
  { id: "plan_a", planVersion: 3 },
  { id: "plan_b", planVersion: 1 },
];

describe("批量交付失败清单（§26.28）", () => {
  it("逐条给出：版本、错误码、服务端原文、下一步动作", () => {
    const items = batchFailureItems(
      {
        failed: [
          { editPlanId: "plan_a", code: "preflight_failed", message: "草稿库没有 5.9.x 模板" },
          { editPlanId: "plan_b", code: "budget_exceeded", message: "总时长 95s 超出上限 60s" },
        ],
      },
      PLANS
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      editPlanId: "plan_a",
      planVersion: 3,
      code: "preflight_failed",
      message: "草稿库没有 5.9.x 模板",
      action: "先处理预检列出的环境项",
    });
    expect(items[1]?.planVersion).toBe(1);
    expect(items[1]?.action).toContain("预算");
  });

  it("计划已不在列表里（被删/换了库）：版本写 null，不猜", () => {
    const items = batchFailureItems(
      { failed: [{ editPlanId: "plan_gone", code: "plan_not_found", message: "计划不存在" }] },
      PLANS
    );
    expect(items[0]?.planVersion).toBeNull();
    expect(items[0]?.action).toBe("计划已不存在");
  });

  it("未知错误码不编动作，只说去看错误信息；消息一律保留原文", () => {
    const items = batchFailureItems(
      { failed: [{ editPlanId: "plan_a", code: "weird_code", message: "内部细节：x=1" }] },
      PLANS
    );
    expect(items[0]?.action).toBe("查看错误信息");
    expect(items[0]?.message).toBe("内部细节：x=1");
  });

  it("没有失败时不产出条目", () => {
    expect(batchFailureItems({ failed: [] }, PLANS)).toEqual([]);
  });

  it("环境码打中多条 → 说「先修环境」；只打中一条 → 退回「先看这一条」", () => {
    const multi = batchFailureItems(
      {
        failed: [
          { editPlanId: "plan_a", code: "preflight_failed", message: "m" },
          { editPlanId: "plan_b", code: "preflight_failed", message: "m" },
        ],
      },
      PLANS
    );
    expect(multi[0]?.shared).toBe(true);
    expect(multi[0]?.scope).toBe("environment");
    expect(failureScopeText(multi[0]!)).toContain("先修环境");

    const single = batchFailureItems(
      { failed: [{ editPlanId: "plan_a", code: "preflight_failed", message: "m" }] },
      PLANS
    );
    expect(failureScopeText(single[0]!)).toContain("先看这条的预检");
  });

  it("内容码即使多条同时出现，也只是「各自坏各自的」", () => {
    const items = batchFailureItems(
      {
        failed: [
          { editPlanId: "plan_a", code: "budget_exceeded", message: "超出" },
          { editPlanId: "plan_b", code: "budget_exceeded", message: "超出" },
        ],
      },
      PLANS
    );
    expect(items[0]?.scope).toBe("this-plan");
    expect(failureScopeText(items[0]!)).toContain("逐条看");
  });
});
