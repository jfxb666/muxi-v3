import { describe, expect, it } from "vitest";
import { policyRowNote } from "../src/renderer/src/lib/delivery-plan-checks";

const check = (id: string, status: "pass" | "warn" | "fail") => ({
  id,
  level: "L2" as const,
  status,
  message: `${id} 的说明`,
  severity: "warning" as const,
});

describe("口径行内提示（§26.46）", () => {
  it("含片尾总长超窗（warn）时给出「预算按主轨算」", () => {
    expect(policyRowNote([check("batch_total_with_outro", "warn")])).toBe(
      "预算按主轨算，含片尾超窗",
    );
  });

  it("没有那条检查、或它是 pass 时不出现——没有受影响就不该喊口径", () => {
    expect(policyRowNote([])).toBeNull();
    expect(policyRowNote([check("batch_total_with_outro", "pass")])).toBeNull();
    expect(policyRowNote([check("batch_duration_window", "pass")])).toBeNull();
  });

  it("同名的 fail 也不算——fail 由检查摘要那条红字表达，不重复喊", () => {
    expect(policyRowNote([check("batch_total_with_outro", "fail")])).toBeNull();
  });
});
