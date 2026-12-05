import { describe, expect, it } from "vitest";
import { chainJump, chainJumpLabel, planRowSelector, scrollPlanIntoView } from "../src/renderer/src/lib/delivery-chain-jump";

const PLAN_A = { id: "plan_a" };
const PLAN_B = { id: "plan_b" };

describe("交付史跳转（SPEC-10 §25.143）", () => {
  it("这一版还在列表里就能跳", () => {
    expect(chainJump({ planId: "plan_a" }, [PLAN_A, PLAN_B])).toEqual({ planId: "plan_a", inList: true });
  });

  it("被筛选或分页挡在外面时明说不能跳，而不是给个点不动的按钮", () => {
    const jump = chainJump({ planId: "plan_c" }, [PLAN_A]);
    expect(jump.inList).toBe(false);
    expect(chainJumpLabel(3, jump)).toBe("v3 不在当前列表");
  });

  it("能跳时文案指出是哪一版", () => {
    expect(chainJumpLabel(2, { planId: "plan_b", inList: true })).toBe("查看 v2");
  });

  it("选择器与面板里的 data-testid 保持一致", () => {
    expect(planRowSelector("plan_x")).toBe('[data-testid="plan-row-plan_x"]');
  });

  it("找到行会滚动并聚焦", () => {
    const calls: string[] = [];
    const found = scrollPlanIntoView("plan_a", {
      querySelector: (selector) => {
        calls.push(selector);
        return {
          scrollIntoView: (options) => calls.push(`scroll:${JSON.stringify(options)}`),
          focus: () => calls.push("focus"),
        };
      },
    });
    expect(found).toBe(true);
    expect(calls[0]).toBe('[data-testid="plan-row-plan_a"]');
    expect(calls).toContain('scroll:{"block":"center"}');
    expect(calls).toContain("focus");
  });

  it("行不存在时返回 false，由调用方决定怎么提示", () => {
    expect(scrollPlanIntoView("plan_a", { querySelector: () => null })).toBe(false);
  });

  it("行存在但没有 scrollIntoView/focus（jsdom）也不抛错", () => {
    expect(scrollPlanIntoView("plan_a", { querySelector: () => ({}) })).toBe(true);
  });
});
