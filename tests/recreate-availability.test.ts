import { describe, expect, it } from "vitest";
import { recreateAvailability } from "../src/renderer/src/lib/delivery-provenance";

describe("recreateAvailability（§25.128）", () => {
  it("成功且版本一致 → 「重新生成」，没有额外说明", () => {
    expect(recreateAvailability({ status: "succeeded", provenanceOff: false })).toEqual({
      enabled: true,
      label: "重新生成",
      reason: null,
    });
  });

  it("成功但跑的是旧版本 → 「用当前版本重做」并说明原因", () => {
    const result = recreateAvailability({ status: "succeeded", provenanceOff: true });
    expect(result.enabled).toBe(true);
    expect(result.label).toBe("用当前版本重做");
    expect(result.reason).toContain("旧版本");
  });

  it("失败且版本一致 → 不给「重新生成」：先看诊断与重试", () => {
    const result = recreateAvailability({ status: "failed", provenanceOff: false });
    expect(result.enabled).toBe(false);
    expect(result.reason).toContain("先看诊断");
  });

  it("失败但跑的是旧版本 → 给「用当前版本重做」（重试旧版本毫无意义）", () => {
    const result = recreateAvailability({ status: "failed", provenanceOff: true });
    expect(result.enabled).toBe(true);
    expect(result.label).toBe("用当前版本重做");
    expect(result.reason).toContain("没有意义");
  });

  it("进行中一律不给重做，并说清先取消", () => {
    for (const status of ["queued", "running", "verifying"]) {
      const result = recreateAvailability({ status, provenanceOff: true });
      expect(result.enabled).toBe(false);
      expect(result.reason).toContain("先取消");
    }
  });

  it("已取消 → 可以重做（取消是用户的决定，不是失败）", () => {
    expect(recreateAvailability({ status: "cancelled", provenanceOff: false }).enabled).toBe(true);
  });

  it("未知状态 → 保守地不给按钮", () => {
    expect(recreateAvailability({ status: "weird", provenanceOff: false }).enabled).toBe(false);
  });
});
