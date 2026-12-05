import { describe, expect, it } from "vitest";
import { summarizeProjectDelivery } from "../src/renderer/src/lib/delivery-project-summary";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

function job(over: Partial<DeliveryJobViewDto>): DeliveryJobViewDto {
  return {
    id: Math.random().toString(36).slice(2),
    projectId: "p1",
    editPlanId: "plan_a",
    target: "mp4",
    status: "succeeded",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: "k",
    specSha256: "s",
    profileVersion: 1,
    renderJobId: null,
    draftExportId: null,
    checks: [],
    facts: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    progress: null,
    timings: null,
    heartbeatAt: null,
    planVersion: 1,
    planIsHead: true,
    ...over,
  };
}

describe("项目级交付摘要（SPEC-10 §25.150）", () => {
  it("没有任务时说清楚，而不是显示 0 条", () => {
    const summary = summarizeProjectDelivery([]);
    expect(summary.line).toBe("还没有交付任务");
    expect(summary.tone).toBe("neutral");
  });

  it("在跑与成功分开数，措辞带数量", () => {
    const summary = summarizeProjectDelivery([job({ status: "running" }), job({ status: "queued" }), job({ status: "succeeded" })]);
    expect(summary.running).toBe(2);
    expect(summary.succeeded).toBe(1);
    expect(summary.line).toBe("3 条交付 · 2 条在跑 · 1 条成功");
  });

  it("只有「可重试且还有次数」才算可重试", () => {
    const summary = summarizeProjectDelivery([
      job({ status: "failed", attempt: 1, error: { code: "ffmpeg_exit", message: "x", retryable: true } }),
      job({ status: "failed", attempt: 3, error: { code: "ffmpeg_exit", message: "x", retryable: true } }),
      job({ status: "failed", attempt: 1, error: { code: "disk_full", message: "x", retryable: false } }),
      job({ status: "cancelled", attempt: 1, error: null }),
    ]);
    expect(summary.failed).toBe(3); // 取消不算失败
    expect(summary.retryable).toBe(1);
    expect(summary.tone).toBe("danger");
    expect(summary.line).toContain("其中 1 条可重试");
  });

  it("失败但无可重试项时语气降一档，避免喊「需要处理」却没有动作", () => {
    const summary = summarizeProjectDelivery([job({ status: "failed", attempt: 1, error: { code: "disk_full", message: "x", retryable: false } })]);
    expect(summary.retryable).toBe(0);
    expect(summary.tone).toBe("warning");
  });
});
