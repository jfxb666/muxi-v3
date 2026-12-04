import { describe, expect, it } from "vitest";
import type { EditPlanViewDto } from "../src/shared/schemas/delivery-ipc";
import { blockerLine, planBlockers, planNeedsAttention } from "../src/renderer/src/lib/plan-blockers";

function plan(overrides: Partial<EditPlanViewDto> = {}): EditPlanViewDto {
  return {
    id: "plan_aaaaaaaaaaaaaaaaaaaaaaaaaa",
    projectId: "11111111-1111-4111-8111-111111111111",
    batchId: "22222222-2222-4222-8222-222222222222",
    variantId: "33333333-3333-4333-8333-333333333333",
    schemaVersion: 1,
    planVersion: 1,
    specSha256: "a".repeat(64),
    expectedDurationMs: 90000,
    status: "validated",
    envelope: {},
    spec: {},
    checks: [],
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lockedAt: null,
    isHead: true,
  supersedesPlanId: null,
    ...overrides,
  };
}

describe("planBlockers", () => {
  it("只挑 fail，warn 与 pass 都不算阻断", () => {
    const blockers = planBlockers(
      plan({
        checks: [
          { id: "seg_continuity", level: "L2", status: "pass", message: "ok" },
          { id: "source_canvas", level: "L3", status: "warn", message: "缩放" },
          { id: "batch_duration_window", level: "L2", status: "fail", message: "90000ms 超出 [30000, 60000]" },
        ],
      }),
    );
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toEqual({
      id: "batch_duration_window",
      level: "L2",
      message: "90000ms 超出 [30000, 60000]",
    });
  });

  it("没有检查项时没有阻断项", () => {
    expect(planBlockers(plan())).toEqual([]);
  });
});

describe("blockerLine", () => {
  it("没有阻断项返回 null，而不是空话", () => {
    expect(blockerLine(plan())).toBeNull();
  });

  it("单项时直接给出 id 与原因，不加计数后缀", () => {
    const line = blockerLine(
      plan({
        checks: [{ id: "source_hash", level: "L3", status: "fail", message: "素材指纹与声明不一致" }],
      }),
    );
    expect(line).toBe("source_hash：素材指纹与声明不一致");
  });

  it("多项时带上总数，避免用户以为只有一条", () => {
    const line = blockerLine(
      plan({
        checks: [
          { id: "a_one", level: "L2", status: "fail", message: "第一条" },
          { id: "b_two", level: "L3", status: "fail", message: "第二条" },
          { id: "c_three", level: "L4", status: "fail", message: "第三条" },
        ],
      }),
    );
    expect(line).toBe("a_one：第一条（共 3 项）");
  });
});

describe("planNeedsAttention", () => {
  it("rejected 与 draft 需要提示", () => {
    expect(planNeedsAttention(plan({ status: "rejected" }))).toBe(true);
    expect(planNeedsAttention(plan({ status: "draft" }))).toBe(true);
  });

  it("validated / locked 即使带 warn 也不提示，superseded 是历史不提示", () => {
    expect(planNeedsAttention(plan({ status: "validated" }))).toBe(false);
    expect(planNeedsAttention(plan({ status: "locked" }))).toBe(false);
    expect(planNeedsAttention(plan({ status: "superseded" }))).toBe(false);
  });
});
