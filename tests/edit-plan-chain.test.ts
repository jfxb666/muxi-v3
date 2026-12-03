import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({
  app: { getPath: () => "C:/tmp/muxi-chain-test" },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("数据库未初始化");
    return testState.db;
  },
}));

const { createEditPlan, getPlanChain } = await import("../src/main/services/edit-plan-service");

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  testState.db.exec("PRAGMA foreign_keys = ON;");
  runMigrations(testState.db);
  testState.db.prepare(
    "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
  ).run("p1", "项目", "C:/tmp/p1", "2026-12-04T00:00:00.000Z", "2026-12-04T00:00:00.000Z");
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
});

function chainOfThree() {
  const v1 = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "t", now: "2026-12-04T01:00:00.000Z" });
  const v2 = createEditPlan({
    projectId: "p1",
    spec: buildCepSpec(),
    createdBy: "t",
    supersedesPlanId: v1.id,
    now: "2026-12-04T01:01:00.000Z",
  });
  const v3 = createEditPlan({
    projectId: "p1",
    spec: buildCepSpec(),
    createdBy: "t",
    supersedesPlanId: v2.id,
    now: "2026-12-04T01:02:00.000Z",
  });
  return { v1, v2, v3 };
}

describe("版本链", () => {
  it("从中间版本出发也能拿到完整链，并按版本号排序", () => {
    const { v1, v2, v3 } = chainOfThree();
    const { plans } = getPlanChain({ editPlanId: v2.id });
    expect(plans.map((plan) => plan.planVersion)).toEqual([1, 2, 3]);
    expect(plans.map((plan) => plan.planId)).toEqual([v1.id, v2.id, v3.id]);
  });

  it("链尾才算当前版本，被取代的都不是", () => {
    const { v3 } = chainOfThree();
    const { plans } = getPlanChain({ editPlanId: v3.id });
    expect(plans.filter((plan) => plan.isHead)).toHaveLength(1);
    expect(plans.find((plan) => plan.isHead)?.planVersion).toBe(3);
    expect(plans[0].status).toBe("superseded");
    expect(plans[2].status).toBe("validated");
  });

  it("另外造的 v1 不属于这条链：链只沿着 supersedes 指针走", () => {
    const { v2 } = chainOfThree();
    const other = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "t", now: "2026-12-04T02:00:00.000Z" });
    const { plans } = getPlanChain({ editPlanId: v2.id });
    expect(plans.map((plan) => plan.planId)).not.toContain(other.id);
    // 新造的那条自己就是一条独立链的链尾。
    const otherChain = getPlanChain({ editPlanId: other.id }).plans;
    expect(otherChain).toHaveLength(1);
    // 版本号是项目级计数（max+1），不是每条链各自从 1 开始——所以新线从 v4 起。
    expect(otherChain[0].planVersion).toBe(4);
    expect(otherChain[0].isHead).toBe(true);
  });

  it("脏数据成环时不会把 IPC 打死（UNION 去重，终止）", () => {
    const { v1, v2 } = chainOfThree();
    testState.db!
      .prepare("UPDATE edit_plans SET supersedes_plan_id = ? WHERE id = ?")
      .run(v2.id, v1.id);
    const { plans } = getPlanChain({ editPlanId: v1.id });
    expect(plans.map((plan) => plan.planVersion)).toEqual([1, 2, 3]);
  });

  it("计划不存在 → plan_not_found", () => {
    expect(() => getPlanChain({ editPlanId: "plan_00000000000000000000000000" })).toThrow(/找不到编辑计划/);
  });
});
