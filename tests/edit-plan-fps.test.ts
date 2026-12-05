import { describe, expect, it } from "vitest";
import { fpsDiffersFromCanvas } from "../src/main/workflows/short-drama-batch/jianying-adapter";
import { validateSemanticsOnly } from "../src/main/edit-plan/validate";
import { buildCepSpec } from "./helpers/cep-fixture";

/**
 * 素材帧率与画布帧率不一致（§26.118）。
 *
 * 剪映按素材帧率解释 `startMs/endMs`：25fps 素材进 30fps 画布会被换算，草稿时长
 * 与 CEP 时间码差几帧。我们的立场是**如实提示**，不自动换算（换算等于改内容）。
 */

describe("fpsDiffersFromCanvas", () => {
  it("25 与 30 不一致", () => {
    expect(fpsDiffersFromCanvas(25, 30)).toBe(true);
  });

  it("29.97 与 30 不算不一致（NTSC 容差）", () => {
    expect(fpsDiffersFromCanvas(30000 / 1001, 30)).toBe(false);
  });

  it("完全相等不算", () => {
    expect(fpsDiffersFromCanvas(30, 30)).toBe(false);
  });

  it("帧率未知（0/NaN）不判", () => {
    expect(fpsDiffersFromCanvas(0, 30)).toBe(false);
    expect(fpsDiffersFromCanvas(Number.NaN, 30)).toBe(false);
  });
});

describe("计划校验把帧率不一致说清楚", () => {
  it("素材 25fps、画布 30fps → canvas_fps 报警告", () => {
    const spec = buildCepSpec({
      sources: [
        {
          assetId: "a1",
          assetSha256: "a".repeat(64),
          relPath: "a.mp4",
          durationMs: 120000,
          width: 1920,
          height: 1080,
          fpsNum: 25,
          fpsDen: 1,
          hasAudio: true,
        },
      ],
    });
    const result = validateSemanticsOnly({
      schemaVersion: 1,
      spec,
      envelope: {
        planId: "plan_1",
        planVersion: 1,
        createdAt: "2026-12-05T00:00:00.000Z",
        createdBy: "tester",
        expectedDurationMs: 90000,
        derivedFrom: { batchId: null, variantId: null, plannerVersion: "p1", sourceFingerprint: null },
        supersedesPlanId: null,
      },
    });
    const check = result.checks.find((item) => item.id === "canvas_fps");
    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("剪映会按素材帧率换算");
    expect(check?.evidence?.canvasFps).toBe(30);
  });

  it("帧率一致 → canvas_fps 通过", () => {
    const spec = buildCepSpec();
    const result = validateSemanticsOnly({
      schemaVersion: 1,
      spec,
      envelope: {
        planId: "plan_1",
        planVersion: 1,
        createdAt: "2026-12-05T00:00:00.000Z",
        createdBy: "tester",
        expectedDurationMs: 90000,
        derivedFrom: { batchId: null, variantId: null, plannerVersion: "p1", sourceFingerprint: null },
        supersedesPlanId: null,
      },
    });
    expect(result.checks.find((item) => item.id === "canvas_fps")?.status).toBe("pass");
  });
});
