import { describe, expect, it } from "vitest";
import {
  PLAN_FILTERS,
  filterPlans,
  matchesPlanFilter,
  needsCurrentVersionDelivery,
  planFilterCounts,
  type DeliveryFacts,
} from "../src/renderer/src/lib/plan-filter";

interface Plan {
  id: string;
  status: string;
}

const PLANS: Plan[] = [
  { id: "a", status: "validated" },
  { id: "b", status: "draft" },
  { id: "c", status: "locked" },
  { id: "d", status: "superseded" },
];

const FACTS: Record<string, DeliveryFacts | undefined> = {
  a: { total: 3, currentVersion: 0 },
  b: { total: 0, currentVersion: 0 },
  c: { total: 2, currentVersion: 1 },
};

const factsOf = (plan: Plan): DeliveryFacts | null | undefined => FACTS[plan.id];

describe("needsCurrentVersionDelivery（§25.131）", () => {
  it("从没交付过不是待办（那是冷启动，不是欠账）", () => {
    expect(needsCurrentVersionDelivery(undefined)).toBe(false);
    expect(needsCurrentVersionDelivery(null)).toBe(false);
    expect(needsCurrentVersionDelivery({ total: 0, currentVersion: 0 })).toBe(false);
  });

  it("当前版本交付过就不是待办", () => {
    expect(needsCurrentVersionDelivery({ total: 2, currentVersion: 1 })).toBe(false);
    expect(needsCurrentVersionDelivery({ total: 2, currentVersion: 2 })).toBe(false);
  });

  it("交付过但一次都不是当前内容，才是待办", () => {
    expect(needsCurrentVersionDelivery({ total: 3, currentVersion: 0 })).toBe(true);
  });
});

describe("unverified 筛选口径（§25.131）", () => {
  it("只筛出「交付过但都不是当前内容」的那些", () => {
    expect(filterPlans(PLANS, "unverified", factsOf).map((p) => p.id)).toEqual(["a"]);
  });

  it("不给交付事实时一条都不匹配（宁可空，不可错）", () => {
    expect(filterPlans(PLANS, "unverified")).toEqual([]);
    expect(matchesPlanFilter("validated", "unverified")).toBe(false);
  });

  it("计数与其他口径互不干扰", () => {
    const counts = planFilterCounts(PLANS, factsOf);
    expect(counts.all).toBe(4);
    expect(counts.unverified).toBe(1);
    expect(counts.actionable).toBe(2);
    expect(counts.superseded).toBe(1);
  });

  it("筛选条上能看见这个口径", () => {
    const entry = PLAN_FILTERS.find((item) => item.id === "unverified");
    expect(entry?.label).toBe("未验当前版");
    expect(entry?.hint).toContain("一次都不是");
  });
});
