import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { DeliveryError } from "../src/main/edit-plan/errors";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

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
  getEditPlan,
  listEditPlans,
  lockEditPlan,
  supersedeEditPlan,
  validateEditPlan,
} from "../src/main/services/edit-plan-service";

let db: DatabaseSync;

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

function specRowCount(): number {
  return (db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number }).c;
}

describe("CEP 落库与版本管理（SPEC-10 §8）", () => {
  it("首次创建：版本 1、状态 validated、spec 与 envelope 都有哈希", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    expect(plan.planVersion).toBe(1);
    expect(plan.status).toBe("validated");
    expect(plan.specSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.expectedDurationMs).toBe(90000);
    expect(plan.envelope.planVersion).toBe(1);
  });

  it("同一 variant 连续创建版本号 max+1 单调递增", () => {
    createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const second = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const third = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    expect([second.planVersion, third.planVersion]).toEqual([2, 3]);
  });

  it("L1 结构错误直接抛出且不落库", () => {
    expect(() => createEditPlan({ projectId: "p1", spec: { segments: [] }, createdBy: "tester" })).toThrow(DeliveryError);
    expect(specRowCount()).toBe(0);
  });

  it("L2 语义错误落库为 rejected，且不能被锁定", () => {
    const spec = buildCepSpec();
    (spec.segments[1] as { index: number }).index = 9;
    const plan = createEditPlan({ projectId: "p1", spec, createdBy: "tester" });
    expect(plan.status).toBe("rejected");
    expect(plan.checks.some((check) => check.status === "fail")).toBe(true);
    expect(() => lockEditPlan({ editPlanId: plan.id })).toThrow(DeliveryError);
  });

  it("L3 素材缺失时落 draft 而不是直接拒绝", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const validated = await validateEditPlan({
      editPlanId: plan.id,
      resolver: { resolve: () => null, sha256: () => null, probe: () => null },
    });
    expect(validated.status).toBe("draft");
  });

  it("锁定后不可被新版本取代", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const locked = lockEditPlan({ editPlanId: plan.id });
    expect(locked.status).toBe("locked");
    expect(locked.lockedAt).not.toBeNull();
    try {
      supersedeEditPlan({ editPlanId: plan.id, spec: buildCepSpec(), createdBy: "tester" });
      throw new Error("should throw");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("locked_plan_immutable");
    }
  });

  it("取代：新行 supersedesPlanId 指向旧行，旧行转 superseded", () => {
    const first = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const next = supersedeEditPlan({ editPlanId: first.id, spec: buildCepSpec(), createdBy: "tester" });
    expect(next.supersedesPlanId).toBe(first.id);
    expect(next.planVersion).toBe(2);
    expect(getEditPlan(first.id).status).toBe("superseded");
  });

  it("list 按项目过滤并支持按 variant 过滤", () => {
    createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    expect(listEditPlans({ projectId: "p1" })).toHaveLength(1);
    expect(listEditPlans({ projectId: "p1", variantId: "missing" })).toHaveLength(0);
  });
});
