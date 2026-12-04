import { describe, expect, it } from "vitest";

import type { EditPlanViewDto, PlanDeliveryCountDto } from "../src/shared/schemas/delivery-ipc";
import {
  allDeliverable,
  impactLine,
  selectionImpact,
  selectionState,
  toggleAll,
  togglePlan,
} from "../src/renderer/src/lib/plan-selection";

function plan(id: string, status: string): EditPlanViewDto {
  return { id, status, planVersion: 1, isHead: true, checks: [] } as unknown as EditPlanViewDto;
}

function record(total: number, failed: number, lastStatus: string | null): PlanDeliveryCountDto {
  return { total, failed, lastStatus, lastAt: total === 0 ? null : "2026-12-05T00:00:00.000Z" } as PlanDeliveryCountDto;
}

describe("计划选择集与影响预检", () => {
  it("togglePlan 加入与移除，保持顺序", () => {
    expect(togglePlan([], "plan_a")).toEqual(["plan_a"]);
    expect(togglePlan(["plan_a"], "plan_b")).toEqual(["plan_a", "plan_b"]);
    expect(togglePlan(["plan_a", "plan_b"], "plan_a")).toEqual(["plan_b"]);
  });

  it("toggleAll 只作用于可见集合：看不见的行不会被选中", () => {
    const selected = ["plan_hidden"];
    const next = toggleAll(selected, ["plan_a", "plan_b"]);
    expect(next).toEqual(["plan_hidden", "plan_a", "plan_b"]);
    // 再点一次清掉可见的，隐藏的那条必须留下。
    expect(toggleAll(next, ["plan_a", "plan_b"])).toEqual(["plan_hidden"]);
  });

  it("toggleAll 在可见集合为空时不改变选择", () => {
    expect(toggleAll(["plan_a"], [])).toEqual(["plan_a"]);
  });

  it("selectionState 区分 none/some/all", () => {
    expect(selectionState([], ["a", "b"])).toBe("none");
    expect(selectionState(["a"], ["a", "b"])).toBe("some");
    expect(selectionState(["a", "b"], ["a", "b"])).toBe("all");
    expect(selectionState(["a"], [])).toBe("none");
  });

  it("影响预检按状态分档：可交付/待校验/被拒", () => {
    const impact = selectionImpact(
      [plan("a", "validated"), plan("b", "locked"), plan("c", "draft"), plan("d", "rejected")],
      null,
    );
    expect(impact.total).toBe(4);
    expect(impact.deliverable).toBe(2);
    expect(impact.needsValidation).toBe(1);
    expect(impact.blocked).toBe(1);
    expect(impact.neverDelivered).toBe(4);
  });

  it("失败计数只在有交付记录时生效，且区分还可重试", () => {
    const counts = new Map([
      ["a", record(3, 2, "failed")],
      ["b", record(2, 2, "succeeded")],
      ["c", record(0, 0, null)],
    ]);
    const impact = selectionImpact([plan("a", "validated"), plan("b", "validated"), plan("c", "draft")], counts);
    expect(impact.withFailures).toBe(2);
    // b 最近一次成功 → 不算「还有重试空间」。
    expect(impact.retryableFailures).toBe(1);
    expect(impact.neverDelivered).toBe(1);
  });

  it("影响行按严重程度给结论，空选择返回 null", () => {
    expect(impactLine(selectionImpact([], null))).toBeNull();
    const line = impactLine(selectionImpact([plan("a", "rejected"), plan("b", "draft")], null));
    expect(line).toContain("已选 2 条");
    expect(line).toContain("被拒 1");
    expect(line).toContain("待校验 1");
  });

  it("allDeliverable 只有全部具备前提才为真", () => {
    expect(allDeliverable(selectionImpact([plan("a", "validated")], null))).toBe(true);
    expect(allDeliverable(selectionImpact([plan("a", "validated"), plan("b", "draft")], null))).toBe(false);
    expect(allDeliverable(selectionImpact([], null))).toBe(false);
  });
});
