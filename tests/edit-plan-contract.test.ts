import { describe, expect, it } from "vitest";
import { canonicalJson, generatePlanId, PLAN_ID_PATTERN, sha256Hex } from "../src/main/edit-plan/canonical";
import { deriveExpectedDurationMs, deriveTimeline, framesForMs, toleranceMs } from "../src/main/edit-plan/time";
import { parseCepDocument, parseCepSpec, validateCepDocument } from "../src/main/edit-plan/validate";
import { DeliveryError } from "../src/main/edit-plan/errors";
import { buildCepSpec, SOURCE_SHA } from "./helpers/cep-fixture";
import type { MaterialResolver } from "../src/main/edit-plan/validate";

/** 磁盘替身：素材存在、哈希与登记一致、探测结果与 sources 一致。 */
const GOOD_MATERIALS: MaterialResolver = {
  resolve: (relPath) => ({ relPath, absolutePath: `C:/media/${relPath}`, sizeBytes: 1024 }),
  sha256: () => SOURCE_SHA,
  probe: () => ({ durationMs: 300000, width: 1080, height: 1920 }),
};

/** SPEC-10 §18 T01–T05：契约层纯函数，无数据库、无磁盘。 */

describe("canonical JSON", () => {
  it("按键名排序并保持幂等", () => {
    const a = canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } });
    const b = canonicalJson({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  });

  it("Unicode 做 NFC 归一化，同一字符两种写法哈希一致", () => {
    const composed = canonicalJson({ name: "\u00e9" });
    const decomposed = canonicalJson({ name: "e\u0301" });
    expect(composed).toBe(decomposed);
  });

  it("-0 归一化为 0", () => {
    expect(canonicalJson({ v: -0 })).toBe('{"v":0}');
  });

  it("非有限数直接拒绝", () => {
    expect(() => canonicalJson({ v: Number.POSITIVE_INFINITY })).toThrow(/非有限/);
  });

  it("同内容哈希稳定，不同内容哈希不同", () => {
    const spec = buildCepSpec();
    expect(sha256Hex(canonicalJson(spec))).toBe(sha256Hex(canonicalJson(buildCepSpec())));
    const changed = buildCepSpec();
    (changed.delivery.mp4 as { crf: number }).crf = 21;
    expect(sha256Hex(canonicalJson(spec))).not.toBe(sha256Hex(canonicalJson(changed)));
  });

  it("planId 为 plan_ + 26 位 Crockford base32", () => {
    const id = generatePlanId();
    expect(PLAN_ID_PATTERN.test(id)).toBe(true);
    expect(new Set(Array.from({ length: 200 }, () => generatePlanId())).size).toBeGreaterThan(190);
  });
});

describe("时间换算", () => {
  it("29.97 下四个取整边界", () => {
    const rate = { fpsNum: 30000, fpsDen: 1001 };
    expect(framesForMs(1000, rate)).toBe(30);
    expect(framesForMs(1001, rate)).toBe(30);
    expect(framesForMs(1017, rate)).toBe(30);
    expect(framesForMs(33, rate)).toBe(1);
  });

  it("16ms 与 17ms 分属 0 帧与 1 帧", () => {
    const rate = { fpsNum: 30000, fpsDen: 1001 };
    expect(framesForMs(16, rate)).toBe(0);
    expect(framesForMs(17, rate)).toBe(1);
  });

  it("容差按边界数线性增长（n=1/3/30 → 70/138/1056）", () => {
    const rate = { fpsNum: 30000, fpsDen: 1001 };
    expect(toleranceMs(rate, 1)).toBe(70);
    expect(toleranceMs(rate, 3)).toBe(138);
    expect(toleranceMs(rate, 30)).toBe(1056);
  });

  it("派生时间线：cursor 累加、末段结束等于总时长", () => {
    const timeline = deriveTimeline(buildCepSpec().segments as never);
    expect(timeline.map((s) => s.startMs)).toEqual([0, 30000, 60000]);
    expect(timeline.map((s) => s.endMs)).toEqual([30000, 60000, 90000]);
    expect(deriveExpectedDurationMs({ segments: buildCepSpec().segments as never, outro: null })).toBe(90000);
  });

  it("片尾计入总时长", () => {
    expect(
      deriveExpectedDurationMs({
        segments: buildCepSpec().segments as never,
        outro: { durationMs: 5000 } as never,
      })
    ).toBe(95000);
  });
});

