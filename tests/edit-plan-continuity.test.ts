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
 * SPEC-09 连续成片自查（SPEC-10 §26.16）。
 *
 * 旧版所有方案都由连续生成器产出，「中间不许剪掉内容」可以硬拦；新版允许高光混剪，
 * 同一份规格在这里可能完全合法。所以新版只给提示：说清哪几段跳了内容，要不要改由用户决定。
 *
 * 复用旧版的 `checkContinuousSegments`：同一规则不写第二份实现。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

let db: DatabaseSync;

function seedAsset(id: string, sourcePath: string, durationMs: number): void {
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, ?, ?, ?, ?, 1080, 1920, 30, 1, 'available')`
  ).run(id, PROJECT_ID, sourcePath, "a".repeat(64), durationMs);
}

function specWithSegments(segments: Array<{ assetId: string; srcInMs: number; srcOutMs: number }>) {
  const base = buildCepSpec();
  const first = base.sources[0]!;
  const assetOf: Record<string, { assetId: string; srcInMs: number; srcOutMs: number }> = {};
  for (const segment of segments) assetOf[segment.assetId] = segment;
  return {
    ...base,
    sources: Object.keys(assetOf).map((assetId) => ({ ...first, assetId, relPath: assetId + ".mp4", durationMs: 300_000 })),
    segments: segments.map((segment, index) => ({
      index,
      role: index === 0 ? ("hook" as const) : index === segments.length - 1 ? ("ending" as const) : ("body" as const),
      assetId: segment.assetId,
      srcInMs: segment.srcInMs,
      srcOutMs: segment.srcOutMs,
      continuity: "hard_cut" as const,
      audioMode: "source" as const,
    })),
  };
}

function planOf(spec: ReturnType<typeof specWithSegments>) {
  return createEditPlan({ projectId: PROJECT_ID, spec, createdBy: "test" });
}

function continuityOf(plan: { checks: Array<{ id: string; status: string; message: string }> }) {
  return plan.checks.find((check) => check.id === "seg_source_continuity");
}

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  db = testState.db;
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  seedAsset("e1", "C:/tmp/p1/ep1.mp4", 300_000);
  seedAsset("e2", "C:/tmp/p1/ep2.mp4", 300_000);
  seedAsset("e3", "C:/tmp/p1/ep3.mp4", 300_000);
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("SPEC-09 连续性自查", () => {
  it("同集内从 0 播到结尾 → 不出现该检查", () => {
    const plan = planOf(specWithSegments([{ assetId: "e1", srcInMs: 0, srcOutMs: 300_000 }]));

    expect(continuityOf(plan as never)).toBeUndefined();
    expect(plan.status).toBe("validated");
  });

  it("集内跳过一块 → warn，并说清「中间内容被剪掉」，计划仍 validated", () => {
    const plan = planOf(
      specWithSegments([
        { assetId: "e1", srcInMs: 0, srcOutMs: 60_000 },
        { assetId: "e2", srcInMs: 0, srcOutMs: 60_000 },
      ])
    );
    const check = continuityOf(plan as never);

    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("没有播到该集结尾");
    expect(plan.status).toBe("validated");
  });

  it("跨集跳集 → warn，提到「跳过了剧集内容」", () => {
    const plan = planOf(
      specWithSegments([
        { assetId: "e1", srcInMs: 0, srcOutMs: 300_000 },
        { assetId: "e3", srcInMs: 0, srcOutMs: 60_000 },
      ])
    );
    const check = continuityOf(plan as never);

    expect(check?.status).toBe("warn");
    expect(check?.message).toContain("跳过");
  });

  it("提示不阻断交付：warn 不在 rejected 的判定条件里", () => {
    const plan = planOf(
      specWithSegments([
        { assetId: "e1", srcInMs: 0, srcOutMs: 30_000 },
        { assetId: "e2", srcInMs: 0, srcOutMs: 30_000 },
      ])
    );

    expect(plan.status).toBe("validated");
  });
});
