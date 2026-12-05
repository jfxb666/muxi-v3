import { describe, expect, it } from "vitest";
import { bucketForCounts } from "../src/renderer/src/lib/delivery-plan-view";

describe("交付足迹徽标该落到哪一档（SPEC-10 §25.153）", () => {
  it("有失败就落「失败」档，哪怕也成功过", () => {
    expect(bucketForCounts({ total: 3, succeeded: 2, failed: 1 })).toBe("failed");
  });

  it("全部成功落「全部成功」档", () => {
    expect(bucketForCounts({ total: 2, succeeded: 2, failed: 0 })).toBe("allSucceeded");
  });

  it("有交过但没失败也没全成，落「部分成功」", () => {
    expect(bucketForCounts({ total: 2, succeeded: 1, failed: 0 })).toBe("partial");
  });

  it("没交过就没有档可点，徽标不该变成按钮", () => {
    expect(bucketForCounts(null)).toBeNull();
    expect(bucketForCounts({ total: 0, succeeded: 0, failed: 0 })).toBeNull();
  });
});
