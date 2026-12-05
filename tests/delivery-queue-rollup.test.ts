import { describe, expect, it } from "vitest";
import { queuePlanLine, queuePlanRollup } from "../src/renderer/src/lib/delivery-queue";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";


function job(planId: string, status: DeliveryJobViewDto["status"]): DeliveryJobViewDto {
  return {
    id: `${planId}-${status}-${Math.random().toString(36).slice(2, 6)}`,
    projectId: "p1",
    editPlanId: planId,
    target: "mp4",
    status,
    mode: "ensure",
    attempt: 0,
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
  };
}

describe("队列按计划汇总（SPEC-10 §25.144）", () => {
  it("两个目标都成的计划算全部成功", () => {
    const rollup = queuePlanRollup([job("p1", "succeeded"), job("p1", "succeeded")]);
    expect(rollup).toEqual({ plans: 1, allSucceeded: 1, partial: 0, failed: 0, inFlight: 0 });
  });

  it("一成一败算部分成功，不是失败——失败件另有升级提示处理", () => {
    const rollup = queuePlanRollup([job("p1", "succeeded"), job("p1", "failed")]);
    expect(rollup).toMatchObject({ allSucceeded: 0, partial: 1, failed: 0 });
  });

  it("全失败才算失败，取消不占这三档", () => {
    const rollup = queuePlanRollup([job("p1", "failed"), job("p1", "cancelled")]);
    expect(rollup).toMatchObject({ failed: 1, partial: 0 });
  });

  it("有任务在跑的计划计入在跑，不提前算成成功或失败", () => {
    const rollup = queuePlanRollup([job("p1", "succeeded"), job("p1", "running")]);
    expect(rollup).toMatchObject({ inFlight: 1, allSucceeded: 0, partial: 0 });
  });

  it("一句话只列非零项，且单计划时不说话", () => {
    const line = queuePlanLine([
      job("p1", "succeeded"),
      job("p1", "succeeded"),
      job("p2", "succeeded"),
      job("p2", "failed"),
      job("p3", "queued"),
    ]);
    expect(line).toBe("3 个计划 · 1 个全部成功 · 1 个部分成功 · 1 个在跑");
    expect(queuePlanLine([job("p1", "succeeded")])).toBeNull();
  });
});
