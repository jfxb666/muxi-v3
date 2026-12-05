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
import { getDeliveryJob, listDeliveryJobs, retryFailedDeliveries } from "../src/main/services/delivery-service";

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
  errorCode?: string | null;
  attempt?: number;
  retryable?: boolean;
}): void {
  db.prepare(
    `INSERT INTO delivery_jobs
       (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version,
        status, mode, attempt, max_attempts, error_code, created_at, updated_at)
     VALUES (?, 'p1', ?, ?, ?, ?, 1, ?, 'ensure', ?, 3, ?, ?, ?)`
  ).run(
    input.id,
    input.planId,
    input.target,
    input.id + "-key",
    planSha256(input.planId),
    input.status,
    input.attempt ?? 1,
    input.errorCode ?? null,
    input.createdAt,
    input.createdAt
  );
}

/** 任务的指纹必须等于它计划当时的指纹——真实写入路径就是这么来的（§25.134）。 */
function planSha256(planId: string): string {
  const row = db.prepare("SELECT spec_sha256 FROM edit_plans WHERE id = ?").get(planId) as unknown as
    | { spec_sha256: string }
    | undefined;
  if (!row) throw new Error("plan not found: " + planId);
  return row.spec_sha256;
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

  it("批量重试只重排可重试的失败件，并如实报告跳过原因", () => {
    const { first, second } = twoPlans();
    seedJob({ id: "r1", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z", errorCode: "ffmpeg_exit", retryable: true, attempt: 1 });
    seedJob({ id: "r2", planId: second, target: "jianying", status: "failed", createdAt: "2026-12-04T02:00:00.000Z", errorCode: "spec_invalid", retryable: false, attempt: 1 });
    seedJob({ id: "r3", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T03:00:00.000Z", errorCode: "ffmpeg_exit", retryable: true, attempt: 3 });

    const result = retryFailedDeliveries({ projectId: "p1", now: "2026-12-04T04:00:00.000Z" });
    expect(result.retried).toEqual(["r1"]);
    expect(result.skipped).toEqual([
      { jobId: "r2", reason: "not_retryable" },
      { jobId: "r3", reason: "attempts_exhausted" },
    ]);

    expect(getDeliveryJob("r1").status).toBe("queued");
    expect(getDeliveryJob("r1").error).toBeNull();
    expect(getDeliveryJob("r2").status).toBe("failed");
    expect(getDeliveryJob("r3").status).toBe("failed");
  });

  it("批量重试不碰已成功的任务，也不推翻用户主动取消", () => {
    const { first } = twoPlans();
    seedJob({ id: "c1", planId: first, target: "mp4", status: "cancelled", createdAt: "2026-12-04T01:00:00.000Z" });
    seedJob({ id: "c2", planId: first, target: "mp4", status: "succeeded", createdAt: "2026-12-04T02:00:00.000Z" });

    const result = retryFailedDeliveries({ projectId: "p1" });
    expect(result.retried).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(getDeliveryJob("c1").status).toBe("cancelled");
    expect(getDeliveryJob("c2").status).toBe("succeeded");
  });

  it("批量重试在单计划视图里只动这个计划", () => {
    const { first, second } = twoPlans();
    seedJob({ id: "p1job", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z", errorCode: "io_transient", retryable: true });
    seedJob({ id: "p2job", planId: second, target: "mp4", status: "failed", createdAt: "2026-12-04T02:00:00.000Z", errorCode: "io_transient", retryable: true });

    const result = retryFailedDeliveries({ projectId: "p1", editPlanId: first });
    expect(result.retried).toEqual(["p1job"]);
    expect(getDeliveryJob("p2job").status).toBe("failed");
  });

  it("批量重试留下可追溯的事件，标明是批量操作", () => {
    const { first } = twoPlans();
    seedJob({ id: "e1", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z", errorCode: "ffmpeg_exit", retryable: true });
    retryFailedDeliveries({ projectId: "p1", now: "2026-12-04T05:00:00.000Z" });

    const event = db
      .prepare("SELECT kind, payload_json FROM delivery_events WHERE delivery_job_id = ? ORDER BY created_at DESC LIMIT 1")
      .get("e1") as { kind: string; payload_json: string };
    expect(event.kind).toBe("retry_scheduled");
    expect(JSON.parse(event.payload_json)).toMatchObject({ bulk: true, from: "failed" });
  });

  it("新增最早的记录仍在，说明过滤没有改变排序或截断语义", () => {
    const { first, second } = twoPlans();
    seedJob({ id: "j1", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T01:00:00.000Z" });
    seedJob({ id: "j2", planId: second, target: "mp4", status: "running", createdAt: "2026-12-04T02:00:00.000Z" });

    const all = listDeliveryJobs({ projectId: "p1" });
    expect(all.map((job) => job.id)).toEqual(["j2", "j1"]);
  });
  it("被环境挡住的错误码不重排：进 skipped 并说明原因（§26.30）", () => {
    const { first } = twoPlans();
    seedJob({ id: "env1", planId: first, target: "jianying", status: "failed", createdAt: "2026-12-04T01:00:00.000Z", errorCode: "capcut_lint_failed", retryable: true, attempt: 1 });
    seedJob({ id: "env2", planId: first, target: "mp4", status: "failed", createdAt: "2026-12-04T02:00:00.000Z", errorCode: "ffmpeg_exit", retryable: true, attempt: 1 });

    const result = retryFailedDeliveries({
      projectId: "p1",
      skipCodes: ["capcut_lint_failed"],
      now: "2026-12-04T04:00:00.000Z",
    });
    expect(result.retried).toEqual(["env2"]);
    expect(result.skipped).toEqual([{ jobId: "env1", reason: "blocked_by_environment" }]);
    // 被环境挡住的这条，attempt 不该被白白消耗。
    expect(getDeliveryJob("env1").status).toBe("failed");
  });

});
