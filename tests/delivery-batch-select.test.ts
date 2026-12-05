import { describe, expect, it } from "vitest";
import { batchDeliverableNote, batchDeliverablePlans, type DeliverablePlanLike } from "../src/renderer/src/lib/delivery-batch-select";

function plan(id: string, variantId: string | null, planVersion: number, status: string): DeliverablePlanLike {
  return { id, variantId, planVersion, status };
}

describe("批次级交付的挑选规则", () => {
  it("只留可交付状态，且同一方案只留最高版本", () => {
    const plans = [
      plan("p1", "v1", 1, "validated"),
      plan("p2", "v1", 2, "validated"),
      plan("p3", "v2", 1, "draft"),
      plan("p4", "v2", 2, "locked"),
      plan("p5", "v3", 1, "rejected"),
    ];

    const picked = batchDeliverablePlans(plans);

    expect(picked.map((item) => item.id)).toEqual(["p2", "p4"]);
  });

  it("没有 variantId 时按计划自身归并（不会把两条独立计划压成一条）", () => {
    const plans = [plan("p1", null, 1, "validated"), plan("p2", null, 1, "validated")];

    expect(batchDeliverablePlans(plans).map((item) => item.id).sort()).toEqual(["p1", "p2"]);
  });

  it("全部不可交付时给出空结果（不退回「全都交」）", () => {
    const plans = [plan("p1", "v1", 1, "draft"), plan("p2", "v2", 1, "draft")];

    expect(batchDeliverablePlans(plans)).toEqual([]);
    expect(batchDeliverableNote(plans, [])).toContain("可交付 0 条");
  });

  it("摘要同时说清条数、覆盖方案数与跳过数", () => {
    const all = [plan("p1", "v1", 1, "validated"), plan("p2", "v1", 2, "validated"), plan("p3", "v2", 1, "draft")];

    const note = batchDeliverableNote(all, batchDeliverablePlans(all));

    expect(note).toBe("本批次可交付 1 条（覆盖 1 条方案），跳过 2 条（未校验 / 已被取代 / 旧版本）");
  });
});
