import { describe, expect, it } from "vitest";
import { buildCepSpec } from "./helpers/cep-fixture";
import { validateSemanticsOnly } from "../src/main/edit-plan/validate";
import type { CepDocument } from "../src/main/edit-plan/schemas";

/**
 * 旧版 `validate-iterate` 的逐段规则（SPEC §26.8）。
 *
 * 旧版在写草稿前会逐段检查「有没有剪重了」「有没有把同一段放两遍」。新版此前只有
 * 区间合法与时长上下界，这两条是真缺口。
 */

const ENVELOPE = {
  planId: "plan_01h455vb4pex5vsknk84ac3wuj",
  planVersion: 1,
  createdAt: "2026-12-05T00:00:00.000Z",
  createdBy: "test",
  expectedDurationMs: 90_000,
  derivedFrom: { batchId: null, variantId: null, plannerVersion: "test", sourceFingerprint: "fp" },
  supersedesPlanId: null,
};

function doc(segments: Array<{ assetId: string; srcInMs: number; srcOutMs: number }>): CepDocument {
  const base = buildCepSpec();
  const spec = {
    ...base,
    segments: segments.map((segment, index) => ({
      ...base.segments[0]!,
      index,
      assetId: segment.assetId,
      srcInMs: segment.srcInMs,
      srcOutMs: segment.srcOutMs,
      role: index === 0 ? ("hook" as const) : ("body" as const),
      continuity: "hard_cut" as const,
    })),
  };
  return { schemaVersion: 1, envelope: ENVELOPE, spec } as CepDocument;
}

function checkOf(result: ReturnType<typeof validateSemanticsOnly>, id: string) {
  return result.checks.find((check) => check.id === id);
}

describe("同素材重叠", () => {
  it("同一素材上重叠超过 500ms → fail，并指出是哪两段", () => {
    const result = validateSemanticsOnly(
      doc([
        { assetId: "a1", srcInMs: 0, srcOutMs: 10_000 },
        { assetId: "a1", srcInMs: 8_000, srcOutMs: 20_000 },
      ])
    );
    const check = checkOf(result, "seg_overlap");
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain("segments[1]");
    expect(check?.message).toContain("2000ms");
  });

  it("重叠不超过 500ms → pass（交界处的抖动不算剪重）", () => {
    const result = validateSemanticsOnly(
      doc([
        { assetId: "a1", srcInMs: 0, srcOutMs: 10_000 },
        { assetId: "a1", srcInMs: 9_800, srcOutMs: 20_000 },
      ])
    );
    expect(checkOf(result, "seg_overlap")?.status).toBe("pass");
  });

  it("不同素材的相同时间码不算重叠", () => {
    const result = validateSemanticsOnly(
      doc([
        { assetId: "a1", srcInMs: 0, srcOutMs: 10_000 },
        { assetId: "a2", srcInMs: 0, srcOutMs: 10_000 },
      ])
    );
    expect(checkOf(result, "seg_overlap")?.status).toBe("pass");
  });
});

describe("完全重复的段", () => {
  it("同素材同入出点出现两次 → fail", () => {
    const result = validateSemanticsOnly(
      doc([
        { assetId: "a1", srcInMs: 0, srcOutMs: 10_000 },
        { assetId: "a1", srcInMs: 0, srcOutMs: 10_000 },
      ])
    );
    expect(checkOf(result, "seg_duplicate")?.status).toBe("fail");
    expect(checkOf(result, "seg_duplicate")?.message).toContain("segments[1]");
  });

  it("入点不同就不算重复（那是刻意的重复使用）", () => {
    const result = validateSemanticsOnly(
      doc([
        { assetId: "a1", srcInMs: 0, srcOutMs: 10_000 },
        { assetId: "a1", srcInMs: 20_000, srcOutMs: 30_000 },
      ])
    );
    expect(checkOf(result, "seg_duplicate")?.status).toBe("pass");
  });
});
