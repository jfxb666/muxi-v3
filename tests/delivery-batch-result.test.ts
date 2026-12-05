import { describe, expect, it } from "vitest";
import { summarizeBatchStart } from "../src/renderer/src/lib/delivery-batch-result";

describe("批量交付的逐条结论（SPEC-10 §25.156）", () => {
  it("全成功只说排队条数，不补废话", () => {
    const summary = summarizeBatchStart({ started: [{ editPlanId: "a", jobIds: ["j1"] }], failed: [] });
    expect(summary.tone).toBe("mint");
    expect(summary.line).toBe("已为 1 条计划排队交付");
    expect(summary.groups).toHaveLength(0);
  });

  it("局部成功按原因归组，动作来自错误码体系", () => {
    const summary = summarizeBatchStart({
      started: [{ editPlanId: "a", jobIds: ["j1"] }],
      failed: [
        { editPlanId: "b", code: "preflight_failed", message: "x" },
        { editPlanId: "c", code: "preflight_failed", message: "y" },
        { editPlanId: "d", code: "budget_exceeded", message: "z" },
      ],
    });
    expect(summary.tone).toBe("warning");
    expect(summary.line).toBe("1 条已排队 · 3 条没起来（2 条先处理预检列出的环境项、1 条超出批次时长预算，回去调片段）");
    expect(summary.groups[0]).toMatchObject({ code: "preflight_failed", count: 2, planIds: ["b", "c"] });
  });

  it("一条都没起来时只给第一条动作，不堆一串", () => {
    const summary = summarizeBatchStart({
      started: [],
      failed: [{ editPlanId: "b", code: "preflight_failed", message: "x" }],
    });
    expect(summary.tone).toBe("danger");
    expect(summary.line).toBe("1 条都没起来：先处理预检列出的环境项");
  });

  it("未知错误码不编动作，退回「查看错误信息」", () => {
    const summary = summarizeBatchStart({
      started: [],
      failed: [{ editPlanId: "b", code: "wat", message: "x" }],
    });
    expect(summary.groups[0]!.action).toBe("查看错误信息");
  });
});
