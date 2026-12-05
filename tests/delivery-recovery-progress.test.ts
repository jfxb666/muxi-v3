import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

/** 崩溃恢复要记下崩在哪一步（§26.102）。 */
const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { claimNextDeliveryJob, recoverInterruptedDeliveries, startDelivery } = await import(
  "../src/main/services/delivery-service"
);
const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { buildCepSpec } = await import("./helpers/cep-fixture");

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-recovery-progress-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    root,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
  fs.writeFileSync(path.join(root, "source.mp4"), "x");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

function seedJob() {
  const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
  startDelivery({ editPlanId: plan.id, targets: ["mp4"], mode: "ensure" });
  return claimNextDeliveryJob();
}

function progressEvent(jobId: string, percent: number) {
  testState.db!
    .prepare(
      "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?,?,?,?,?,?)"
    )
    .run(`ev-${percent}`, "p1", jobId, "progress", JSON.stringify({ stage: "rendering", percent }), "2026-12-05T00:30:00.000Z");
}

describe("崩溃恢复记录崩在哪一步", () => {
  it("有进度事件时，恢复事件带上 stage 与 percent", () => {
    const job = seedJob();
    progressEvent(job!.id, 87);
    recoverInterruptedDeliveries("2026-12-05T01:00:00.000Z");
    const row = testState.db!
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'recovered_interrupted'")
      .get(job!.id) as { payload_json: string };
    expect(JSON.parse(row.payload_json)).toMatchObject({ from: "running", stage: "rendering", percent: 87 });
  });

  it("没有进度事件时不编造：stage 与 percent 都是 null", () => {
    const job = seedJob();
    recoverInterruptedDeliveries("2026-12-05T01:00:00.000Z");
    const row = testState.db!
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'recovered_interrupted'")
      .get(job!.id) as { payload_json: string };
    expect(JSON.parse(row.payload_json)).toMatchObject({ from: "running", stage: null, percent: null });
  });
});
