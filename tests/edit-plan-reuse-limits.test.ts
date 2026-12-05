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
 * 开头 / 结尾的复用上限（SPEC-10 §26.13）。
 *
 * 旧版在策划阶段就按 `candidate_id` 统计项目内的复用次数，超过 `batches.max_hook_reuse`
 * 直接不生成。但那条路只管策划器自己产出的方案——手动建、导入、改版出来的方案绕过了它。
 * 这里补的是同一条规则的第二次执行：按 `variant_segments` 的事实核对，越界即 rejected。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";

let db: DatabaseSync;

function seedBatch(hooks: number, endings: number): void {
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec, max_hook_reuse, max_ending_reuse)
     VALUES (?, ?, '测试批次', 10, 30, 180, ?, ?)`
  ).run(BATCH_ID, PROJECT_ID, hooks, endings);
}

let seededAssets = 0;
let seededCandidates = 0;

/** 候选是 variant_segments.candidate_id 的外键，复用计数必须落在真实候选上。 */
function ensureCandidate(candidateId: string): void {
  const assetId = "44444444-4444-4444-8444-44444444444" + String(++seededAssets % 10);
  db.prepare(
    `INSERT OR IGNORE INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, 300000, 1080, 1920, 30, 1, 'available')`
  ).run(assetId, PROJECT_ID, "C:/tmp/p1/media/" + assetId + ".mp4", "a".repeat(64));
  db.prepare(
    `INSERT OR IGNORE INTO candidates (id, asset_id, project_id, start_ms, end_ms, review_status, evidence_status)
     VALUES (?, ?, ?, 0, 10000, 'approved', 'verified')`
  ).run(candidateId, assetId, PROJECT_ID);
  seededCandidates += 1;
}

let variantSeq = 0;
function seedVariantWithSegments(
  segments: Array<{ role: string; candidateId: string | null; assetId?: string }>
): string {
  variantSeq += 1;
  const variantId = `33333333-3333-4333-8333-33333333333${variantSeq % 10}`;
  db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', ?)`).run(
    variantId,
    BATCH_ID,
    `方案 ${variantSeq}`
  );
  segments.forEach((segment, index) => {
    if (segment.candidateId) ensureCandidate(segment.candidateId);
    db.prepare(
      `INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `seg-${variantSeq}-${index}`,
      variantId,
      segment.candidateId,
      segment.assetId ?? "a1",
      index,
      segment.role,
      index * 10_000,
      index * 10_000 + 10_000
    );
  });
  return variantId;
}

function createPlanFor(variantId: string, hooks?: number, endings?: number) {
  return createEditPlan({
    projectId: PROJECT_ID,
    batchId: BATCH_ID,
    variantId,
    spec: buildCepSpec(),
    createdBy: "test",
  });
}

function checkOf(plan: { checks: Array<{ id: string; status: string; message: string }> }, id: string) {
  return plan.checks.find((check) => check.id === id);
}

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  db = testState.db;
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  // 片段的 asset_id 也是外键（buildCepSpec 的素材 id 是 a1）。
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, 300000, 1080, 1920, 30, 1, 'available')`
  ).run("a1", PROJECT_ID, "C:/tmp/p1/media/a1.mp4", "a".repeat(64));
  variantSeq = 0;
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("项目内开头/结尾复用上限", () => {
  it("开头在项目内被用满 4 次（上限 3）→ 计划 rejected", () => {
    seedBatch(3, 3);
    seedVariantWithSegments([{ role: "hook", candidateId: "hook-a" }, { role: "body", candidateId: "body-a" }]);
    seedVariantWithSegments([{ role: "hook", candidateId: "hook-a" }]);
    seedVariantWithSegments([{ role: "hook", candidateId: "hook-a" }]);
    const fourth = seedVariantWithSegments([{ role: "hook", candidateId: "hook-a" }]);

    const plan = createPlanFor(fourth);
    const check = checkOf(plan, "batch_hook_reuse");

    expect(plan.status).toBe("rejected");
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain("已用 4 次");
  });

  it("刚好用满上限（3 次）→ 通过，并说明剩几次", () => {
    seedBatch(3, 3);
    seedVariantWithSegments([{ role: "hook", candidateId: "hook-b", assetId: "a1" }]);
    seedVariantWithSegments([{ role: "hook", candidateId: "hook-b", assetId: "a1" }]);
    const third = seedVariantWithSegments([
      { role: "hook", candidateId: "hook-b", assetId: "a1" },
      { role: "body", candidateId: null, assetId: "a1" },
      { role: "ending", candidateId: null, assetId: "a1" },
    ]);

    const plan = createPlanFor(third);
    const check = checkOf(plan, "batch_hook_reuse");

    expect(plan.status).toBe("validated");
    expect(check?.status).toBe("pass");
    expect(check?.message).toContain("3/3");
    // 段与方案完全一致时不该出现「核不了」的提醒。
    expect(checkOf(plan, "batch_reuse_unverified")).toBeUndefined();
  });

  it("结尾超限同样拦下，且与开头各算各的", () => {
    seedBatch(3, 2);
    seedVariantWithSegments([{ role: "hook", candidateId: "hook-c" }, { role: "ending", candidateId: "end-c" }]);
    seedVariantWithSegments([{ role: "ending", candidateId: "end-c" }]);
    const third = seedVariantWithSegments([{ role: "hook", candidateId: "hook-d" }, { role: "ending", candidateId: "end-c" }]);

    const plan = createPlanFor(third);

    expect(plan.status).toBe("rejected");
    expect(checkOf(plan, "batch_ending_reuse")?.status).toBe("fail");
    expect(checkOf(plan, "batch_hook_reuse")?.status).toBe("pass");
  });

  it("没有候选指纹（手动改出来的段）→ warn，不拦", () => {
    seedBatch(1, 1);
    const variantId = seedVariantWithSegments([{ role: "hook", candidateId: null }]);

    const plan = createPlanFor(variantId);
    const check = checkOf(plan, "batch_hook_reuse");

    expect(plan.status).toBe("validated");
    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("无法核对");
  });

  it("改过片段的计划会多一条 warn：复用账按原始片段核对", () => {
    seedBatch(3, 3);
    const variantId = seedVariantWithSegments([{ role: "hook", candidateId: "hook-f" }]);

    // 计划的段与方案原始段不同（少一段 / 换素材）→ 复用计数对不上这一版内容。
    const edited = buildCepSpec();
    const plan = createEditPlan({
      projectId: PROJECT_ID,
      batchId: BATCH_ID,
      variantId,
      spec: { ...edited, segments: edited.segments.slice(0, 2) },
      createdBy: "test",
    });

    const check = checkOf(plan, "batch_reuse_unverified");
    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("未单独统计");
  });

  it("没有批次或没有方案时不出这两项检查（不凭空拦人）", () => {
    seedBatch(3, 3);
    const variantId = seedVariantWithSegments([{ role: "hook", candidateId: "hook-e" }]);

    const withoutBatch = createEditPlan({
      projectId: PROJECT_ID,
      variantId,
      spec: buildCepSpec(),
      createdBy: "test",
    });

    expect(checkOf(withoutBatch, "batch_hook_reuse")).toBeUndefined();
    expect(checkOf(withoutBatch, "batch_ending_reuse")).toBeUndefined();
  });
});
