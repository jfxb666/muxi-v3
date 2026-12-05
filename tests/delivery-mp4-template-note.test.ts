import { describe, expect, it } from "vitest";
import { buildMp4Checks } from "../src/main/services/delivery-qa";
import type { Mp4Facts } from "../src/main/services/delivery-qa";

/**
 * 模板是常驻叠加轨，MP4 端口只拼主轨 + 片尾（§26.94）。
 *
 * 不说这件事，用户拿到 MP4 会以为模板没生效是 bug；说成 pass 更糟——那条轨确实不在。
 */
const BASE: Mp4Facts = {
  exists: true,
  sizeBytes: 1024,
  expectedDurationMs: 90_000,
  actualDurationMs: 90_000,
  rate: { fpsNum: 30, fpsDen: 1 },
  expectedSequence: ["a1"],
  actualSequence: ["a1"],
};

describe("MP4 不含模板要如实说", () => {
  it("方案带模板 → 出 warn", () => {
    const check = buildMp4Checks({ ...BASE, templateInPlan: true }).find((item) => item.id === "mp4_template_absent");
    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("只在剪映草稿里生效");
  });

  it("方案没模板 → 不出这条（常亮警告等于没警告）", () => {
    expect(buildMp4Checks({ ...BASE, templateInPlan: false }).some((item) => item.id === "mp4_template_absent")).toBe(false);
    expect(buildMp4Checks(BASE).some((item) => item.id === "mp4_template_absent")).toBe(false);
  });

  it("它不改变其它检查的结论", () => {
    const withTemplate = buildMp4Checks({ ...BASE, templateInPlan: true });
    const without = buildMp4Checks({ ...BASE, templateInPlan: false });
    const strip = (list: ReturnType<typeof buildMp4Checks>) =>
      list.filter((item) => item.id !== "mp4_template_absent").map((item) => item.id + ":" + item.status);
    expect(strip(withTemplate)).toEqual(strip(without));
  });
});
