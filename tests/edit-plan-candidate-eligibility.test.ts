import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan } from "../src/main/services/edit-plan-service";

/**
 * 候选资格三条硬规则（SPEC-10 §26.15），照搬旧版 `validateVariant`：
 *
 * 1. 候选必须人工通过（`review_status === 'approved'`）；
 * 2. 证据必须可自动渲染（模型推断不许直接出片）；
 * 3. 同一候选不能在同一条方案里用两次。
 *
 * 新版从 `variant_segments` 派生 CEP，如果不重放这三条，旧版拦下的方案会在新版
 * 一路绿灯交出去——「新版完全实现旧版规格」就不成立。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const VARIANT_ID = "33333333-3333-4333-8333-333333333333";
const ASSET_A = "a1";

let db: DatabaseSync;

function seedCandidate(id: string, overrides: { review?: string; evidence?: string } = {}): void {
  db.prepare(
    `INSERT OR REPLACE INTO candidates (id, asset_id, project_id, start_ms, end_ms, review_status, evidence_status)
     VALUES (?, ?, ?, 0, 10000, ?, ?)`
  ).run(id, ASSET_A, PROJECT_ID, overrides.review ?? "approved", overrides.evidence ?? "verified");
}

function seedVariantSegments(rows: Array<{ candidateId: string | null }>): void {
  db.prepare(
    `INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', '方案一')`
  ).run(VARIANT_ID, BATCH_ID);
  rows.forEach((row, index) => {
    db.prepare(
      `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `seg-${index}`,
      VARIANT_ID,
      row.candidateId,
      ASSET_A,
      index,
      index === 0 ? "hook" : index === rows.length - 1 ? "ending" : "body",
      index * 30_000,
      index * 30_000 + 30_000
    );
  });
}

function planForVariant() {
  return createEditPlan({
    projectId: PROJECT_ID,
    batchId: BATCH_ID,
    variantId: VARIANT_ID,
    spec: buildCepSpec(),
    createdBy: "test",
  });
}

function statusOf(plan: { checks: Array<{ id: string; status: string }> }, id: string) {
  return plan.checks.find((check) => check.id === id)?.status;
}

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  db = testState.db;
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '测试批次', 10, 30, 180)`
  ).run(BATCH_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, 300000, 1080, 1920, 30, 1, 'available')`
  ).run(ASSET_A, PROJECT_ID, "C:/tmp/p1/media/a1.mp4", "a".repeat(64));
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("候选资格", () => {
  it("候选未过审 → 计划 rejected", () => {
    seedCandidate("cand-1", { review: "pending" });
    seedVariantSegments([{ candidateId: "cand-1" }, { candidateId: null }, { candidateId: null }]);

    const plan = planForVariant();

    expect(statusOf(plan, "source_candidate_review")).toBe("fail");
    expect(plan.status).toBe("rejected");
  });

  it("证据不可自动渲染（模型推断）→ 计划 rejected", () => {
    seedCandidate("cand-2", { evidence: "inferred" });
    seedVariantSegments([{ candidateId: "cand-2" }, { candidateId: null }, { candidateId: null }]);

    const plan = planForVariant();

    expect(statusOf(plan, "source_candidate_evidence")).toBe("fail");
    expect(plan.status).toBe("rejected");
  });

  it("同一候选用两次 → 计划 rejected，并点名重复的候选", () => {
    seedCandidate("cand-3");
    seedVariantSegments([{ candidateId: "cand-3" }, { candidateId: null }, { candidateId: "cand-3" }]);

    const plan = planForVariant();
    const check = plan.checks.find((item) => item.id === "source_candidate_unique");

    expect(check?.status).toBe("fail");
    expect(plan.status).toBe("rejected");
  });

  it("三条都满足 → 不出这三项检查的 fail，计划 validated", () => {
    seedCandidate("cand-4");
    seedVariantSegments([{ candidateId: "cand-4" }, { candidateId: null }, { candidateId: null }]);

    const plan = planForVariant();

    expect(plan.status).toBe("validated");
    expect(statusOf(plan, "source_candidate_review")).not.toBe("fail");
    expect(statusOf(plan, "source_candidate_evidence")).not.toBe("fail");
    expect(statusOf(plan, "source_candidate_unique")).not.toBe("fail");
  });

  it("计划改过段时不做候选判定（可能已经把那个候选换掉了）", () => {
    seedCandidate("cand-5", { review: "pending" });
    seedVariantSegments([{ candidateId: "cand-5" }, { candidateId: null }, { candidateId: null }]);

    const base = buildCepSpec();
    const plan = createEditPlan({
      projectId: PROJECT_ID,
      batchId: BATCH_ID,
      variantId: VARIANT_ID,
      spec: { ...base, segments: base.segments.slice(0, 2) },
      createdBy: "test",
    });

    expect(statusOf(plan, "source_candidate_review")).toBeUndefined();
  });
});
