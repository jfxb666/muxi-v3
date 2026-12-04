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
const { KEEP_PROGRESS_EVENTS, pruneProgressEvents, startDelivery, listDeliveryJobs } = await import(
  "../src/main/services/delivery-service"
);
const { buildCepSpec, seedProject } = await import("./helpers/cep-fixture");

let root = "";

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  testState.db = db;
  root = mkdtempSync(join(tmpdir(), "muxi-prune-"));
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  rmSync(root, { recursive: true, force: true });
});

const NOW = "2026-12-05T05:00:00.000Z";

function seedPlan(): string {
  const db = testState.db!;
  seedProject(db, root);
  return createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", now: NOW }).id;
}

function insertEvent(jobId: string, kind: string, payload: unknown): void {
  const db = testState.db!;
  const id = `${kind}-${Math.random().toString(36).slice(2, 10)}`;
  db.prepare(
    "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, 'p1', ?, ?, ?, ?)",
  ).run(id, jobId, kind, JSON.stringify(payload), NOW);
}

function eventCount(jobId: string, kind: string): number {
  const row = testState.db!
    .prepare("SELECT COUNT(*) AS c FROM delivery_events WHERE delivery_job_id = ? AND kind = ?")
    .get(jobId, kind) as { c: number };
  return row.c;
}

/**
 * 进度事件是遥测，不是审计。裁它只有一个理由：不加裁剪，长任务会把它写成
 * 百万行，而每条的唯一用途是「界面现在显示哪一步」。
 */
describe("进度事件裁剪（SPEC-10 §25.108）", () => {
  it("只留每条任务最新 N 条，且保留的是最新的那些", () => {
    const planId = seedPlan();
    startDelivery({ editPlanId: planId, targets: ["mp4"], now: NOW });
    const jobId = listDeliveryJobs({ projectId: "p1" })[0].id;
    for (let index = 1; index <= 250; index += 1) insertEvent(jobId, "progress", { stage: "rendering", percent: index });

    const pruned = pruneProgressEvents({ keepPerJob: 200 });

    expect(pruned.deleted).toBe(50);
    expect(eventCount(jobId, "progress")).toBe(200);
    // 留下的是 percent 51..250：最新那条必须还在，否则界面会退回到旧进度。
    const latest = testState.db!
      .prepare("SELECT payload_json AS p FROM delivery_events WHERE delivery_job_id = ? AND kind = 'progress' ORDER BY rowid DESC LIMIT 1")
      .get(jobId) as { p: string };
    expect(JSON.parse(latest.p).percent).toBe(250);
  });

  it("审计事件一条都不动——删了「为什么」就再也解释不了", () => {
    const planId = seedPlan();
    startDelivery({ editPlanId: planId, targets: ["mp4"], now: NOW });
    const jobId = listDeliveryJobs({ projectId: "p1" })[0].id;
    // "created" 已由 startDelivery 写过一条，这里只补其余五种。
    for (const kind of ["claimed", "succeeded", "failed", "recovered_interrupted", "recreate_requested"]) {
      insertEvent(jobId, kind, { kind });
    }
    for (let index = 1; index <= 240; index += 1) insertEvent(jobId, "progress", { percent: index });

    pruneProgressEvents({ keepPerJob: 10 });

    expect(eventCount(jobId, "created")).toBe(1);
    for (const kind of ["claimed", "succeeded", "failed", "recovered_interrupted", "recreate_requested"]) {
      expect(eventCount(jobId, kind)).toBe(1);
    }
    expect(eventCount(jobId, "progress")).toBe(10);
  });

  it("按任务分别计数，短任务不会被长任务挤掉", () => {
    const db = testState.db!;
    const planA = seedPlan();
    startDelivery({ editPlanId: planA, targets: ["mp4", "jianying"], now: NOW });
    const [first, second] = listDeliveryJobs({ projectId: "p1" });
    for (let index = 1; index <= 30; index += 1) insertEvent(first.id, "progress", { percent: index });
    for (let index = 1; index <= 3; index += 1) insertEvent(second.id, "progress", { percent: index });

    const pruned = pruneProgressEvents({ keepPerJob: 5 });

    expect(pruned.deleted).toBe(25);
    expect(eventCount(first.id, "progress")).toBe(5);
    expect(eventCount(second.id, "progress")).toBe(3);
    expect(db).toBeTruthy();
  });

  it("默认保留量与阈值一致，且不会把 keep=0 当成「全删」", () => {
    expect(KEEP_PROGRESS_EVENTS).toBe(200);
    const planId = seedPlan();
    startDelivery({ editPlanId: planId, targets: ["mp4"], now: NOW });
    const jobId = listDeliveryJobs({ projectId: "p1" })[0].id;
    insertEvent(jobId, "progress", { percent: 1 });

    // 传 0 会被夹到 1：裁剪是清理，不是清空。
    expect(pruneProgressEvents({ keepPerJob: 0 }).deleted).toBe(0);
    expect(eventCount(jobId, "progress")).toBe(1);
  });
});
