import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getPath: () => tmpdir(), getAppPath: () => process.cwd() } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => testState.db }));

const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { planDeliveryHistory } = await import("../src/main/services/delivery-stats");
const { buildCepSpec, seedProject } = await import("./helpers/cep-fixture");

let root = "";

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  testState.db = db;
  root = mkdtempSync(join(tmpdir(), "muxi-history-"));
  seedProject(db, root);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  rmSync(root, { recursive: true, force: true });
});

const NOW = "2026-12-05T06:00:00.000Z";

function seedPlan(): string {
  return createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", now: NOW }).id;
}

function seedJob(planId: string, status: string, createdAt = NOW): void {
  const db = testState.db!;
  const id = `job-${status}-${Math.random().toString(36).slice(2, 10)}`;
  db.prepare(
    [
      "INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, status, delivery_key, spec_sha256, profile_version,",
      "  attempt, max_attempts, created_at, updated_at)",
      "VALUES (?, 'p1', ?, 'mp4', ?, ?, ?, 1, 0, 3, ?, ?)",
    ].join("\n"),
  ).run(id, planId, status, id, "a".repeat(64), createdAt, createdAt);
}

describe("每条件计划的交付足迹（SPEC-10 §25.111）", () => {
  it("按计划聚合次数与结局，并给出最近一次的结局", () => {
    const plan = seedPlan();
    seedJob(plan, "failed", "2026-12-05T01:00:00.000Z");
    seedJob(plan, "succeeded", "2026-12-05T02:00:00.000Z");
    seedJob(plan, "failed", "2026-12-05T03:00:00.000Z");

    const [row] = planDeliveryHistory({ projectId: "p1" });

    expect(row).toMatchObject({ planId: plan, total: 3, succeeded: 1, failed: 2, lastStatus: "failed" });
    expect(row!.lastAt).toBe("2026-12-05T03:00:00.000Z");
  });

  it("没有交付记录的计划不出现在结果里", () => {
    const plan = seedPlan();
    const other = seedPlan();
    seedJob(plan, "succeeded");

    const rows = planDeliveryHistory({ projectId: "p1" });

    expect(rows.map((row) => row.planId)).toEqual([plan]);
    expect(rows.some((row) => row.planId === other)).toBe(false);
  });

  it("可按计划 id 收窄，避免一次拉全项目", () => {
    const a = seedPlan();
    const b = seedPlan();
    seedJob(a, "succeeded");
    seedJob(b, "failed");

    const rows = planDeliveryHistory({ projectId: "p1", editPlanIds: [b] });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ planId: b, total: 1, failed: 1, lastStatus: "failed" });
  });

  it("最近一次取的是最后写入的那条，不按时间戳排序（时钟可被注入）", () => {
    const plan = seedPlan();
    // 后写入的那条时间更早：排序必须按 rowid，否则会报错结局。
    seedJob(plan, "succeeded", "2026-12-05T05:00:00.000Z");
    seedJob(plan, "failed", "2026-12-05T01:00:00.000Z");

    const [row] = planDeliveryHistory({ projectId: "p1" });

    expect(row?.lastStatus).toBe("failed");
  });

  it("别的项目的任务不混进来", () => {
    const plan = seedPlan();
    seedJob(plan, "succeeded");

    expect(planDeliveryHistory({ projectId: "p2" })).toEqual([]);
  });
});
