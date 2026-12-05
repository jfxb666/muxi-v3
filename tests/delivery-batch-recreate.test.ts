import { describe, expect, it } from "vitest";
import type { DeliveryJobViewDto, EditPlanViewDto } from "../src/shared/schemas/delivery-ipc";
import { recreateCandidates, recreateNote } from "../src/renderer/src/lib/delivery-batch-recreate";

function plan(id: string, version: number, status = "validated"): EditPlanViewDto {
  return { id, planVersion: version, status, specSha256: "a".repeat(64), batchId: "b1" } as EditPlanViewDto;
}

function job(id: string, planId: string, status: string, createdAt: string, attempt = 1, maxAttempts = 3): DeliveryJobViewDto {
  return {
    id,
    editPlanId: planId,
    status,
    attempt,
    maxAttempts,
    createdAt,
    target: "mp4",
    mode: "ensure",
  } as DeliveryJobViewDto;
}

describe("批量重建的候选", () => {
  it("只挑最近一次交付失败的可交付计划", () => {
    const plans = [plan("plan_a", 1), plan("plan_b", 2), plan("plan_c", 3)];
    const jobs = [
      job("j1", "plan_a", "failed", "2026-12-05T00:00:00.000Z"),
      job("j2", "plan_b", "succeeded", "2026-12-05T00:00:00.000Z"),
      job("j3", "plan_c", "running", "2026-12-05T00:00:00.000Z"),
    ];
    expect(recreateCandidates(plans, jobs).map((item) => item.planId)).toEqual(["plan_a"]);
  });

  it("早先失败、后来成功的计划不再挑中", () => {
    const plans = [plan("plan_a", 1)];
    const jobs = [
      job("j_old", "plan_a", "failed", "2026-12-05T00:00:00.000Z"),
      job("j_new", "plan_a", "succeeded", "2026-12-05T01:00:00.000Z"),
    ];
    expect(recreateCandidates(plans, jobs)).toHaveLength(0);
  });

  it("不可交付的状态即使失败过也不挑", () => {
    const plans = [plan("plan_draft", 1, "draft"), plan("plan_old", 2, "superseded"), plan("plan_bad", 3, "rejected")];
    const jobs = ["plan_draft", "plan_old", "plan_bad"].map((id, index) =>
      job(`j${index}`, id, "failed", "2026-12-05T00:00:00.000Z")
    );
    expect(recreateCandidates(plans, jobs)).toHaveLength(0);
  });

  it("次数用尽的任务被标出来（重建正是为它们准备的）", () => {
    const plans = [plan("plan_a", 1)];
    const jobs = [job("j1", "plan_a", "failed", "2026-12-05T00:00:00.000Z", 3, 3)];
    expect(recreateCandidates(plans, jobs)[0]?.exhausted).toBe(true);
  });

  it("文案说清是「换新任务」而不是重试，并提次数用尽的条数", () => {
    expect(recreateNote([])).toBe("");
    const note = recreateNote([
      { planId: "p1", planVersion: 1, attempt: 3, maxAttempts: 3, exhausted: true },
      { planId: "p2", planVersion: 2, attempt: 1, maxAttempts: 3, exhausted: false },
    ]);
    expect(note).toContain("2 条");
    expect(note).toContain("1 条次数已用尽");
    expect(note).toContain("换新任务");
  });
});
