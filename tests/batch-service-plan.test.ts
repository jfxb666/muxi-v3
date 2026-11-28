import fs from "node:fs";
import { validateVariant } from "../src/main/services/variant-validator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

// C-05：批次方案生成事务保护测试。mock getDatabase 单例（沿用 plan-service 测试模式）。
const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

import { generateBatchPlan, listVariants } from "../src/main/services/batch-service";

const PROJECT_ID = "a1000000-1111-4111-8111-111111111111";
const ASSET_ID = "a1000000-2222-4222-8222-222222222222";
const BATCH_ID = "a1000000-3333-4333-8333-333333333333";
const OLD_VARIANT_ID = "a1000000-4444-4444-8444-444444444444";
const OLD_SEGMENT_ID = "a1000000-5555-4555-8555-555555555555";
const CANDIDATE_ID = "a1000000-6666-4666-8666-666666666666";
const OLD_CANDIDATE_ID = "a1000000-7777-4777-8777-777777777777";
const OLD_ASSET_ID = "a1000000-8888-4888-8888-888888888888";

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  state.db = db;

  db.prepare(
    "INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)"
  ).run(PROJECT_ID, "C05 事务测试项目", "C:\\tmp\\c05");
  db.prepare(
    "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 60000, 640, 360, 25, 1, 'available')"
  ).run(ASSET_ID, PROJECT_ID, "C:\\tmp\\c05\\v.mp4");
  // 35s 已审核 + verified 候选（时长落在批次 30–60s 区间内，可成功生成）。
  db.prepare(
    "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, review_status, evidence_status) VALUES (?, ?, ?, 0, 35000, 'approved', 'verified')"
  ).run(CANDIDATE_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    "INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec, duration_tolerance_sec) VALUES (?, ?, 'C05 批次', 1, 30, 60, 30)"
  ).run(BATCH_ID, PROJECT_ID);
  // 旧方案来自另一素材，且已退出候选池；新轮次只基于当前可用候选生成。
  db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 60000, 640, 360, 25, 1, 'available')").run(OLD_ASSET_ID, PROJECT_ID, "C:\\tmp\\c05\\old.mp4");
  db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, review_status, evidence_status) VALUES (?, ?, ?, 0, 25000, 'rejected', 'verified')").run(OLD_CANDIDATE_ID, OLD_ASSET_ID, PROJECT_ID);
  db.prepare(
    "INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status) VALUES (?, ?, 'auto', '旧方案', '', '', 'ready', 'valid')"
  ).run(OLD_VARIANT_ID, BATCH_ID);
  db.prepare(
    "INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, 0, 'body', 0, 25000)"
  ).run(OLD_SEGMENT_ID, OLD_VARIANT_ID, OLD_CANDIDATE_ID);
});

afterEach(() => {
  state.db = null;
  db.close();
});

function seedShortCandidate(): void {
  // SPEC-09：连续模型只要求"开头 + 总时长"，3s 候选可以靠整段连续补满 30s，
  // 所以改成"全部素材加起来也不够批次下限"来制造零结果路径。
  db.prepare("UPDATE assets SET duration_ms = 8000").run();
  db.prepare("UPDATE batches SET duration_min_sec = 30, duration_max_sec = 30, duration_tolerance_sec = 0 WHERE id = ?").run(BATCH_ID);
  db.prepare(
    "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, review_status, evidence_status) VALUES ('a1000000-7777-4777-8777-777777777771', ?, ?, 0, 3000, 'approved', 'verified')"
  ).run(ASSET_ID, PROJECT_ID);
  // 35s 候选改为驳回，使唯一可用的是 3s 候选。
  db.prepare(
    "UPDATE candidates SET review_status = 'rejected' WHERE id = ?"
  ).run(CANDIDATE_ID);
}

