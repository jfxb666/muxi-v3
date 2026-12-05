import { describe, expect, it } from "vitest";
import { resolveDraftNameTemplate } from "../src/main/edit-plan/canonical";
import { DeliveryError } from "../src/main/edit-plan/errors";
import type { CepSpec } from "../src/main/edit-plan/schemas";
import path from "node:path";
import { buildCepSpec } from "./helpers/cep-fixture";
import {
  buildNativeDraftVariant,
  nativeOutroFor,
  nativeSegmentsForPlan,
  nativeTemplateFor,
} from "../src/main/services/delivery-jianying-input";
import type { EditPlanView } from "../src/main/services/edit-plan-service";
import { buildCapcutTimelineSpec } from "../src/main/workflows/short-drama-batch/jianying-adapter";

/**
 * CEP → 剪映的映射必须能过**真实的编译器**。
 *
 * `buildCapcutTimelineSpec` 是不依赖剪映安装的纯函数，所以我们没有理由把
 * 「字段对不上」推迟到真机才发现——这里的每个断言都喂给真实编译器跑一遍。
 */

const ROOT = "C:/tmp/p1";

function planWith(spec: CepSpec): EditPlanView {
  return {
    id: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    projectId: "p1",
    batchId: "b1",
    variantId: "v1",
    schemaVersion: 1,
    planVersion: 1,
    specSha256: "b".repeat(64),
    expectedDurationMs: 90000,
    status: "validated",
    envelope: {
      planId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
      planVersion: 1,
      createdAt: "2026-12-04T00:00:00.000Z",
      createdBy: "tester",
      expectedDurationMs: 90000,
      derivedFrom: { batchId: "b1", variantId: "v1", plannerVersion: "test", sourceFingerprint: "c".repeat(64) },
      supersedesPlanId: null,
    },
    spec,
    checks: [],
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lockedAt: null,
    supersedesPlanId: null,
    isHead: true,
  };
}

const sizeOf = () => 1234;

