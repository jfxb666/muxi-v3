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
import { listDeliveryJobs } from "../src/main/services/delivery-service";

/**
 * 队列过滤必须在 SQL 里完成（SPEC §25.35）。
 *
 * 如果过滤放在界面：先取最近 50 条、再筛「进行中」，那么一个昨晚失败的
 * 长尾就会把今天真正在跑的两条挤出去——用户看到的是「没有任务」。
 * 这组用例钉住的是查询本身，不是界面。
 */

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/q1");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
});

function seedJob(input: {
  id: string;
  planId: string;
  target: "mp4" | "jianying";
  status: string;
  createdAt: string;
}): void {
  db.prepare(
    `INSERT INTO delivery_jobs
       (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version,
        status, mode, attempt, max_attempts, created_at, updated_at)
     VALUES (?, 'p1', ?, ?, ?, ?, 1, ?, 'ensure', 1, 3, ?, ?)`
  ).run(
    input.id,
    input.planId,
    input.target,
    input.id + "-key",
    "a".repeat(64),
    input.status,
    input.createdAt,
    input.createdAt
  );
}

function twoPlans(): { first: string; second: string } {
  const spec = buildCepSpec();
  const first = createEditPlan({ projectId: "p1", spec, createdBy: "tester" }).id;
  const second = createEditPlan({ projectId: "p1", spec, createdBy: "tester" }).id;
  return { first, second };
}

describe("交付队列查询：过滤与范围", () => {
  it("按状态过滤，只返回仍在进行中的任务", () => {
    const { first, second } = twoPlans();
    seedJob({ id: "j1", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z" });
    seedJob({ id: "j2", planId: second, target: "mp4", status: "running", createdAt: "2026-12-04T02:00:00.000Z" });

    const active = listDeliveryJobs({ projectId: "p1", statuses: ["queued", "running", "verifying"] });
    expect(active.map((job) => job.id)).toEqual(["j2"]);
  });

  it("按目标过滤，剪映排队不影响 MP4 视图", () => {
    const { first } = twoPlans();
    seedJob({ id: "j1", planId: first, target: "mp4", status: "succeeded", createdAt: "2026-12-04T01:00:00.000Z" });
    seedJob({ id: "j2", planId: first, target: "jianying", status: "succeeded", createdAt: "2026-12-04T02:00:00.000Z" });

    const mp4Only = listDeliveryJobs({ projectId: "p1", targets: ["mp4"] });
    expect(mp4Only).toHaveLength(1);
    expect(mp4Only[0].target).toBe("mp4");
  });

  it("状态与目标组合过滤", () => {
    const { first } = twoPlans();
    seedJob({ id: "j1", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z" });
    seedJob({ id: "j2", planId: first, target: "jianying", status: "failed", createdAt: "2026-12-04T02:00:00.000Z" });
    seedJob({ id: "j3", planId: first, target: "mp4", status: "succeeded", createdAt: "2026-12-04T03:00:00.000Z" });

    const failedMp4 = listDeliveryJobs({ projectId: "p1", statuses: ["failed"], targets: ["mp4"] });
    expect(failedMp4.map((job) => job.id)).toEqual(["j1"]);
  });

  it("过滤不会让「另一个计划」的任务混进单计划视图", () => {
    const { first, second } = twoPlans();
    seedJob({ id: "j1", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z" });
    seedJob({ id: "j2", planId: second, target: "mp4", status: "failed", createdAt: "2026-12-04T02:00:00.000Z" });

    const scoped = listDeliveryJobs({ projectId: "p1", editPlanId: first, statuses: ["failed"] });
    expect(scoped.map((job) => job.id)).toEqual(["j1"]);
  });

  it("新增最早的记录仍在，说明过滤没有改变排序或截断语义", () => {
    const { first, second } = twoPlans();
    seedJob({ id: "j1", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z" });
    seedJob({ id: "j2", planId: second, target: "mp4", status: "running", createdAt: "2026-12-04T02:00:00.000Z" });

    const all = listDeliveryJobs({ projectId: "p1" });
    expect(all.map((job) => job.id)).toEqual(["j2", "j1"]);
  });
});
