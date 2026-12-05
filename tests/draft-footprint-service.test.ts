import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { batchDraftFootprint } = await import("../src/main/services/draft-footprint-service");

const MB = 1024 * 1024;

function seedProject(db: DatabaseSync) {
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    "C:/tmp/p1",
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

function seedBatch(db: DatabaseSync) {
  db.prepare("INSERT INTO batches (id, project_id, name, strategy, target_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(
    "b1",
    "p1",
    "批次",
    "standard",
    3,
    45,
    180,
    0.5,
    0.4,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

function seedVariant(db: DatabaseSync, id: string) {
  db.prepare("INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?,?,?,?)").run(id, "b1", "standard", id);
}

function seedAsset(db: DatabaseSync, id: string, hash: string, size: number | null) {
  db.prepare(
    "INSERT INTO assets (id, project_id, source_path, content_hash, file_size_bytes, has_audio, availability_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)"
  ).run(id, "p1", `C:/tmp/p1/${id}.mp4`, hash, size, 1, "available", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
}

function seedPlan(db: DatabaseSync, id: string, variantId: string, version: number, assetIds: string[], status = "validated") {
  const spec = {
    sources: assetIds.map((assetId) => ({ assetId })),
  };
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    "p1",
    "b1",
    variantId,
    1,
    version,
    "0".repeat(64),
    JSON.stringify(spec),
    JSON.stringify({ planId: id }),
    60000,
    status,
    "test",
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

describe("批次草稿足迹：从库里的字节数算（§26.11）", () => {
  beforeEach(() => {
    testState.db = new DatabaseSync(":memory:");
    runMigrations(testState.db);
    seedProject(testState.db);
    seedBatch(testState.db);
    seedVariant(testState.db, "v1");
    seedVariant(testState.db, "v2");
    seedVariant(testState.db, "v9");
  });

  afterEach(() => {
    testState.db?.close();
    testState.db = null;
  });

  it("同一方案只算最新版本，跨方案按 sha 去重算并集", () => {
    const db = testState.db!;
    seedAsset(db, "a1", "ha1", 100 * MB);
    seedAsset(db, "a2", "ha2", 200 * MB);
    seedPlan(db, "plan_a_v1", "v1", 1, ["a1", "a2"]);
    seedPlan(db, "plan_a_v2", "v1", 2, ["a1", "a2"]);
    seedPlan(db, "plan_b_v1", "v2", 1, ["a1"]);

    const footprint = batchDraftFootprint("b1");
    // v1 被 v2 取代，不参与：p1 取 v2，p2 取自己。
    expect(footprint.plans.map((plan) => plan.planId).sort()).toEqual(["plan_a_v2", "plan_b_v1"]);
    expect(footprint.model.plans).toBe(2);
    expect(footprint.model.currentMediaBytes).toBe(400 * MB);
    // 并集：ha1 100 + ha2 200
    expect(footprint.model.mergedMediaBytes).toBe(300 * MB);
    expect(footprint.model.savedBytes).toBe(100 * MB);
  });

  it("缺文件大小不算字节，但要报条数（不把偏小的数字当全貌）", () => {
    const db = testState.db!;
    seedAsset(db, "a1", "ha1", 100 * MB);
    seedAsset(db, "a2", "ha2", null);
    seedPlan(db, "plan_a", "v1", 1, ["a1", "a2"]);

    const footprint = batchDraftFootprint("b1");
    expect(footprint.model.currentMediaBytes).toBe(100 * MB);
    expect(footprint.missingSizeAssets).toBe(1);
  });

  it("被取代与未校验的方案不计入：它们不会建草稿", () => {
    const db = testState.db!;
    seedAsset(db, "a1", "ha1", 100 * MB);
    seedPlan(db, "plan_a", "v1", 1, ["a1"], "superseded");
    seedPlan(db, "plan_b", "v2", 1, ["a1"], "draft");

    const footprint = batchDraftFootprint("b1");
    expect(footprint.model.plans).toBe(0);
    expect(footprint.empty).toBe(false);
  });

  it("spec 坏掉时不瞎算：视为没有素材并标 empty", () => {
    const db = testState.db!;
    seedAsset(db, "a1", "ha1", 100 * MB);
    db.prepare(
      `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run("plan_bad", "p1", "b1", "v9", 1, 1, "0".repeat(64), "{not json", "{}", 60000, "validated", "t", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");

    const footprint = batchDraftFootprint("b1");
    expect(footprint.model.plans).toBe(1);
    expect(footprint.empty).toBe(true);
  });
});
