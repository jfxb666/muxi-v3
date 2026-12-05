import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

/** 片尾/模板进草稿目录，体量必须一起算（§26.99）。 */
const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { batchDraftFootprint } = await import("../src/main/services/draft-footprint-service");

const MB = 1024 * 1024;

function seed(db: DatabaseSync) {
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    "C:/tmp/p1",
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
  db.prepare(
    "INSERT INTO batches (id, project_id, name, strategy, target_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).run("b1", "p1", "批次", "standard", 3, 45, 180, 0.5, 0.4, "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
  db.prepare("INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?,?,?,?)").run("v1", "b1", "standard", "v1");
  const asset = db.prepare(
    "INSERT INTO assets (id, project_id, source_path, content_hash, file_size_bytes, has_audio, availability_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)"
  );
  asset.run("a1", "p1", "C:/tmp/p1/a1.mp4", "h1", 100 * MB, 1, "available", "x", "x");
  asset.run("o1", "p1", "C:/tmp/p1/o1.mp4", "h2", 5 * MB, 1, "available", "x", "x");
  asset.run("t1", "p1", "C:/tmp/p1/t1.mp4", "h3", 2 * MB, 0, "available", "x", "x");
}

function seedPlan(db: DatabaseSync, spec: unknown) {
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run("p1-v1", "p1", "b1", "v1", 1, 1, "sha", JSON.stringify(spec), "{}", 30_000, "validated", "t", "x", "x");
}

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seed(db);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
});

describe("草稿足迹要算上片尾与模板", () => {
  it("片尾/模板素材的体量计入 mediaBytes", () => {
    seedPlan(testState.db!, {
      sources: [{ assetId: "a1" }],
      outro: { assetId: "o1" },
      template: { assetId: "t1" },
    });
    const footprint = batchDraftFootprint("b1");
    expect(footprint.plans).toHaveLength(1);
    expect(footprint.model.currentMediaBytes).toBe(107 * MB);
    // 三条素材、每条的 sha 都不同 → 并集也是 107MB（没有共享就没有节省）。
    expect(footprint.model.mergedMediaBytes).toBe(107 * MB);
  });

  it("同一素材既在 sources 又是片尾 → 只算一次", () => {
    seedPlan(testState.db!, { sources: [{ assetId: "a1" }], outro: { assetId: "a1" }, template: null });
    const footprint = batchDraftFootprint("b1");
    expect(footprint.model.currentMediaBytes).toBe(100 * MB);
  });
});
