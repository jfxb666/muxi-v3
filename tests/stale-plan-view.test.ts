import { describe, expect, it } from "vitest";
import { stalePlanView } from "../src/renderer/src/lib/delivery-plan-view";

const jobs = [{ editPlanId: "plan_a" }, { editPlanId: "plan_b" }];

describe("失效的「只看某一组」（SPEC-10 §26.145）", () => {
  it("组还在队列里：不算失效", () => {
    expect(stalePlanView({ kind: "plan", planId: "plan_a" }, jobs)).toBeNull();
  });

  it("组已经不在队列里：返回这个视图（界面据此说一句并给清除）", () => {
    expect(stalePlanView({ kind: "plan", planId: "plan_gone" }, jobs)).toEqual({ kind: "plan", planId: "plan_gone" });
  });

  it("档视图没有「失效」概念：档是计数，不是某个具体计划", () => {
    expect(stalePlanView({ kind: "bucket", bucket: "failed" }, [])).toBeNull();
  });

  it("没筛时返回 null（调用方不必再判空）", () => {
    expect(stalePlanView(null, jobs)).toBeNull();
  });

  it("队列为空时，任何组视图都算失效——空列表必须给理由", () => {
    expect(stalePlanView({ kind: "plan", planId: "plan_a" }, [])).toEqual({ kind: "plan", planId: "plan_a" });
  });
});
