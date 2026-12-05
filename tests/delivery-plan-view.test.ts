import { describe, expect, it } from "vitest";
import { planBuckets, planViewJobs, planViewLabel, toggleBucketView } from "../src/renderer/src/lib/delivery-plan-view";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

function job(planId: string, status: DeliveryJobViewDto["status"]): DeliveryJobViewDto {
  return {
    id: `${planId}-${status}`,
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

describe("计划分档与只看某一档（SPEC-10 §25.145）", () => {
  it("分档顺序固定：全部成功 → 部分 → 失败 → 在跑", () => {
    const buckets = planBuckets([
      job("a", "running"),
      job("b", "succeeded"),
      job("b", "succeeded"),
      job("c", "failed"),
      job("d", "succeeded"),
      job("d", "failed"),
    ]);
    expect(buckets.map((group) => group.bucket)).toEqual(["allSucceeded", "partial", "failed", "inFlight"]);
    expect(buckets[0]!.planIds).toEqual(["b"]);
  });

  it("只看某一档时只留那一档的计划任务", () => {
    const jobs = [job("b", "succeeded"), job("b", "succeeded"), job("d", "succeeded"), job("d", "failed")];
    const partial = planViewJobs(jobs, { kind: "bucket", bucket: "partial" });
    expect(partial.map((row) => row.editPlanId)).toEqual(["d", "d"]);
    expect(planViewJobs(jobs, { kind: "bucket", bucket: "allSucceeded" })).toHaveLength(2);
  });

  it("只看单个计划时不牵连同档的其它计划", () => {
    const jobs = [job("d", "succeeded"), job("d", "failed"), job("e", "succeeded"), job("e", "failed")];
    expect(planViewJobs(jobs, { kind: "plan", planId: "d" })).toHaveLength(2);
  });

  it("不筛时原样返回，保持后端给的顺序", () => {
    const jobs = [job("d", "failed"), job("b", "succeeded")];
    expect(planViewJobs(jobs, null)).toBe(jobs);
  });

  it("文案说清在看什么、涉及几个计划", () => {
    const jobs = [job("d", "succeeded"), job("d", "failed"), job("e", "succeeded"), job("e", "failed")];
    expect(planViewLabel({ kind: "bucket", bucket: "partial" }, jobs)).toBe("只看部分成功（2 个计划）");
    expect(planViewLabel({ kind: "plan", planId: "d" }, jobs)).toBe("只看 1 个计划");
  });
});

describe("选档即收起更窄的组（§26.143）", () => {
  it("点另一档切过去；点同一档取消", () => {
    expect(toggleBucketView(null, "failed")).toEqual({ kind: "bucket", bucket: "failed" });
    expect(toggleBucketView({ kind: "bucket", bucket: "partial" }, "failed")).toEqual({ kind: "bucket", bucket: "failed" });
    expect(toggleBucketView({ kind: "bucket", bucket: "failed" }, "failed")).toBeNull();
  });

  it("原先是「只看某个计划」时，点档直接换成档视图（不留两种作用域叠加）", () => {
    expect(toggleBucketView({ kind: "plan", planId: "plan_a" }, "allSucceeded")).toEqual({
      kind: "bucket",
      bucket: "allSucceeded",
    });
  });
});
