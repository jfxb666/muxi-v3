import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { getDeliveryJob, startDelivery } from "../src/main/services/delivery-service";

let db: DatabaseSync;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-event-order-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function seedJob(): string {
  const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
  db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
  return startDelivery({ editPlanId: plan.id, targets: ["mp4"], now: "2026-12-04T10:00:00.000Z" }).jobs[0]!.id;
}

/** 直接插事件，模拟端口在不同时刻/不同时钟下回调。 */
function insertProgress(jobId: string, percent: number, createdAt: string, stage = "rendering"): void {
  db.prepare(
    "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, schema_version, payload_json, created_at) VALUES (?, 'p1', ?, 'progress', 1, ?, ?)",
  ).run("ev_" + percent + "_" + Math.random().toString(36).slice(2), jobId, JSON.stringify({ stage, percent }), createdAt);
}

function insertTerminal(jobId: string, kind: string, timings: { portMs: number; qaMs: number }, createdAt: string): void {
  db.prepare(
    "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, schema_version, payload_json, created_at) VALUES (?, 'p1', ?, ?, 1, ?, ?)",
  ).run("term_" + Math.random().toString(36).slice(2), jobId, kind, JSON.stringify({ timings }), createdAt);
}

describe("耗时读取同样按写入顺序", () => {
  it("时钟回拨时，取后写入的那条终态事件里的耗时", () => {
    const jobId = seedJob();
    insertTerminal(jobId, "failed", { portMs: 100, qaMs: 10 }, "2026-12-04T10:00:05.000Z");
    insertTerminal(jobId, "succeeded", { portMs: 200, qaMs: 20 }, "2026-12-04T10:00:01.000Z");
    expect(getDeliveryJob(jobId).timings).toEqual({ portMs: 200, qaMs: 20 });
  });

  it("终态事件缺 timings 时返回 null，而不是给 0ms（0 会被读成「瞬间完成」）", () => {
    const jobId = seedJob();
    db.prepare(
      "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, schema_version, payload_json, created_at) VALUES (?, 'p1', ?, 'failed', 1, ?, ?)",
    ).run("bare", jobId, JSON.stringify({ code: "ffmpeg_exit" }), "2026-12-04T10:00:03.000Z");
    expect(getDeliveryJob(jobId).timings).toBeNull();
  });
});

describe("进度读取按写入顺序，而不是时间戳", () => {
  it("同一毫秒内两条进度：取后写入的那条", () => {
    const jobId = seedJob();
    const stamp = "2026-12-04T10:00:01.000Z";
    insertProgress(jobId, 10, stamp);
    insertProgress(jobId, 20, stamp);
    expect(getDeliveryJob(jobId).progress).toMatchObject({ percent: 20 });
  });

  it("调用方把时钟拨回去：仍取后写入的那条（按 created_at 会取到旧的）", () => {
    const jobId = seedJob();
    insertProgress(jobId, 10, "2026-12-04T10:00:05.000Z");
    insertProgress(jobId, 20, "2026-12-04T10:00:01.000Z");
    // 后写入的是 20%，时间戳更早；按 created_at DESC 会取到 10%——进度会「退回去」
    expect(getDeliveryJob(jobId).progress).toMatchObject({ percent: 20 });
  });

  it("阶段推进只更新 stage，percent 仍是后写入的那条", () => {
    const jobId = seedJob();
    insertProgress(jobId, 55, "2026-12-04T10:00:02.000Z");
    insertProgress(jobId, 55, "2026-12-04T10:00:02.000Z", "qa");
    expect(getDeliveryJob(jobId).progress).toMatchObject({ stage: "qa", percent: 55 });
  });

  it("没有进度事件时返回 null，而不是编一个 0%", () => {
    const jobId = seedJob();
    expect(getDeliveryJob(jobId).progress).toBeNull();
  });
});
