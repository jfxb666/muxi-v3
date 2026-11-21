import { describe, expect, it } from "vitest";
import { ACTIVE_TASK_STATUSES, countRunningTasks } from "../src/renderer/src/lib/task-status";

describe("countRunningTasks", () => {
  it("exposes the active status set aligned with the main-process task service", () => {
    expect([...ACTIVE_TASK_STATUSES]).toEqual(["queued", "running", "qa_checking", "paused"]);
  });

  it("counts only tasks whose status is in the active set", () => {
    const rows = [
      { status: "queued" },
      { status: "running" },
      { status: "qa_checking" },
      { status: "paused" },
      { status: "completed" },
      { status: "failed" },
      { status: "qa_failed" },
      { status: "cancelled" },
      { status: "" },
    ];
    expect(countRunningTasks(rows)).toBe(4);
  });

  it("treats missing or empty input as zero without inventing state", () => {
    expect(countRunningTasks(null)).toBe(0);
    expect(countRunningTasks(undefined)).toBe(0);
    expect(countRunningTasks([])).toBe(0);
  });

  it("counts unknown statuses as not running (conservative, no fake progress)", () => {
    expect(countRunningTasks([{ status: "some_future_status" }])).toBe(0);
  });
});
