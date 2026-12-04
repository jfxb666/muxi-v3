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
import { createEditPlan } from "../src/main/services/edit-plan-service";
import { listDeliveryJobs, startDeliveries } from "../src/main/services/delivery-service";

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

function newPlan(createdBy = "tester"): string {
  return createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy }).id;
}

/** 批量交付必须带版本指纹（§25.133）：这里按库里真实值构造。 */
function shaOf(planId: string): string {
  const row = db.prepare("SELECT spec_sha256 AS sha FROM edit_plans WHERE id = ?").get(planId) as { sha: string };
  return row.sha;
}

function shasOf(planIds: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of planIds) out[id] = shaOf(id);
  return out;
}

describe("startDeliveries（§25.132）", () => {
  it("多条计划一次起，每条各建自己的任务行", () => {
    const first = newPlan();
    const second = newPlan();

    const result = startDeliveries({
      editPlanIds: [first, second],
      expectedSpecSha256: shasOf([first, second]),
      targets: ["mp4"],
    });

    expect(result.failed).toEqual([]);
    expect(result.started.map((entry) => entry.editPlanId)).toEqual([first, second]);
    expect(listDeliveryJobs({ projectId: "p1" })).toHaveLength(2);
  });

  it("一条被拒不影响其他条（局部成功，不整体回滚）", () => {
    const good = newPlan();
    // 引用不存在的素材 → L2 语义检查失败，计划落库但状态为 rejected
    const bad = createEditPlan({
      projectId: "p1",
      spec: buildCepSpec({
        segments: [{ index: 0, role: "hook", assetId: "nope", srcInMs: 0, srcOutMs: 5000, continuity: "hard_cut", audioMode: "source" }],
      }),
      createdBy: "tester",
    });

    const result = startDeliveries({
      editPlanIds: [good, bad.id],
      expectedSpecSha256: shasOf([good, bad.id]),
      targets: ["mp4"],
    });

    expect(result.started.map((entry) => entry.editPlanId)).toEqual([good]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].editPlanId).toBe(bad.id);
    expect(result.failed[0].code).toBe("invalid_state");
    expect(listDeliveryJobs({ projectId: "p1" })).toHaveLength(1);
  });

  it("前端看到的版本指纹对不上时，那条不启动并说明原因", () => {
    const planId = newPlan();

    const result = startDeliveries({
      editPlanIds: [planId],
      targets: ["mp4"],
      expectedSpecSha256: { [planId]: "b".repeat(64) },
    });

    expect(result.started).toEqual([]);
    expect(result.failed[0].code).toBe("preflight_stale");
    expect(result.failed[0].message).toContain("变过版本");
    expect(listDeliveryJobs({ projectId: "p1" })).toEqual([]);
  });

  it("缺一条指纹就整批拒绝——批量没有「预检快照 sha」兜底（§25.133）", () => {
    const first = newPlan();
    const second = newPlan();

    expect(() =>
      startDeliveries({ editPlanIds: [first, second], expectedSpecSha256: { [first]: shaOf(first) } }),
    ).toThrow(/版本指纹/);
    expect(listDeliveryJobs({ projectId: "p1" })).toEqual([]);
  });

  it("多给的指纹不影响结果（按 id 取，不按数量对）", () => {
    const planId = newPlan();

    const result = startDeliveries({
      editPlanIds: [planId],
      expectedSpecSha256: { [planId]: shaOf(planId), extra: "c".repeat(64) },
      targets: ["mp4"],
    });

    expect(result.started).toHaveLength(1);
  });

  it("指纹对得上就照常启动（不是一律拒绝）", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });

    const result = startDeliveries({
      editPlanIds: [plan.id],
      targets: ["mp4"],
      expectedSpecSha256: { [plan.id]: plan.specSha256 },
    });

    expect(result.started).toHaveLength(1);
    expect(result.failed).toEqual([]);
  });

  it("重复 id 只起一条（否则同一个交付键会撞两次）", () => {
    const planId = newPlan();

    const result = startDeliveries({
      editPlanIds: [planId, planId],
      expectedSpecSha256: shasOf([planId]),
      targets: ["mp4"],
    });

    expect(result.started).toHaveLength(1);
    expect(listDeliveryJobs({ projectId: "p1" })).toHaveLength(1);
  });

  it("空选择直接报错，而不是静默成功", () => {
    expect(() => startDeliveries({ editPlanIds: [], expectedSpecSha256: {} })).toThrow(DeliveryError);
    expect(() => startDeliveries({ editPlanIds: [], expectedSpecSha256: {} })).toThrow(/没有选中任何计划/);
  });
});