describe("CEP → 剪映映射（SPEC-10 §25.18）", () => {
  it("段的时间码与适配器要求一致（durationMs === endMs - startMs）", () => {
    const segments = nativeSegmentsForPlan(planWith(buildCepSpec()), ROOT, { sizeOf });
    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatchObject({ startMs: 0, endMs: 30000, durationMs: 30000, fps: 30, fileSizeBytes: 1234 });
    for (const segment of segments) {
      expect(segment.durationMs).toBe(segment.endMs - segment.startMs);
      expect(path.isAbsolute(segment.sourcePath)).toBe(true);
    }
  });

  it("映射结果能通过真实编译器，且轨道起点按累计时长推进", () => {
    const spec = buildCepSpec();
    const segments = nativeSegmentsForPlan(planWith(spec), ROOT, { sizeOf });
    const compiled = buildCapcutTimelineSpec({
      draftName: resolveDraftNameTemplate(spec.delivery.jianying.draftNameTemplate, { variantId: "v1", planVersion: 1 }),
      displayName: spec.delivery.jianying.displayName,
      width: spec.style.canvas.width,
      height: spec.style.canvas.height,
      fps: spec.style.canvas.fpsNum / spec.style.canvas.fpsDen,
      segments,
    });
    expect(compiled.tracks).toHaveLength(1);
    const items = compiled.tracks[0].items;
    expect(items.map((item) => item.start)).toEqual([0, 30, 60]);
    expect(items.map((item) => item.duration)).toEqual([30, 30, 30]);
    expect(items.map((item) => item.sourceStart)).toEqual([0, 40, 140]);
  });

  it("静音段在草稿里按到 0，配音段不写 volume", () => {
    const spec = buildCepSpec();
    const segments = nativeSegmentsForPlan(planWith(spec), ROOT, { sizeOf }).map((segment, index) =>
      index === 1 ? { ...segment, muted: true } : segment,
    );
    const compiled = buildCapcutTimelineSpec({
      draftName: resolveDraftNameTemplate(spec.delivery.jianying.draftNameTemplate, { variantId: "v1", planVersion: 1 }),
      displayName: spec.delivery.jianying.displayName,
      width: spec.style.canvas.width,
      height: spec.style.canvas.height,
      fps: spec.style.canvas.fpsNum / spec.style.canvas.fpsDen,
      segments,
    });
    const items = compiled.tracks[0].items;
    // 静音段写 0；其它段不写，交给 capcut-cli 用默认音量 1。
    expect(items[1].volume).toBe(0);
    expect("volume" in items[0]).toBe(false);
  });

  it("计划里 audioMode=mute 的段映射成 muted", () => {
    const spec = buildCepSpec();
    const muted: CepSpec = { ...spec, segments: spec.segments.map((segment, index) => (index === 0 ? { ...segment, audioMode: "mute" as const } : segment)) };
    const segments = nativeSegmentsForPlan(planWith(muted), ROOT, { sizeOf });
    expect(segments[0].muted).toBe(true);
    expect(segments[1].muted).toBe(false);
  });

  it("草稿名来自模板时必须过适配器的命名规则", () => {
    const name = resolveDraftNameTemplate("muxi_${variantId}_v${planVersion}", { variantId: "v1", planVersion: 7 });
    expect(name).toBe("muxi_v1_v7");
    expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/);
  });

  it("片尾与模板各占一条独立轨，模板铺满主轨 + 片尾", () => {
    const spec: CepSpec = buildCepSpec({
      outro: { kind: "asset", assetId: "a1", libraryId: null, relPath: "outro/clip.mp4", assetSha256: null, durationMs: 5000, loop: false, displayName: "片尾" },
      template: { kind: "asset", assetId: "a1", libraryId: null, relPath: "template/frame.png", assetSha256: null, durationMs: 95000, loop: true, displayName: "模板" },
    });
    const segments = nativeSegmentsForPlan(planWith(spec), ROOT, { sizeOf });
    const compiled = buildCapcutTimelineSpec({
      draftName: "muxi_v1_v1",
      displayName: spec.delivery.jianying.displayName,
      width: 1080,
      height: 1920,
      fps: 30,
      segments,
      outro: nativeOutroFor(spec.outro, ROOT),
      template: nativeTemplateFor(spec.template, ROOT),
    });
    expect(compiled.tracks).toHaveLength(3);
    expect(compiled.tracks[1].name).toContain("片尾");
    expect(compiled.tracks[1].items[0]).toMatchObject({ start: 90, duration: 5 });
    // 图片模板铺满 95s 整条时间线
    expect(compiled.tracks[2].items[0]).toMatchObject({ start: 0, duration: 95, type: "photo" });
  });

  it("引用了未登记素材时明确报 source_missing，而不是让编译器报错", () => {
    const spec: CepSpec = buildCepSpec();
    const broken: CepSpec = { ...spec, segments: [{ ...spec.segments[0], assetId: "nope" }] };
    try {
      nativeSegmentsForPlan(planWith(broken), ROOT, { sizeOf });
      throw new Error("should have thrown");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("source_missing");
    }
  });

  it("字幕只在 burned_in 时透传（适配器当前不写字幕轨，但仍保留证据）", () => {
    const withCaptions: CepSpec = buildCepSpec({
      captions: { mode: "burned_in", source: "ocr", segments: [{ startMs: 0, endMs: 1000, text: "第一句" }] },
    });
    expect(nativeSegmentsForPlan(planWith(withCaptions), ROOT, { sizeOf })[0].captions).toHaveLength(1);
    expect(nativeSegmentsForPlan(planWith(buildCepSpec()), ROOT, { sizeOf })[0].captions).toBeUndefined();
  });

  it("buildNativeDraftVariant 一次给出适配器需要的全部字段", () => {
    const spec = buildCepSpec();
    const variant = buildNativeDraftVariant(planWith(spec), ROOT, { sizeOf });
    expect(variant.id).toBe("v1");
    expect(variant.title).toBe(spec.delivery.jianying.displayName);
    expect(variant.segments).toHaveLength(3);
    expect(variant.outro).toBeUndefined();
    expect(variant.template).toBeUndefined();
  });
});
