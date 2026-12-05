import { describe, expect, it } from "vitest";
import { clearVariantOnBatchChange, entryFromPlan, syncEntry } from "../src/renderer/src/lib/delivery-entry-sync";

describe("选中计划与入口下拉联动（SPEC-10 §25.149）", () => {
  it("从计划反查批次与方案", () => {
    expect(entryFromPlan({ batchId: "b1", variantId: "v1" })).toEqual({ batchId: "b1", variantId: "v1" });
  });

  it("计划没有批次或没有选定计划时不搬数据", () => {
    expect(entryFromPlan({ batchId: null, variantId: "v1" })).toBeNull();
    expect(entryFromPlan(null)).toBeNull();
  });

  it("方案为空时仍同步批次，让下拉至少指向同一批", () => {
    expect(entryFromPlan({ batchId: "b1", variantId: null })).toEqual({ batchId: "b1", variantId: "" });
  });

  it("已经一致时不产生新对象，避免多余 setState", () => {
    expect(syncEntry({ batchId: "b1", variantId: "v1" }, { batchId: "b1", variantId: "v1" })).toBeNull();
    expect(syncEntry({ batchId: "b1", variantId: "v1" }, null)).toBeNull();
    expect(syncEntry({ batchId: "b1", variantId: "v1" }, { batchId: "b2", variantId: "v2" })).toEqual({
      batchId: "b2",
      variantId: "v2",
    });
  });

  it("换批次要清掉上一批的方案 id，同一批则保留", () => {
    expect(clearVariantOnBatchChange("b2", { batchId: "b1", variantId: "v1" })).toEqual({ batchId: "b2", variantId: "" });
    const same = { batchId: "b1", variantId: "v1" };
    expect(clearVariantOnBatchChange("b1", same)).toBe(same);
  });
});
