import { describe, expect, it } from "vitest";
import { formatWorkflowStageDuration } from "../src/renderer/src/lib/workflow-duration";

const base = Date.parse("2026-01-01T00:00:00.000Z");

describe("workflow stage duration formatting", () => {
  it("renders a dash when the stage never started", () => {
    expect(formatWorkflowStageDuration({ status: "pending", startedAt: null, finishedAt: null }, Date.now())).toBe("—");
    expect(formatWorkflowStageDuration({ status: "running", startedAt: "not-a-date", finishedAt: null }, Date.now())).toBe("—");
  });

  it("keeps a finished stage duration fixed", () => {
    const stage = { status: "completed", startedAt: new Date(base).toISOString(), finishedAt: new Date(base + 42_000).toISOString() };
    expect(formatWorkflowStageDuration(stage, base + 3_600_000)).toBe("42 秒");
    expect(formatWorkflowStageDuration(stage, base + 7_200_000)).toBe("42 秒");
  });

  it("advances a running stage with the supplied clock instead of the render time", () => {
    const stage = { status: "running", startedAt: new Date(base).toISOString(), finishedAt: null };
    expect(formatWorkflowStageDuration(stage, base + 5_000)).toBe("5 秒");
    expect(formatWorkflowStageDuration(stage, base + 65_000)).toBe("1 分 5 秒");
    expect(formatWorkflowStageDuration(stage, base + 125_000)).toBe("2 分 5 秒");
  });

  it("ignores an end timestamp that precedes the start", () => {
    const stage = { status: "completed", startedAt: new Date(base).toISOString(), finishedAt: new Date(base - 1_000).toISOString() };
    expect(formatWorkflowStageDuration(stage, base)).toBe("—");
  });

  it("does not tick a finished stage when the clock is invalid", () => {
    const running = { status: "running", startedAt: new Date(base).toISOString(), finishedAt: null };
    expect(formatWorkflowStageDuration(running, Number.NaN)).toBe("—");
  });
});
