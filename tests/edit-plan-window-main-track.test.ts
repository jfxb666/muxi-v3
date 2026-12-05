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
 * 批次时长窗口的口径（SPEC-10 §26.17）。
 *
 * 旧版策划器按 segments 铺满的区间判 min/max（`story-batch-planner.ts:149`），
 * 片尾是 draft-build 阶段才挂上去的，从不参与预算。新版此前把 expectedDurationMs
 * （= 主轨 + 片尾）交给窗口检查，等于比旧版严格了一截：同一条方案旧版通过、新版被拒。
 *
 * 现在窗口只看主轨，含片尾的总时长另给 warn，把「平台对总时长有硬上限」的风险讲明白，
 * 而不是把它变成一条静默的预算失败。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const ASSET_A = "a1";

let db: DatabaseSync;

function seedBatch(loSec: number, hiSec: number, tolSec: number): void {
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec, duration_tolerance_sec)
     VALUES (?, ?, '测试批次', 10, ?, ?, ?)`
  ).run(BATCH_ID, PROJECT_ID, loSec, hiSec, tolSec);
}

function specWithOutro(durationMs: number) {
  const base = buildCepSpec();
  return {
    ...base,
    outro: {
      kind: "asset" as const,
      assetId: "outro-1",
      libraryId: null,
      relPath: "media/outro.mp4",
      assetSha256: "b".repeat(64),
      durationMs,
      displayName: "片尾",
    },
  };
}

function planOf(spec: ReturnType<typeof specWithOutro>) {
  return createEditPlan({ projectId: PROJECT_ID, batchId: BATCH_ID, spec, createdBy: "test" });
}

function checkOf(plan: { checks: Array<{ id: string; status: string; message: string }> }, id: string) {
  return plan.checks.find((check) => check.id === id);
}

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  db = testState.db;
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, 300000, 1080, 1920, 30, 1, 'available')`
  ).run(ASSET_A, PROJECT_ID, "C:/tmp/p1/media/a1.mp4", "a".repeat(64));
});

afterEach(() => {
  db.close();
  testState.db = null;
});

// buildCepSpec 的主轨是 30000 * 3 = 90000ms。
describe("批次窗口口径", () => {
  it("主轨 90s 落在 30–60s+30s 容差内；加 30s 片尾后总时长 120s 超上限 → 只 warn，仍 validated", () => {
    seedBatch(30, 60, 30);

    const plan = planOf(specWithOutro(30_000));

    expect(checkOf(plan as never, "batch_duration_window")?.status).toBe("pass");
    const outro = checkOf(plan as never, "batch_total_with_outro");
    expect(outro?.status).toBe("warn");
    expect(outro?.message).toContain("只统计主轨");
    expect(plan.status).toBe("validated");
  });

  it("主轨本身越界 → 仍然 fail 并 rejected（与片尾无关）", () => {
    seedBatch(30, 40, 0);
    const base = buildCepSpec();
    const longSpec = {
      ...base,
      segments: base.segments.map((segment, index) =>
        index === 0 ? { ...segment, srcOutMs: segment.srcInMs + 60_000 } : segment
      ),
    };

    const plan = createEditPlan({ projectId: PROJECT_ID, batchId: BATCH_ID, spec: longSpec, createdBy: "test" });

    expect(checkOf(plan as never, "batch_duration_window")?.status).toBe("fail");
    expect(plan.status).toBe("rejected");
  });

  it("没有片尾 → 不出现含片尾提示", () => {
    seedBatch(30, 60, 30);

    const plan = planOf({ ...buildCepSpec(), outro: null } as never);

    expect(checkOf(plan as never, "batch_total_with_outro")).toBeUndefined();
  });
});
