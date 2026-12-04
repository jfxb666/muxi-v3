import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";
import { createEditPlan } from "../src/main/services/edit-plan-service";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { MIN_DECIDED_SAMPLES, deliveryStats } from "../src/main/services/delivery-stats";

let db: DatabaseSync;
let root: string;
let planA: string;
let planB: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-stats-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
  planA = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" }).id;
  planB = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" }).id;
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function seedJob(
  id: string,
  options: { status?: string; planId?: string; target?: string; portMs?: number } = {},
): void {
  const status = options.status ?? "succeeded";
  db.prepare(
    `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, attempt, max_attempts, created_at, updated_at)
     VALUES (?, 'p1', ?, ?, ?, ?, 1, ?, 1, 3, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')`,
  ).run(id, options.planId ?? planA, options.target ?? "mp4", "k_" + id, "a".repeat(64), status);
  if (status === "succeeded") {
    db.prepare(
      "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, schema_version, payload_json, created_at) VALUES (?, 'p1', ?, 'succeeded', 1, ?, '2026-12-04T00:00:01.000Z')",
    ).run("ev_" + id, id, JSON.stringify({ timings: { portMs: options.portMs ?? 8000, qaMs: 100 } }));
  }
}

describe("交付历史统计", () => {
  it("少于 3 次判定时不给成功率——1/1 是 100% 但说明不了稳定性", () => {
    seedJob("j1");
    const stats = deliveryStats({ projectId: "p1" });
    expect(stats.decided).toBe(1);
    expect(stats.successRate).toBeNull();
    expect(MIN_DECIDED_SAMPLES).toBe(3);
  });

  it("取消不计入分母，否则反复改版取消会压低成功率", () => {
    seedJob("s1");
    seedJob("s2");
    seedJob("f1", { status: "failed" });
    seedJob("c1", { status: "cancelled" });
    seedJob("c2", { status: "cancelled" });
    const stats = deliveryStats({ projectId: "p1" });
    expect(stats.byStatus.cancelled).toBe(2);
    expect(stats.decided).toBe(3);
    expect(stats.successRate).toBeCloseTo(2 / 3, 5);
    expect(stats.total).toBe(5);
  });

  it("进行中的任务只进 total，不进分母", () => {
    seedJob("s1");
    seedJob("s2");
    seedJob("s3");
    seedJob("run", { status: "running" });
    seedJob("q", { status: "queued" });
    const stats = deliveryStats({ projectId: "p1" });
    expect(stats.decided).toBe(3);
    expect(stats.successRate).toBe(1);
    expect(stats.total).toBe(5);
  });

  it("可以只统计某条计划，也可以只统计某个目标", () => {
    seedJob("a1");
    seedJob("a2");
    seedJob("a3f", { status: "failed" });
    seedJob("b1", { planId: planB });
    seedJob("b2", { planId: planB });
    seedJob("b3", { planId: planB });
    seedJob("a4-jy", { target: "jianying" });

    const planAStats = deliveryStats({ projectId: "p1", editPlanId: planA });
    // a1 / a2 / a3f / a4-jy 都挂在 planA 上：4 次判定，3 成 1 败
    expect(planAStats.total).toBe(4);
    expect(planAStats.decided).toBe(4);
    expect(planAStats.successRate).toBeCloseTo(0.75, 5);

    const jianyingOnly = deliveryStats({ projectId: "p1", target: "jianying" });
    expect(jianyingOnly.total).toBe(1);
    expect(jianyingOnly.successRate).toBeNull();
  });

  it("中位数取最近 10 次成功交付的端口耗时", () => {
    seedJob("s1", { portMs: 4000 });
    seedJob("s2", { portMs: 8000 });
    seedJob("s3", { portMs: 12_000 });
    expect(deliveryStats({ projectId: "p1" }).medianPortMs).toBe(8000);
  });

  it("没有任务时全是 0 与 null，不抛错", () => {
    const stats = deliveryStats({ projectId: "p1" });
    expect(stats.total).toBe(0);
    expect(stats.successRate).toBeNull();
    expect(stats.medianPortMs).toBeNull();
  });
});
