import { describe, expect, it } from "vitest";

import type { EditPlanViewDto, PlanDeliveryCountDto } from "../src/shared/schemas/delivery-ipc";
import { PLAN_SORTS, isPlanSort, sortPlans, topPlanId } from "../src/renderer/src/lib/plan-sort";

function plan(id: string, planVersion: number): EditPlanViewDto {
  return {
    id,
    projectId: "p1",
    batchId: null,
    variantId: null,
    schemaVersion: 1,
    planVersion,
    specSha256: "a".repeat(64),
    expectedDurationMs: 90000,
    status: "validated",
    isHead: true,
    envelope: null,
    spec: null,
    checks: [],
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    lockedAt: null,
    supersedesPlanId: null,
    // 这里只关心排序用的字段；DTO 的 envelope/spec 是 unknown 透传，测试里不必构造完整文档。
  } as unknown as EditPlanViewDto;
}

function counts(id: string, failed: number | null, lastAt: string | null): [string, PlanDeliveryCountDto] {
  return [id, { total: failed === null ? 0 : failed + 1, failed, lastAt, lastStatus: null } as PlanDeliveryCountDto];
}

const three = [plan("plan_a", 1), plan("plan_b", 3), plan("plan_c", 2)];

describe("计划表排序", () => {
  it("按版本是默认序，且不改动入参数组", () => {
    const input = [...three];
    const sorted = sortPlans(input, null, "version");
    expect(sorted.map((row) => row.id)).toEqual(["plan_b", "plan_c", "plan_a"]);
    expect(input.map((row) => row.id)).toEqual(["plan_a", "plan_b", "plan_c"]);
  });

  it("按失败次数：失败多的在前，之后按版本倒序", () => {
    const map = new Map([counts("plan_a", 5, "2026-12-05T01:00:00.000Z"), counts("plan_b", 5, null), counts("plan_c", 0, null)]);
    expect(sortPlans(three, map, "failures").map((row) => row.id)).toEqual(["plan_b", "plan_a", "plan_c"]);
  });

  it("按失败次数：没有交付记录的排最后，不算作零失败", () => {
    const map = new Map([counts("plan_a", 0, null), counts("plan_c", 0, null)]);
    // plan_b 完全不在 counts 里 —— 它没交过，必须排在两个「交过且零失败」之后。
    expect(sortPlans(three, map, "failures").map((row) => row.id)).toEqual(["plan_c", "plan_a", "plan_b"]);
  });

  it("按最近交付：新在前，没有记录的排最后", () => {
    const map = new Map([
      counts("plan_a", 1, "2026-12-01T00:00:00.000Z"),
      counts("plan_c", 1, "2026-12-05T00:00:00.000Z"),
    ]);
    expect(sortPlans(three, map, "recent").map((row) => row.id)).toEqual(["plan_c", "plan_a", "plan_b"]);
  });

  it("排序是稳定的：同键多次调用顺序一致", () => {
    const map = new Map([counts("plan_a", 1, null), counts("plan_b", 1, null), counts("plan_c", 1, null)]);
    const first = sortPlans(three, map, "failures").map((row) => row.id);
    const second = sortPlans(three, map, "failures").map((row) => row.id);
    expect(second).toEqual(first);
  });

  it("空表与缺计数映射都不抛", () => {
    expect(sortPlans([], null, "failures")).toEqual([]);
    expect(sortPlans(three, undefined, "recent").map((row) => row.id)).toEqual(["plan_b", "plan_c", "plan_a"]);
  });

  it("topPlanId 给出当前序的第一条，空表为 null", () => {
    const map = new Map([counts("plan_a", 7, null)]);
    expect(topPlanId(three, map, "failures")).toBe("plan_a");
    expect(topPlanId([], map, "version")).toBeNull();
  });

  it("排序选项与校验", () => {
    expect(PLAN_SORTS.map((entry) => entry.value)).toEqual(["version", "failures", "recent"]);
    expect(isPlanSort("failures")).toBe(true);
    expect(isPlanSort("bogus")).toBe(false);
  });
});
