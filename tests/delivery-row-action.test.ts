import { describe, expect, it } from "vitest";
import { rowDeliveryAction } from "../src/renderer/src/lib/delivery-row-action";

describe("计划行的快捷交付（SPEC-10 §25.154）", () => {
  it("已校验且没交过 → 交付", () => {
    expect(rowDeliveryAction({ status: "validated" }, null)).toEqual({
      kind: "start",
      label: "交付",
      reason: "直接交付这一版计划",
    });
  });

  it("锁定版也能交，交过的说「再交一次」", () => {
    const action = rowDeliveryAction({ status: "locked" }, { lastStatus: "succeeded", total: 2 });
    expect(action?.kind).toBe("start");
    expect(action?.label).toBe("再交一次");
  });

  it("草稿/被拒/被取代都不给可点动作，并说明为什么", () => {
    expect(rowDeliveryAction({ status: "draft" }, null)?.label).toBe("先校验");
    expect(rowDeliveryAction({ status: "rejected" }, null)?.label).toBe("先改");
    expect(rowDeliveryAction({ status: "superseded" }, null)?.label).toBe("已取代");
    for (const plan of [{ status: "draft" }, { status: "rejected" }, { status: "superseded" }] as const) {
      expect(rowDeliveryAction(plan, null)?.kind).toBe("blocked");
    }
  });

  it("已有任务在跑 → 不给按钮，因为该等它跑完", () => {
    for (const lastStatus of ["queued", "running", "verifying"]) {
      const action = rowDeliveryAction({ status: "validated" }, { lastStatus, total: 1 });
      expect(action?.kind).toBe("blocked");
      expect(action?.label).toBe("在跑");
    }
  });

  it("失败过不算在跑，允许重新交", () => {
    expect(rowDeliveryAction({ status: "validated" }, { lastStatus: "failed", total: 1 })?.kind).toBe("start");
  });
});
