import { describe, expect, it } from "vitest";
import { firstFailedPlanId } from "../src/renderer/src/lib/delivery-project-summary";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

function job(over: Partial<DeliveryJobViewDto>): DeliveryJobViewDto {
  return {
    id: Math.random().toString(36).slice(2),
    projectId: "p1",
    editPlanId: "plan_base",
    target: "mp4",
    status: "failed",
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
    error: { code: "ffmpeg_exit", message: "x", retryable: true },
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

describe("「去处理」跳到哪个计划（SPEC-10 §25.151）", () => {
  it("可重试的失败优先，哪怕别的失败在后面", () => {
    const jobs = [
      job({ editPlanId: "plan_hopeless", error: { code: "disk_full", message: "x", retryable: false } }),
      job({ editPlanId: "plan_fixable", error: { code: "ffmpeg_exit", message: "x", retryable: true } }),
    ];
    expect(firstFailedPlanId(jobs)).toBe("plan_fixable");
  });

  it("次数用尽的失败不算可重试，退回第一个失败", () => {
    const jobs = [
      job({ editPlanId: "plan_exhausted", attempt: 3, error: { code: "ffmpeg_exit", message: "x", retryable: true } }),
    ];
    expect(firstFailedPlanId(jobs)).toBe("plan_exhausted");
  });

  it("没有失败时不给 id，按钮不该出现", () => {
    expect(firstFailedPlanId([job({ status: "succeeded", error: null })])).toBeNull();
    expect(firstFailedPlanId([])).toBeNull();
  });

  it("成功与取消都不算", () => {
    expect(firstFailedPlanId([job({ status: "cancelled" }), job({ status: "running" })])).toBeNull();
  });
});
