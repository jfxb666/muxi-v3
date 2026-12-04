import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlansFromBatch } from "../src/main/services/edit-plan-service";

const SHA = "b".repeat(64);

let db: DatabaseSync;

function seedAsset(id: string): void {
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, file_size_bytes, availability_status)
     VALUES (?, 'p1', ?, ?, 30000, 1080, 1920, 30, 1, 1000, 'available')`
  ).run(id, "C:/tmp/p1/media/" + id + ".mp4", SHA);
}

function seedBatch(id: string): void {
  db.prepare(
    `INSERT INTO batches (id, project_id, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, strategy, status)
     VALUES (?, 'p1', 2, 1, 20, 30, 180, 0.6, 0.9, 'hook_first', 'draft')`
  ).run(id);
}

function seedVariant(batchId: string, id: string, status: string, withSegments = true): void {
  db.prepare(
    `INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES (?, ?, 'hook_first', ?, ?, 'pending_validation')`
  ).run(id, batchId, id + " 标题", status);
  if (!withSegments) return;
  db.prepare(
    `INSERT INTO variant_segments (id, variant_id, asset_id, order_index, role, start_ms, end_ms)
     VALUES (?, ?, 'a1', 0, 'hook', 0, 30000)`
  ).run(id + "-seg", id);
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  seedAsset("a1");
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("批量派生 CEP", () => {
  it("为每个就绪方案各生成一条，并保留顺序", () => {
    seedBatch("b1");
    seedVariant("b1", "v1", "ready");
    seedVariant("b1", "v2", "ready");

    const outcome = createEditPlansFromBatch({ batchId: "b1", createdBy: "tester" });
    expect(outcome.created.map((plan) => plan.variantId)).toEqual(["v1", "v2"]);
    expect(outcome.skipped).toEqual([]);
    expect(outcome.failed).toEqual([]);
  });

  it("已有可用版本的方案被跳过，并说明去哪个版本上改", () => {
    seedBatch("b1");
    seedVariant("b1", "v1", "ready");
    const first = createEditPlansFromBatch({ batchId: "b1", createdBy: "tester" });

    const second = createEditPlansFromBatch({ batchId: "b1", createdBy: "tester" });
    expect(second.created).toEqual([]);
    expect(second.skipped).toHaveLength(1);
    expect(second.skipped[0]?.reason).toBe("already_planned");
    expect(second.skipped[0]?.detail).toContain(first.created[0]!.id);
  });

  it("未就绪的方案不派生，也不当成失败", () => {
    seedBatch("b1");
    seedVariant("b1", "v1", "draft");

    const outcome = createEditPlansFromBatch({ batchId: "b1", createdBy: "tester" });
    expect(outcome.created).toEqual([]);
    expect(outcome.skipped[0]?.reason).toBe("variant_not_ready");
    expect(outcome.skipped[0]?.detail).toContain("draft");
    expect(outcome.failed).toEqual([]);
  });

  it("一条坏掉不拖累其余：坏的那个进 failed，好的照样落库", () => {
    seedBatch("b1");
    seedVariant("b1", "v1", "ready");
    seedVariant("b1", "v2", "ready", false);
    seedVariant("b1", "v3", "ready");

    const outcome = createEditPlansFromBatch({ batchId: "b1", createdBy: "tester" });
    expect(outcome.created.map((plan) => plan.variantId)).toEqual(["v1", "v3"]);
    expect(outcome.failed).toHaveLength(1);
    expect(outcome.failed[0]).toMatchObject({ variantId: "v2", code: "invalid_input" });
    expect(outcome.failed[0]?.message).toContain("片段");
  });

  it("不可用的素材让该方案失败，但错误码说清是素材而不是 spec", () => {
    db.prepare("UPDATE assets SET availability_status = 'missing' WHERE id = 'a1'").run();
    seedBatch("b1");
    seedVariant("b1", "v1", "ready");

    const outcome = createEditPlansFromBatch({ batchId: "b1", createdBy: "tester" });
    expect(outcome.created).toEqual([]);
    expect(outcome.failed[0]?.code).toBe("source_missing");
  });

  it("批次不存在时不抛错，返回空结果（界面可以照常渲染）", () => {
    expect(createEditPlansFromBatch({ batchId: "nope", createdBy: "tester" })).toEqual({
      created: [],
      skipped: [],
      failed: [],
    });
  });
});
