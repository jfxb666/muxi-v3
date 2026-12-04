import { describe, expect, it } from "vitest";
import type { PlanChainEntryDto } from "../src/shared/schemas/delivery-ipc";
import { compareDirectionNote, compareOptions, compareValidation, defaultBaselineId } from "../src/renderer/src/lib/plan-chain-compare";

function entry(
  planVersion: number,
  status = "validated",
  overrides: Partial<PlanChainEntryDto> = {},
): PlanChainEntryDto {
  return {
    planId: "plan_v" + planVersion,
    planVersion,
    status,
    expectedDurationMs: 90000,
    createdAt: "2026-12-04T00:0" + planVersion + ":00.000Z",
    supersedesPlanId: planVersion === 1 ? null : "plan_v" + (planVersion - 1),
    isHead: false,
    ...overrides,
  };
}

describe("对比基线选项", () => {
  it("当前版本不出现在选项里，避免自己跟自己比", () => {
    const chain = [entry(1), entry(2), entry(3)];
    const options = compareOptions(chain, "plan_v3");
    expect(options.map((option) => option.planId)).toEqual(["plan_v1", "plan_v2"]);
  });

  it("被拒与已取代的版本带上状态，用户选之前就知道要拿什么比", () => {
    const chain = [entry(1, "superseded"), entry(2, "rejected"), entry(3, "locked", { isHead: true })];
    const options = compareOptions(chain, "plan_v3");
    expect(options[0]!.label).toBe("v1 · 已取代");
    expect(options[1]!.label).toBe("v2 · 被拒");
  });

  it("链头但当前不是它时，标签说明它是链头", () => {
    const chain = [entry(1), entry(2, "locked", { isHead: true })];
    expect(compareOptions(chain, "plan_v1")[0]!.label).toBe("v2 · 链头");
  });

  it("只有当前版本时没有可选项", () => {
    expect(compareOptions([entry(1)], "plan_v1")).toEqual([]);
  });
});

describe("默认基线", () => {
  it("默认取上一版（版本号最小的那个更早版本里最大的）", () => {
    const chain = [entry(1), entry(2), entry(3), entry(4)];
    expect(defaultBaselineId(chain, "plan_v4")).toBe("plan_v3");
    expect(defaultBaselineId(chain, "plan_v3")).toBe("plan_v2");
  });

  it("当前是链上最早的版本时没有更早的，取最近的后续版本", () => {
    const chain = [entry(1), entry(2), entry(3)];
    expect(defaultBaselineId(chain, "plan_v1")).toBe("plan_v2");
  });

  it("链里只有自己或为空时返回 null", () => {
    expect(defaultBaselineId([entry(1)], "plan_v1")).toBeNull();
    expect(defaultBaselineId([], null)).toBeNull();
  });

  it("当前版本不在链里时取链头（链上的最新状态）作为基线", () => {
    const chain = [entry(2), entry(3)];
    expect(defaultBaselineId(chain, "plan_unknown")).toBe("plan_v3");
  });
});

describe("对比前的校验与方向", () => {
  it("缺基线、缺当前、或两边相同都要拦下并说明原因", () => {
    expect(compareValidation(null, "plan_v2")).toEqual({ ok: false, reason: "先选一个对比基线" });
    expect(compareValidation("plan_v1", null)).toEqual({ ok: false, reason: "先选一个计划" });
    expect(compareValidation("plan_v1", "plan_v1")).toEqual({ ok: false, reason: "同一版本无法对比" });
    expect(compareValidation("plan_v1", "plan_v2")).toEqual({ ok: true });
  });

  it("方向说明写清哪边是较早，避免把 +2 段读成删了 2 段", () => {
    expect(compareDirectionNote(2, 5)).toBe("v2 → v5（较早 → 较新）");
    expect(compareDirectionNote(5, 2)).toBe("v5 → v2（较新 → 较早）");
    expect(compareDirectionNote(3, 3)).toBeNull();
    expect(compareDirectionNote(null, 3)).toBeNull();
  });
});
