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

import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan, getEditPlan, reviseEditPlan } from "../src/main/services/edit-plan-service";

/**
 * SPEC-10 §25.12：改一版时用户能改的是**段清单**，其余字段沿用基线。
 * continuity 不让用户手填——它可由「同素材且首尾相接」推导，手填必然和素材对不上。
 */

let db: DatabaseSync;

function seed(): { id: string } {
  const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
  return { id: plan.id };
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("reviseEditPlan：段级改版", () => {
  it("删掉中间一段 → v2 只留两段，旧版 superseded，sources 原样沿用", () => {
    const base = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const spec = base.spec;
    const revised = reviseEditPlan({
      editPlanId: base.id,
      createdBy: "tester",
      segments: [spec.segments[0], spec.segments[2]].map((segment) => ({
        assetId: segment.assetId,
        srcInMs: segment.srcInMs,
        srcOutMs: segment.srcOutMs,
        role: segment.role,
      })),
    });

    expect(revised.planVersion).toBe(2);
    expect(revised.supersedesPlanId).toBe(base.id);
    expect(revised.spec.segments).toHaveLength(2);
    expect(revised.spec.segments.map((segment) => segment.index)).toEqual([0, 1]);
    expect(revised.spec.sources).toEqual(spec.sources);
    expect(revised.expectedDurationMs).toBe(60_000);
    expect(getEditPlan(base.id).status).toBe("superseded");
  });

  it("把两段相邻后 continuity 自动推导为 continuous，首段始终 hard_cut", () => {
    const base = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    // 基线三段来自同一素材但区间不接（0-30000 / 40000-70000 / 140000-170000）。
    const revised = reviseEditPlan({
      editPlanId: base.id,
      createdBy: "tester",
      segments: [
        { assetId: "a1", srcInMs: 0, srcOutMs: 30_000 },
        { assetId: "a1", srcInMs: 30_000, srcOutMs: 60_000 },
        { assetId: "a1", srcInMs: 90_000, srcOutMs: 120_000 },
      ],
    });

    expect(revised.spec.segments.map((segment) => segment.continuity)).toEqual([
      "hard_cut",
      "continuous",
      "hard_cut",
    ]);
  });

  it("空段清单 → invalid_input（不落库）", () => {
    const base = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const before = db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number };
    try {
      reviseEditPlan({ editPlanId: base.id, createdBy: "tester", segments: [] });
      throw new Error("should throw");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("invalid_input");
    }
    const after = db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number };
    expect(after.c).toBe(before.c);
  });

  it("基于已被取代的版本改版 → invalid_state（避免在废线头上再长枝）", () => {
    const base = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const second = reviseEditPlan({
      editPlanId: base.id,
      createdBy: "tester",
      segments: base.spec.segments.map((segment) => ({
        assetId: segment.assetId,
        srcInMs: segment.srcInMs,
        srcOutMs: segment.srcOutMs,
      })),
    });
    expect(getEditPlan(base.id).status).toBe("superseded");

    try {
      reviseEditPlan({ editPlanId: base.id, createdBy: "tester", segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 10_000 }] });
      throw new Error("should throw");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("invalid_state");
    }
    expect(second.planVersion).toBe(2);
  });

  it("改出非法区间 → spec_invalid 且不落库（与 L1 同口径：坏输入没有 planId 可引用）", () => {
    const base = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const before = db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number };
    try {
      reviseEditPlan({
        editPlanId: base.id,
        createdBy: "tester",
        segments: [{ assetId: "a1", srcInMs: 30_000, srcOutMs: 30_000 }],
      });
      throw new Error("should throw");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("spec_invalid");
    }
    const after = db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number };
    expect(after.c).toBe(before.c);
    // 基线没被取代：失败不该在版本链上留痕。
    expect(getEditPlan(base.id).status).toBe("validated");
  });
});
