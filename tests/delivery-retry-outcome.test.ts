import { describe, expect, it } from "vitest";
import { describeRetryOutcome } from "../src/renderer/src/lib/delivery-queue";
import type { DeliveryRetrySkipReason } from "../src/shared/schemas/delivery-ipc";

const REASONS: DeliveryRetrySkipReason[] = ["attempts_exhausted", "not_retryable", "plan_changed"];

describe("批量重试的结果描述（SPEC-10 §25.157）", () => {
  it("每个跳过原因都说清下一步，而不是只报数量", () => {
    const line = describeRetryOutcome({
      retried: ["j1", "j2"],
      skipped: [{ jobId: "j3", reason: "attempts_exhausted" }],
    });
    expect(line).toContain("已重新排队 2 条");
    expect(line).toContain("次数已用尽");
    expect(line).toContain("重新生成");
  });

  it("计划已改单独成句：旧任务对不上新内容，重试没有意义", () => {
    const line = describeRetryOutcome({ retried: [], skipped: [{ jobId: "j4", reason: "plan_changed" }] });
    expect(line).toBe("跳过 1 条（计划内容已改：旧任务对应的是上一版内容，需要重新开始交付）");
  });

  it("三种原因同时出现时按字母序稳定输出，且每种都有", () => {
    const line = describeRetryOutcome({
      retried: ["j1"],
      skipped: REASONS.map((reason, index) => ({ jobId: "s" + index, reason })),
    });
    const order = ["attempts_exhausted", "not_retryable", "plan_changed"].map((reason) => line.indexOf(reason === "attempts_exhausted" ? "次数已用尽" : reason === "not_retryable" ? "重跑也不会变" : "计划内容已改"));
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("一条都没动时明说没有可重试的失败", () => {
    expect(describeRetryOutcome({ retried: [], skipped: [] })).toBe("没有可重试的失败任务");
  });
});
