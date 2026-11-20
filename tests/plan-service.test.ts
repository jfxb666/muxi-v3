import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

import { listPlanVersions, restorePlanVersion, saveVariantPlan } from "../src/main/services/plan-service";
import { validateVariant } from "../src/main/services/variant-validator";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const BATCH_ID = "33333333-3333-4333-8333-333333333333";
const VARIANT_ID = "44444444-4444-4444-8444-444444444444";
const APPROVED_ID = "55555555-5555-4555-8555-555555555555";
const PENDING_ID = "66666666-6666-4666-8666-666666666666";
const REJECTED_ID = "77777777-7777-4777-8777-777777777777";

beforeEach(() => {
  state.db = new DatabaseSync(":memory:");
  runMigrations(state.db);
  state.db.prepare(
    "INSERT INTO projects (id, name, root_path) VALUES (?, '组合测试', 'C:\\tmp\\muxi')"
  ).run(PROJECT_ID);
  state.db.prepare(
    `INSERT INTO assets (id, project_id, source_path, duration_ms, availability_status)
     VALUES (?, ?, 'C:\\tmp\\muxi\\source.mp4', 60000, 'available')`
  ).run(ASSET_ID, PROJECT_ID);
  state.db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '审核门禁批次', 1, 1, 30)`
  ).run(BATCH_ID, PROJECT_ID);
  state.db.prepare(
    "INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'manual', '审核门禁方案')"
  ).run(VARIANT_ID, BATCH_ID);

  const insertCandidate = state.db.prepare(
    `INSERT INTO candidates
       (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status)
     VALUES (?, ?, ?, ?, ?, ?, 'manual', ?)`
  );
  insertCandidate.run(APPROVED_ID, ASSET_ID, PROJECT_ID, 0, 5000, "已审核片段", "approved");
  insertCandidate.run(PENDING_ID, ASSET_ID, PROJECT_ID, 6000, 11000, "待审核片段", "pending");
  insertCandidate.run(REJECTED_ID, ASSET_ID, PROJECT_ID, 12000, 17000, "驳回片段", "rejected");
});

afterEach(() => {
  state.db?.close();
  state.db = null;
});

describe("manual composition review gate", () => {
  it("rejects pending candidates without replacing an existing plan", () => {
    saveVariantPlan(VARIANT_ID, [{ candidateId: APPROVED_ID, startMs: 0, endMs: 5000 }]);
    const versionsBefore = listPlanVersions(VARIANT_ID).length;

    expect(() => saveVariantPlan(VARIANT_ID, [{ candidateId: PENDING_ID, startMs: 6000, endMs: 11000 }]))
      .toThrow(/尚未通过人工审核/);

    const segments = state.db!.prepare(
      "SELECT candidate_id FROM variant_segments WHERE variant_id = ?"
    ).all(VARIANT_ID) as Array<{ candidate_id: string }>;
    expect(segments.map((row) => row.candidate_id)).toEqual([APPROVED_ID]);
    expect(listPlanVersions(VARIANT_ID)).toHaveLength(versionsBefore);
  });

  it("rejects rejected candidates", () => {
    expect(() => saveVariantPlan(VARIANT_ID, [{ candidateId: REJECTED_ID, startMs: 12000, endMs: 17000 }]))
      .toThrow(/尚未通过人工审核/);
  });

  it("saves an approved evidence-backed candidate and snapshots the version", () => {
    const result = saveVariantPlan(
      VARIANT_ID,
      [{ candidateId: APPROVED_ID, startMs: 0, endMs: 5000 }],
      "审核通过版本"
    );
    expect(result.validation.ok).toBe(true);
    expect(result.version.version).toBe(1);
    expect(result.validation.segments[0].candidateId).toBe(APPROVED_ID);
  });

  it("invalidates a saved plan after its candidate is no longer approved", () => {
    saveVariantPlan(VARIANT_ID, [{ candidateId: APPROVED_ID, startMs: 0, endMs: 5000 }]);
    state.db!.prepare(
      "UPDATE candidates SET review_status = 'rejected', updated_at = datetime('now') WHERE id = ?"
    ).run(APPROVED_ID);

    const validation = validateVariant(VARIANT_ID);
    expect(validation.ok).toBe(false);
    expect(validation.errors.join("；")).toMatch(/尚未通过人工审核|未经人工审核/);
    const variant = state.db!.prepare("SELECT plan_status FROM variants WHERE id = ?").get(VARIANT_ID) as { plan_status: string };
    expect(variant.plan_status).toBe("invalid");
  });

  it("refuses to restore a historical version whose candidate was later rejected", () => {
    const saved = saveVariantPlan(VARIANT_ID, [{ candidateId: APPROVED_ID, startMs: 0, endMs: 5000 }]);
    state.db!.prepare(
      "UPDATE candidates SET review_status = 'rejected', updated_at = datetime('now') WHERE id = ?"
    ).run(APPROVED_ID);

    expect(() => restorePlanVersion(VARIANT_ID, saved.version.id))
      .toThrow(/尚未通过人工审核/);
  });
});
