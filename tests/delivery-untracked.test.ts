import { describe, expect, it } from "vitest";
import { untrackedNote, untrackedPlans } from "../src/renderer/src/lib/delivery-untracked";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

function job(planId: string): DeliveryJobViewDto {
  return {
    id: `${planId}-1`,
    projectId: "p1",
    editPlanId: planId,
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

describe("筛选中提醒还没交过的计划（SPEC-10 §25.146）", () => {
  it("没有筛选时不提醒——那时计划表本身就在旁边", () => {
    expect(untrackedPlans([{ id: "a" }, { id: "b" }], [job("a")], null)).toBe(0);
  });

  it("只数从未进过队列的计划，交过的不算", () => {
    const plans = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(untrackedPlans(plans, [job("a"), job("b")], { kind: "bucket", bucket: "failed" })).toBe(1);
  });

  it("全部交过时返回 0", () => {
    expect(untrackedPlans([{ id: "a" }], [job("a")], { kind: "plan", planId: "a" })).toBe(0);
  });

  it("文案带数量，0 时不产生句子", () => {
    expect(untrackedNote(0)).toBeNull();
    expect(untrackedNote(-1)).toBeNull();
    expect(untrackedNote(3)).toBe("另有 3 个计划还没交过，不在上面任何一档里");
  });
});
