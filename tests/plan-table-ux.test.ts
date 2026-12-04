import { describe, expect, it } from "vitest";
import { PLAN_FILTERS, filterPlans, hiddenSelectionNotice, matchesPlanFilter, planFilterCounts } from "../src/renderer/src/lib/plan-filter";
import { isActivationKey, isRowMoveKey, nextRowIndex } from "../src/renderer/src/lib/plan-keyboard";

const plans = [
  { id: "plan_a", status: "validated" },
  { id: "plan_b", status: "draft" },
  { id: "plan_c", status: "rejected" },
  { id: "plan_d", status: "locked" },
  { id: "plan_e", status: "superseded" },
];

describe("计划表筛选口径", () => {
  it("可交付只认 validated 与 locked，草稿和 rejected 都进待处理", () => {
    expect(filterPlans(plans, "actionable").map((plan) => plan.id)).toEqual(["plan_a", "plan_d"]);
    expect(filterPlans(plans, "blocked").map((plan) => plan.id)).toEqual(["plan_b", "plan_c"]);
  });

  it("锁定与取代是两个不同的问题：锁定的仍可交付，被取代的不再能交付", () => {
    expect(matchesPlanFilter("locked", "actionable")).toBe(true);
    expect(matchesPlanFilter("superseded", "actionable")).toBe(false);
    expect(matchesPlanFilter("superseded", "superseded")).toBe(true);
  });

  it("计数同时给出全部与各分组，分组之和不必等于全部，因为 lock 既在 actionable 也在 locked", () => {
    const counts = planFilterCounts(plans);
    expect(counts.all).toBe(5);
    expect(counts.actionable).toBe(2);
    expect(counts.blocked).toBe(2);
    expect(counts.locked).toBe(1);
    expect(counts.superseded).toBe(1);
  });

  it("未知状态只出现在全部里，不被静默吞掉", () => {
    const odd = [{ id: "plan_x", status: "archived_by_future_version" }];
    expect(filterPlans(odd, "all")).toHaveLength(1);
    expect(filterPlans(odd, "actionable")).toHaveLength(0);
    expect(filterPlans(odd, "blocked")).toHaveLength(0);
  });

  it("选中的计划被筛掉时要提示，否则用户会以为计划丢了", () => {
    const visible = filterPlans(plans, "actionable");
    expect(hiddenSelectionNotice("plan_a", visible, "actionable")).toBeNull();
    expect(hiddenSelectionNotice("plan_c", visible, "actionable")).toContain("不在此筛选结果里");
    expect(hiddenSelectionNotice(null, visible, "actionable")).toBeNull();
    expect(hiddenSelectionNotice("plan_c", visible, "all")).toBeNull();
  });

  it("筛选条自带说明，界面不再写第二份解释", () => {
    for (const entry of PLAN_FILTERS) {
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.hint.length).toBeGreaterThan(0);
    }
  });
});

describe("计划表的键盘导航", () => {
  it("方向键在边界停住并返回 null，交给浏览器默认行为", () => {
    expect(nextRowIndex(0, 3, "ArrowDown")).toBe(1);
    expect(nextRowIndex(2, 3, "ArrowDown")).toBeNull();
    expect(nextRowIndex(0, 3, "ArrowUp")).toBeNull();
    expect(nextRowIndex(2, 3, "ArrowUp")).toBe(1);
  });

  it("Home 与 End 直达首尾，已在端点时返回 null", () => {
    expect(nextRowIndex(1, 3, "Home")).toBe(0);
    expect(nextRowIndex(0, 3, "Home")).toBeNull();
    expect(nextRowIndex(1, 3, "End")).toBe(2);
    expect(nextRowIndex(2, 3, "End")).toBeNull();
  });

  it("空表与越界下标不会抛错", () => {
    expect(nextRowIndex(0, 0, "ArrowDown")).toBeNull();
    expect(nextRowIndex(9, 3, "ArrowDown")).toBe(1);
    expect(nextRowIndex(-1, 3, "ArrowUp")).toBeNull();
  });

  it("Enter 与空格是激活键，方向键不是", () => {
    expect(isActivationKey("Enter")).toBe(true);
    expect(isActivationKey(" ")).toBe(true);
    expect(isActivationKey("ArrowDown")).toBe(false);
    expect(isRowMoveKey("ArrowDown")).toBe(true);
    expect(isRowMoveKey("Tab")).toBe(false);
  });
});
