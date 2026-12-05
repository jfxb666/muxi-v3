import { describe, expect, it } from "vitest";
import {
  parsePlanMemory,
  pickRestoredPlanId,
  planMemoryKey,
  serializePlanMemory,
} from "../src/renderer/src/lib/delivery-selection-memory";

describe("记住上次看的计划（SPEC-10 §25.148）", () => {
  it("记忆按项目分开，不同项目互不覆盖", () => {
    expect(planMemoryKey("p1")).toBe("muxi.cep.plan.p1");
    expect(planMemoryKey("p2")).not.toBe(planMemoryKey("p1"));
  });

  it("空串、空白、null 都当作没有记忆", () => {
    expect(parsePlanMemory(null)).toBeNull();
    expect(parsePlanMemory(undefined)).toBeNull();
    expect(parsePlanMemory("   ")).toBeNull();
    expect(parsePlanMemory(" plan_x ")).toBe("plan_x");
  });

  it("记忆里的计划还在，就用它", () => {
    const plans = [{ id: "a" }, { id: "b" }];
    expect(pickRestoredPlanId(plans, "b")).toBe("b");
  });

  it("记忆里的计划被取代或删掉，退回第一个可见计划", () => {
    const plans = [{ id: "a" }, { id: "b" }];
    expect(pickRestoredPlanId(plans, "gone")).toBe("a");
  });

  it("完全没有记忆或没有计划时给空串，不编 id", () => {
    expect(pickRestoredPlanId([{ id: "a" }], null)).toBe("a");
    expect(pickRestoredPlanId([], "a")).toBe("");
    expect(serializePlanMemory("")).toBe("");
  });
});