describe("C-05 batch plan generation transaction", () => {

  it("accepts a configured duration overshoot with a warning and rejects beyond tolerance", () => {
    db.prepare("UPDATE assets SET duration_ms = 120000 WHERE id = ?").run(OLD_ASSET_ID);
    db.prepare("UPDATE variant_segments SET start_ms = 0, end_ms = 65000 WHERE id = ?").run(OLD_SEGMENT_ID);
    db.prepare("UPDATE candidates SET review_status = 'approved' WHERE id = ?").run(OLD_CANDIDATE_ID);

    const withinTolerance = validateVariant(OLD_VARIANT_ID);
    expect(withinTolerance.ok, withinTolerance.errors.join("；")).toBe(true);
    expect(withinTolerance.warnings.some((warning) => warning.includes("容忍范围内"))).toBe(true);

    db.prepare("UPDATE variant_segments SET end_ms = 95000 WHERE id = ?").run(OLD_SEGMENT_ID);
    const beyondTolerance = validateVariant(OLD_VARIANT_ID);
    expect(beyondTolerance.ok).toBe(false);
    expect(beyondTolerance.errors.some((error) => error.includes("超过上限及容忍值"))).toBe(true);
  });

  it("appends a new plan on success and preserves previous variants and segments", () => {
    const result = generateBatchPlan(BATCH_ID);
    expect(result.ok).toBe(true);

    const oldVariant = db.prepare("SELECT id, plan_status FROM variants WHERE id = ?").get(OLD_VARIANT_ID) as { id: string; plan_status: string };
    expect(oldVariant).toEqual({ id: OLD_VARIANT_ID, plan_status: "valid" });
    const oldSegment = db.prepare("SELECT candidate_id, start_ms, end_ms FROM variant_segments WHERE id = ?").get(OLD_SEGMENT_ID) as { candidate_id: string; start_ms: number; end_ms: number };
    expect(oldSegment).toEqual({ candidate_id: OLD_CANDIDATE_ID, start_ms: 0, end_ms: 25000 });
    const newVariants = db.prepare("SELECT COUNT(*) AS c FROM variants WHERE batch_id = ?").get(BATCH_ID) as { c: number };
    expect(newVariants.c).toBeGreaterThanOrEqual(2);
    const listed = listVariants(BATCH_ID);
    const generated = listed.filter((variant) => variant.id !== OLD_VARIANT_ID);
    expect(generated).toHaveLength(1);
    expect(generated[0].plan_run_id).toBeTruthy();
    expect(generated[0].planner_type).toBe("standard");
    expect(generated[0].plan_run_created_at).toBeTruthy();
    const segments = db.prepare(
      "SELECT COUNT(*) AS c FROM variant_segments vs JOIN variants v ON v.id = vs.variant_id WHERE v.batch_id = ?"
    ).get(BATCH_ID) as { c: number };
    expect(segments.c).toBeGreaterThanOrEqual(1);
    const batch = db.prepare("SELECT status, estimated_capacity_max FROM batches WHERE id = ?").get(BATCH_ID) as { status: string; estimated_capacity_max: number };
    expect(batch.status).toBe("ready_to_render");
    expect(batch.estimated_capacity_max).toBe(2);
  });

  it("does not regenerate a duplicate composition in a later planning round", () => {
    // SPEC-09：连续模型下时长决定区间，固定 30s 才能让第二轮产出与第一轮同一段内容。
    db.prepare("UPDATE batches SET duration_min_sec = 30, duration_max_sec = 30, duration_tolerance_sec = 0, strategy = '强钩子开场' WHERE id = ?").run(BATCH_ID);
    const first = generateBatchPlan(BATCH_ID);
    expect(first.ok).toBe(true);
    const afterFirst = db.prepare("SELECT COUNT(*) AS c FROM variants WHERE batch_id = ?").get(BATCH_ID) as { c: number };
    expect(afterFirst.c).toBe(2);

    const second = generateBatchPlan(BATCH_ID);
    expect(second.ok).toBe(false);
    expect(second.variantCount).toBe(0);
    const afterSecond = db.prepare("SELECT COUNT(*) AS c FROM variants WHERE batch_id = ?").get(BATCH_ID) as { c: number };
    expect(afterSecond.c).toBe(2);
    const runs = db.prepare("SELECT COUNT(*) AS c FROM variant_plan_runs WHERE batch_id = ?").get(BATCH_ID) as { c: number };
    expect(runs.c).toBe(1);
  });
  it("rolls back and preserves the previous plan when zero variants are generated", () => {
    seedShortCandidate();
    const result = generateBatchPlan(BATCH_ID);
    expect(result.ok).toBe(false);
    expect(result.variantCount).toBe(0);

    // 旧方案、旧片段与批次状态必须保持事务前原样（不得清空历史方案）。
    const oldVariant = db.prepare("SELECT id, plan_status FROM variants WHERE id = ?").get(OLD_VARIANT_ID) as { id: string; plan_status: string };
    expect(oldVariant?.id).toBe(OLD_VARIANT_ID);
    expect(oldVariant.plan_status).toBe("valid");
    const oldSegments = db.prepare("SELECT COUNT(*) AS c FROM variant_segments WHERE variant_id = ?").get(OLD_VARIANT_ID) as { c: number };
    expect(oldSegments.c).toBe(1);
    const batch = db.prepare("SELECT status, estimated_capacity_max FROM batches WHERE id = ?").get(BATCH_ID) as { status: string; estimated_capacity_max: number | null };
    expect(batch.status).toBe("planning");
    expect(batch.estimated_capacity_max).toBeNull();
  });

  it("never creates a plan whose source boundaries would be violated", () => {
    // SPEC-09：expandToDuration 会把区间夹在素材时长内，越界片段在生成阶段就不存在了，
    // 所以这里断言"不生成越界方案、旧方案原样保留"，而不是事后靠校验回滚。
    db.prepare("UPDATE assets SET duration_ms = 10000 WHERE id = ?").run(ASSET_ID);
    db.prepare("UPDATE assets SET availability_status = 'missing' WHERE id = ?").run(OLD_ASSET_ID);
    db.prepare("UPDATE batches SET duration_min_sec = 30, duration_max_sec = 30, duration_tolerance_sec = 0 WHERE id = ?").run(BATCH_ID);
    const result = generateBatchPlan(BATCH_ID);
    expect(result.ok).toBe(false);
    expect(result.variantCount).toBe(0);
    const oldVariant = db.prepare("SELECT id, plan_status FROM variants WHERE id = ?").get(OLD_VARIANT_ID) as { id: string; plan_status: string };
    expect(oldVariant).toEqual({ id: OLD_VARIANT_ID, plan_status: "valid" });
    const oldSegment = db.prepare("SELECT candidate_id, start_ms, end_ms FROM variant_segments WHERE id = ?").get(OLD_SEGMENT_ID) as { candidate_id: string; start_ms: number; end_ms: number };
    expect(oldSegment).toEqual({ candidate_id: OLD_CANDIDATE_ID, start_ms: 0, end_ms: 25000 });
    const count = db.prepare("SELECT COUNT(*) AS c FROM variants WHERE batch_id = ?").get(BATCH_ID) as { c: number };
    expect(count.c).toBe(1);
  });
  it("rolls back when segment insertion fails mid-generation (trigger fault injection)", () => {
    // 注入：variant_segments 插入一律中止（模拟写库失败）。
    db.prepare(
      "CREATE TRIGGER c05_fail_segments BEFORE INSERT ON variant_segments BEGIN SELECT RAISE(ABORT, 'C-05 injected failure'); END;"
    ).run();
    let thrown: unknown = null;
    try {
      generateBatchPlan(BATCH_ID);
    } catch (err) {
      thrown = err;
    }
    db.prepare("DROP TRIGGER c05_fail_segments").run();
    expect(thrown).not.toBeNull();

    // 回滚后：旧方案、旧片段、批次状态逐项保持事务前原样。
    const oldVariant = db.prepare("SELECT id, plan_status FROM variants WHERE id = ?").get(OLD_VARIANT_ID) as { id: string; plan_status: string };
    expect(oldVariant?.id).toBe(OLD_VARIANT_ID);
    expect(oldVariant.plan_status).toBe("valid");
    const oldSegments = db.prepare(
      "SELECT candidate_id, order_index, start_ms, end_ms FROM variant_segments WHERE id = ?"
    ).get(OLD_SEGMENT_ID) as { candidate_id: string; order_index: number; start_ms: number; end_ms: number };
    expect(oldSegments.candidate_id).toBe(OLD_CANDIDATE_ID);
    expect(oldSegments.order_index).toBe(0);
    expect(oldSegments.start_ms).toBe(0);
    expect(oldSegments.end_ms).toBe(25000);
    const batch = db.prepare("SELECT status FROM batches WHERE id = ?").get(BATCH_ID) as { status: string };
    expect(batch.status).toBe("planning");
    const newVariants = db.prepare("SELECT COUNT(*) AS c FROM variants WHERE batch_id = ?").get(BATCH_ID) as { c: number };
    expect(newVariants.c).toBe(1);
  });
});
