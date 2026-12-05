import { describe, expect, it } from "vitest";
import { exportRoute, readDeliveryEntry, variantEntryNotice } from "../src/renderer/src/lib/delivery-deep-link";

describe("跨页面直达：批次页 → 导出页（§26.9）", () => {
  it("有具体计划时带 plan；给方案时带 variant", () => {
    expect(exportRoute("p1", { planId: "plan_abc" })).toBe("/project/p1/export?plan=plan_abc");
    expect(exportRoute("p1", { variantId: "v1" })).toBe("/project/p1/export?variant=v1");
  });

  it("两个都给时 plan 优先：它更具体，方案可能有多版计划", () => {
    expect(exportRoute("p1", { planId: "plan_abc", variantId: "v1" })).toBe("/project/p1/export?plan=plan_abc");
  });

  it("什么都不给就是导出页本身，不塞空参数", () => {
    expect(exportRoute("p1", {})).toBe("/project/p1/export");
  });

  it("读回时去掉首尾空白，plan 与 variant 各归各位", () => {
    const entry = readDeliveryEntry(new URLSearchParams("plan=%20plan_abc%20&variant=%20v1%20"));
    expect(entry).toEqual({ planId: "plan_abc", variantId: "v1", audit: false });
  });

  it("参数缺失读成空串：调用方不需要判 null", () => {
    expect(readDeliveryEntry(new URLSearchParams(""))).toEqual({ planId: "", variantId: "", audit: false });
  });

  it("落点提示只在有方案时给，且指向下一步而不是报错", () => {
    expect(variantEntryNotice("")).toBe("");
    const note = variantEntryNotice("v1");
    expect(note).toContain("从方案生成 CEP");
    expect(note).not.toContain("失败");
  });
});
