import { describe, expect, it } from "vitest";
import { prioritizeSelected, selectedRowCount, selectionNote } from "../src/renderer/src/lib/delivery-selection";
import type { DeliveryJobViewDto } from "../src/shared/schemas/delivery-ipc";

function job(planId: string, id: string): DeliveryJobViewDto {
  return {
    id,
    projectId: "p1",
    editPlanId: planId,
    target: "mp4",
    status: "failed",
    mode: "ensure",
    attempt: 1,
    maxAttempts: 3,
    deliveryKey: id,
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

const jobs = [job("a", "a1"), job("b", "b1"), job("a", "a2"), job("c", "c1")];

describe("选中计划在队列里置顶（SPEC-10 §25.147）", () => {
  it("选中计划的行整体置顶，各自顺序不变", () => {
    expect(prioritizeSelected(jobs, "a").map((row) => row.id)).toEqual(["a1", "a2", "b1", "c1"]);
  });

  it("没有选中或选中的计划不在队列里时，顺序原样", () => {
    expect(prioritizeSelected(jobs, "").map((row) => row.id)).toEqual(["a1", "b1", "a2", "c1"]);
    expect(prioritizeSelected(jobs, "zzz").map((row) => row.id)).toEqual(["a1", "b1", "a2", "c1"]);
  });

  it("计数只数选中的计划", () => {
    expect(selectedRowCount(jobs, "a")).toBe(2);
    expect(selectedRowCount(jobs, "zzz")).toBe(0);
    expect(selectedRowCount(jobs, "")).toBe(0);
  });

  it("置顶要说出来，没任务时不说", () => {
    expect(selectionNote(2)).toBe("选中的计划有 2 条任务，已置顶");
    expect(selectionNote(0)).toBeNull();
  });
});
