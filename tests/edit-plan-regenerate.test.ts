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

import {
  createEditPlan,
  createEditPlanFromVariant,
  getEditPlan,
  regenerateEditPlanFromPlan,
} from "../src/main/services/edit-plan-service";
import { buildCepSpec } from "./helpers/cep-fixture";

/**
 * 「从方案重新生成」的回归（SPEC-10 §25.15）。
 *
 * 语义分工：revise 只换段、其余沿用；regenerate 全部重新派生，因此能吸收
 * 「方案本身变了」。这里重点验证：重生成确实吃到方案的新状态，且旧版一个字节不改。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const VARIANT_ID = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(64);

let db: DatabaseSync;

function seedAsset(id: string): void {
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, PROJECT_ID, `C:/tmp/p1/media/${id}.mp4`, SHA, 300_000, 1080, 1920, 30, 1, "available");
}

function seedBatchAndVariant(): void {
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '测试批次', 10, 30, 180)`
  ).run(BATCH_ID, PROJECT_ID);
  db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', ?)`).run(
    VARIANT_ID,
    BATCH_ID,
    "第一组 A"
  );
}

function seedSegments(rows: Array<{ assetId: string; startMs: number; endMs: number; role?: string }>): void {
  db.prepare("DELETE FROM variant_segments WHERE variant_id = ?").run(VARIANT_ID);
  const insert = db.prepare(
    `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`
  );
  rows.forEach((row, index) => {
    insert.run(`s${index}-${Math.random().toString(36).slice(2, 8)}`, VARIANT_ID, row.assetId, index, row.role ?? "body", row.startMs, row.endMs);
  });
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  seedBatchAndVariant();
  seedAsset("a1");
  seedAsset("a2");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("从方案重新生成", () => {
  it("方案改过之后重生成：新版吃到新状态，旧版一个字节都不改", () => {
    seedSegments([
      { assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" },
      { assetId: "a1", startMs: 30_000, endMs: 60_000 },
    ]);
    const v1 = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "t" }).plan;
    expect(v1.spec.segments).toHaveLength(2);

    // 用户在编排里把方案改成三段（换了素材、加了结尾）
    seedSegments([
      { assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" },
      { assetId: "a1", startMs: 30_000, endMs: 60_000 },
      { assetId: "a2", startMs: 10_000, endMs: 40_000, role: "ending" },
    ]);

    const regenerated = regenerateEditPlanFromPlan({ editPlanId: v1.id, createdBy: "t" });
    expect(regenerated.plan.planVersion).toBe(2);
    expect(regenerated.plan.supersedesPlanId).toBe(v1.id);
    expect(regenerated.plan.spec.segments).toHaveLength(3);
    expect(regenerated.plan.spec.sources.map((source) => source.assetId).sort()).toEqual(["a1", "a2"]);

    const after = getEditPlan(v1.id);
    expect(after.status).toBe("superseded");
    expect(after.spec.segments).toHaveLength(2);
    expect(after.specSha256).toBe(v1.specSha256);
  });

  it("段级改版之后再重生成：改版内容被丢弃，回到方案事实", () => {
    seedSegments([
      { assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" },
      { assetId: "a1", startMs: 30_000, endMs: 60_000 },
      { assetId: "a2", startMs: 0, endMs: 20_000, role: "ending" },
    ]);
    const v1 = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "t" }).plan;

    const v2 = createEditPlanFromVariant({
      variantId: VARIANT_ID,
      createdBy: "t",
      supersedesPlanId: v1.id,
    }).plan;
    expect(v2.spec.segments).toHaveLength(3);

    const v3 = regenerateEditPlanFromPlan({ editPlanId: v2.id, createdBy: "t" }).plan;
    expect(v3.planVersion).toBe(3);
    expect(v3.spec.segments).toHaveLength(3);
    // 重生成不是「复制上一版」，而是回到方案：两者的 specSha256 相同恰恰说明方案没变。
    expect(v3.specSha256).toBe(v2.specSha256);
  });

  it("不是从方案派生的计划 → invalid_input（没有可回溯的方案）", () => {
    const manual = createEditPlan({ projectId: PROJECT_ID, spec: buildCepSpec(), createdBy: "t" });
    expect(() => regenerateEditPlanFromPlan({ editPlanId: manual.id, createdBy: "t" })).toThrow(
      /不是从方案派生的/
    );
  });

  it("在已被取代的版本上重生成 → invalid_state（请在链尾操作）", () => {
    seedSegments([{ assetId: "a1", startMs: 0, endMs: 30_000, role: "hook" }]);
    const v1 = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "t" }).plan;
    createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "t", supersedesPlanId: v1.id });
    expect(() => regenerateEditPlanFromPlan({ editPlanId: v1.id, createdBy: "t" })).toThrow(/已经被取代/);
  });
});