describe("L1 契约", () => {
  it("自洽 fixture 通过解析，派生时长 90000", () => {
    const doc = parseCepDocument(buildDoc());
    expect(doc.spec.segments).toHaveLength(3);
    expect(doc.envelope.expectedDurationMs).toBe(90000);
  });

  it("缺 envelope 抛 spec_invalid", () => {
    expect(() => parseCepDocument({ schemaVersion: 1, spec: buildCepSpec() })).toThrow(DeliveryError);
    try {
      parseCepDocument({ schemaVersion: 1, spec: buildCepSpec() });
    } catch (err) {
      expect((err as DeliveryError).code).toBe("spec_invalid");
    }
  });

  it("未知 schemaVersion 抛 unsupported_schema", () => {
    try {
      parseCepDocument({ ...buildDoc(), schemaVersion: 2 });
      throw new Error("should throw");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("unsupported_schema");
    }
  });

  it("绝对路径素材被拒", () => {
    const spec = buildCepSpec();
    (spec.sources[0] as { relPath: string }).relPath = "C:/secret/source.mp4";
    try {
      parseCepSpec(spec);
      throw new Error("should throw");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("spec_invalid");
    }
  });
});

describe("L2 语义校验", () => {
  it("自洽 fixture → validated", async () => {
    const result = await validateCepDocument(parseCepDocument(buildDoc()), GOOD_MATERIALS);
    expect(result.status).toBe("validated");
    const ids = result.checks.map((check) => check.id);
    expect(ids).toContain("seg_index_contiguous");
    expect(ids).toContain("expected_duration_match");
  });

  it("段索引断档 → rejected（I1）", async () => {
    const spec = buildCepSpec();
    (spec.segments[1] as { index: number }).index = 5;
    expect((await validateCepDocument(parseCepDocument(buildDoc(spec)), GOOD_MATERIALS)).status).toBe("rejected");
  });

  it("expectedDurationMs 与派生值不符 → rejected（I2）", async () => {
    const doc = buildDoc();
    doc.envelope.expectedDurationMs = 181000;
    expect((await validateCepDocument(parseCepDocument(doc), GOOD_MATERIALS)).status).toBe("rejected");
  });

  it("continuous 段与上一段不相接 → rejected（I4）", async () => {
    const spec = buildCepSpec();
    (spec.segments[1] as Record<string, unknown>).continuity = "continuous";
    expect((await validateCepDocument(parseCepDocument(buildDoc(spec)), GOOD_MATERIALS)).status).toBe("rejected");
  });

  it("speed != 1 → rejected", async () => {
    const spec = buildCepSpec();
    (spec.segments[0] as Record<string, unknown>).speed = 2;
    expect((await validateCepDocument(parseCepDocument(buildDoc(spec)), GOOD_MATERIALS)).status).toBe("rejected");
  });

  it("片尾与非 outro 轨冲突 → rejected（H1）", async () => {
    const spec = buildCepSpec({
      outro: {
        kind: "asset",
        assetId: "a1",
        libraryId: null,
        relPath: "outro.mp4",
        assetSha256: null,
        durationMs: 5000,
        displayName: "片尾",
      },
    } as never);
    (spec.segments[0] as Record<string, unknown>).role = "outro";
    expect((await validateCepDocument(parseCepDocument(buildDoc(spec)), GOOD_MATERIALS)).status).toBe("rejected");
  });

  it("L3 素材缺失只降到 draft，不 rejected", async () => {
    const resolver = {
      resolve: () => null,
      sha256: () => null,
      probe: () => null,
    };
    const result = await validateCepDocument(parseCepDocument(buildDoc()), resolver);
    expect(result.status).toBe("draft");
    expect(result.checks.some((check) => check.id === "source_material" && check.status === "fail")).toBe(true);
  });
});

function buildDoc(spec = buildCepSpec()) {
  return {
    schemaVersion: 1 as const,
    envelope: {
      planId: generatePlanId(),
      planVersion: 1,
      createdAt: "2026-12-03T10:00:00.000Z",
      createdBy: "test",
      expectedDurationMs: deriveExpectedDurationMs({ segments: spec.segments as never, outro: spec.outro }),
      derivedFrom: { batchId: null, variantId: null, plannerVersion: "test", sourceFingerprint: "f".repeat(64) },
      supersedesPlanId: null,
    },
    spec,
  };
}
