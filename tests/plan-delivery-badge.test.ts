import { describe, expect, it } from "vitest";
import { indexDeliveryCounts, planDeliveryBadge } from "../src/renderer/src/lib/plan-delivery-badge";
import type { PlanDeliveryCountDto } from "../src/shared/schemas/delivery-ipc";

function count(overrides: Partial<PlanDeliveryCountDto> = {}): PlanDeliveryCountDto {
  return {
    planId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    total: 3,
    succeeded: 2,
    failed: 1,
    currentVersion: 2,
    lastStatus: "failed",
    lastAt: "2026-12-05T01:00:00.000Z",
    ...overrides,
  };
}

/**
 * 选版本时最该看的是「这版交过几次、上次成没成」：校验通过但三次全失败的版本，
 * 和一次没交过的版本，风险完全不同。
 */
describe("计划行的交付足迹徽标（SPEC-10 §25.111）", () => {
  it("报次数与上次结局", () => {
    expect(planDeliveryBadge(count())).toEqual({ label: "交过 3 次 · 上次失败", tone: "danger" });
    expect(planDeliveryBadge(count({ lastStatus: "succeeded" }))).toEqual({
      label: "交过 3 次 · 上次成功",
      tone: "mint",
    });
  });

  it("进行中的结局用 warning，不冒充成功或失败", () => {
    expect(planDeliveryBadge(count({ lastStatus: "running" }))?.tone).toBe("warning");
    expect(planDeliveryBadge(count({ lastStatus: "queued" }))?.tone).toBe("warning");
    expect(planDeliveryBadge(count({ lastStatus: "verifying" }))?.tone).toBe("warning");
  });

  it("取消是中性事实，不是失败", () => {
    expect(planDeliveryBadge(count({ lastStatus: "cancelled" }))).toEqual({
      label: "交过 3 次 · 上次取消",
      tone: "neutral",
    });
  });

  it("一次都没交过时不出徽标——满屏「未交付」是噪音", () => {
    expect(planDeliveryBadge(count({ total: 0 }))).toBeNull();
    expect(planDeliveryBadge(null)).toBeNull();
    expect(planDeliveryBadge(undefined)).toBeNull();
  });

  it("结局未知时只报次数，不猜结局", () => {
    expect(planDeliveryBadge(count({ lastStatus: null }))).toEqual({
      label: "交过 3 次",
      tone: "neutral",
    });
    expect(planDeliveryBadge(count({ lastStatus: "weird" }))).toEqual({
      label: "交过 3 次",
      tone: "neutral",
    });
  });

  it("按 planId 建索引，坏行丢弃", () => {
    const index = indexDeliveryCounts([
      count({ planId: "plan_a" }),
      count({ planId: "plan_b", total: 1 }),
      { ...count(), planId: "" },
    ]);
    expect(index.size).toBe(2);
    expect(index.get("plan_b")?.total).toBe(1);
    expect(indexDeliveryCounts(null).size).toBe(0);
  });
});
