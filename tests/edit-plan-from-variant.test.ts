import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { buildCepSpecFromVariant } from "../src/main/edit-plan/from-variant";
import { createEditPlan, createEditPlanFromVariant, getEditPlan, lockEditPlan } from "../src/main/services/edit-plan-service";

/**
 * 「从方案生成 CEP」的回归（SPEC-10 §16 的缺口）。
 *
 * 重点不是 happy path，而是：缺指纹/素材不可用/总时长越界这三种情况必须
 * 明确报错或明确告警，不能悄悄拿默认值编一份看起来正常的 CEP。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const VARIANT_ID = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(64);

let db: DatabaseSync;

function seedAsset(id: string, overrides: Record<string, unknown> = {}): void {
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    PROJECT_ID,
    `C:/tmp/p1/media/${id}.mp4`,
    ("contentHash" in overrides ? (overrides.contentHash as string | null) : SHA),
    (overrides.durationMs as number | null) ?? 300_000,
    (overrides.width as number | null) ?? 1080,
    (overrides.height as number | null) ?? 1920,
    (overrides.fps as number | null) ?? 30,
    (overrides.hasAudio as number) ?? 1,
    (overrides.availabilityStatus as string) ?? "available"
  );
}

function seedBatch(variantTitle = "第一组 A"): void {
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '测试批次', 10, 30, 180)`
  ).run(BATCH_ID, PROJECT_ID);
  db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', ?)`).run(
    VARIANT_ID,
    BATCH_ID,
    variantTitle
  );
}

function seedSegments(rows: Array<{ assetId: string; startMs: number; endMs: number; role?: string }>): void {
  const insert = db.prepare(
    `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`
  );
  rows.forEach((row, index) => {
    insert.run(`s${index}`, VARIANT_ID, row.assetId, index, row.role ?? "body", row.startMs, row.endMs);
  });
}

function seedTranscript(assetId: string, rows: Array<{ startMs: number; endMs: number; text: string }>): void {
  const insert = db.prepare(
    `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text, confidence, source) VALUES (?, ?, ?, 'transcript', ?, ?, ?, '0.9', 'whisper')`,
  );
  rows.forEach((row, index) => {
    insert.run(`e-${assetId}-${index}`, PROJECT_ID, assetId, row.startMs, row.endMs, row.text);
  });
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  seedBatch();
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("buildCepSpecFromVariant", () => {
  it("两段同素材且首尾相接 → 第二段标 continuous，sources 去重", () => {
    seedAsset("a1");
    seedSegments([
      { assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" },
      { assetId: "a1", startMs: 30_000, endMs: 60_000 },
      { assetId: "a1", startMs: 100_000, endMs: 120_000, role: "ending" },
    ]);

    const derived = buildCepSpecFromVariant(VARIANT_ID);
    expect(derived.spec.sources).toHaveLength(1);
    expect(derived.spec.segments.map((segment) => segment.continuity)).toEqual([
      "hard_cut",
      "continuous",
      "hard_cut",
    ]);
    expect(derived.spec.segments.map((segment) => segment.role)).toEqual(["hook", "body", "ending"]);
    expect(derived.spec.segments.map((segment) => segment.index)).toEqual([0, 1, 2]);
    // relPath 必须是项目内相对路径（I11 不允许绝对路径）
    expect(derived.spec.sources[0]!.relPath).toBe("media/a1.mp4");
  });

  it("总时长 120s 在批次区间 [30,180]s 内 → 无时长告警", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 60_000 }, { assetId: "a1", startMs: 60_000, endMs: 120_000 }]);
    const derived = buildCepSpecFromVariant(VARIANT_ID);
    expect(derived.warnings.join("|")).not.toContain("不在批次区间");
  });

  it("总时长 20s 低于下限 → 只告警，不改片段", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 20_000 }]);
    const derived = buildCepSpecFromVariant(VARIANT_ID);
    expect(derived.warnings.some((warning) => warning.includes("不在批次区间"))).toBe(true);
    expect(derived.spec.segments).toHaveLength(1);
  });

  it("素材缺 SHA-256 指纹 → 报 source_hash_mismatch，不编造", () => {
    seedAsset("a1", { contentHash: null });
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 60_000 }]);
    expect(() => buildCepSpecFromVariant(VARIANT_ID)).toThrowError(/SHA-256/);
  });

  it("素材不可用 → 报 source_missing", () => {
    seedAsset("a1", { availabilityStatus: "missing" });
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 60_000 }]);
    expect(() => buildCepSpecFromVariant(VARIANT_ID)).toThrowError(/不可用/);
  });

  it("素材在项目目录之外 → 拒绝生成（CEP 不允许绝对路径）", () => {
    db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio)
       VALUES ('a-out', ?, 'D:/elsewhere/x.mp4', ?, 300000, 1080, 1920, 30, 1)`
    ).run(PROJECT_ID, SHA);
    seedSegments([{ assetId: "a-out", startMs: 0, endMs: 60_000 }]);
    expect(() => buildCepSpecFromVariant(VARIANT_ID)).toThrowError(/项目目录内/);
  });

  it("方案没有片段 → invalid_input", () => {
    expect(() => buildCepSpecFromVariant(VARIANT_ID)).toThrowError(/还没有任何片段/);
  });
});

describe("createEditPlanFromVariant：生成即校验", () => {
  it("合法方案 → 计划落库且 L2 通过（validated）", () => {
    seedAsset("a1");
    seedSegments([
      { assetId: "a1", startMs: 0, endMs: 40_000, role: "hook" },
      { assetId: "a1", startMs: 40_000, endMs: 80_000, role: "ending" },
    ]);
    const { plan } = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "tester" });
    expect(plan.status).toBe("validated");
    expect(plan.variantId).toBe(VARIANT_ID);
    expect(plan.expectedDurationMs).toBe(80_000);
  });

  it("基于已锁定版本改一版：生成 v2，旧版转 superseded 且内容哈希不变", () => {
    seedAsset("a1");
    seedSegments([
      { assetId: "a1", startMs: 0, endMs: 40_000, role: "hook" },
      { assetId: "a1", startMs: 40_000, endMs: 80_000, role: "ending" },
    ]);
    const first = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "tester" }).plan;
    const locked = lockEditPlan({ editPlanId: first.id });

    const revised = createEditPlanFromVariant({
      variantId: VARIANT_ID,
      createdBy: "tester",
      supersedesPlanId: locked.id,
    }).plan;

    expect(revised.planVersion).toBe(2);
    expect(revised.supersedesPlanId).toBe(locked.id);
    expect(revised.status).toBe("validated");
    // 旧版保留为审计记录：从「已批准」变成「被取代」，但批准时间与内容哈希还在。
    const previous = getEditPlan(locked.id);
    expect(previous.status).toBe("superseded");
    expect(previous.lockedAt).toBe(locked.lockedAt);
    expect(previous.specSha256).toBe(locked.specSha256);
  });

  it("总时长越界 → 计划仍落库但为 rejected（说明原因在 checks 里）", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 20_000 }]);
    const { plan } = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "tester" });
    expect(plan.status).toBe("rejected");
    const failed = plan.checks.filter((check) => check.status === "fail");
    expect(failed.length).toBeGreaterThan(0);
  });
});

describe("字幕（captions）", () => {
  it("把转写证据按片段裁剪成时间线相对字幕，标注为校对用而非烧录", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 10_000, endMs: 40_000, role: "hook" }]);
    seedTranscript("a1", [
      { startMs: 11_000, endMs: 12_500, text: "第一句" },
      { startMs: 20_000, endMs: 21_000, text: "第二句" },
      { startMs: 45_000, endMs: 46_000, text: "片段之外" },
    ]);

    const result = buildCepSpecFromVariant(VARIANT_ID);
    expect(result.spec.captions.mode).toBe("oversight_only");
    expect(result.spec.captions.source).toBe("ocr");
    expect(result.spec.captions.segments).toEqual([
      { startMs: 1000, endMs: 2500, text: "第一句" },
      { startMs: 10_000, endMs: 11_000, text: "第二句" },
    ]);
  });

  it("有音轨但没有转写 → 字幕留空并告警，不假装有字幕", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" }]);

    const result = buildCepSpecFromVariant(VARIANT_ID);
    expect(result.spec.captions.mode).toBe("none");
    expect(result.spec.captions.segments).toEqual([]);
    expect(result.warnings.some((warning) => warning.includes("没有可用的转写片段"))).toBe(true);
  });

  it("字幕越界会被校验层拦成 rejected（映射错误要显形）", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" }]);
    const plan = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "test" });
    expect(plan.plan.status).toBe("validated");

    const broken = { ...plan.plan.spec };
    broken.captions = { ...broken.captions, segments: [{ startMs: 0, endMs: 999_999, text: "长字幕" }] };
    const created = createEditPlan({
      projectId: PROJECT_ID,
      batchId: BATCH_ID,
      variantId: VARIANT_ID,
      spec: broken,
      createdBy: "test",
    });
    expect(created.status).toBe("rejected");
    expect(created.checks.some((check) => check.id === "captions_bounds" && check.status === "fail")).toBe(true);
  });
});


describe("烧录意图（§25.125）", () => {
  it("勾选烧录 + 有字幕 → CEP 写 burned_in", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" }]);
    seedTranscript("a1", [{ startMs: 1_000, endMs: 2_000, text: "一句话" }]);
    const result = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "test", burnCaptions: true });
    expect(result.plan.spec.captions.mode).toBe("burned_in");
    expect(result.plan.spec.captions.segments).toHaveLength(1);
  });

  it("勾选烧录但没有字幕 → 不改写（否则声明了没发生的事）", () => {
    seedAsset("a1");
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" }]);
    const result = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "test", burnCaptions: true });
    expect(result.plan.spec.captions.mode).toBe("none");
  });
});
