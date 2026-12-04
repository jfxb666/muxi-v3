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
const { listDeliveryJobs, startDelivery } = await import("../src/main/services/delivery-service");
const { buildCepSpec, seedProject } = await import("./helpers/cep-fixture");

let root = "";

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  testState.db = db;
  root = mkdtempSync(join(tmpdir(), "muxi-extras-"));
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  rmSync(root, { recursive: true, force: true });
});

const NOW = "2026-12-05T03:00:00.000Z";

/** 建 n 条计划、每条两个目标，共 2n 条任务行。 */
function seedJobs(plans: number, projectExists = false): void {
  const db = testState.db!;
  if (!projectExists) seedProject(db, root);
  for (let index = 0; index < plans; index += 1) {
    const plan = createEditPlan({
      projectId: "p1",
      spec: buildCepSpec({ segments: buildCepSpec().segments.map((seg) => ({ ...seg })) }),
      createdBy: "test",
      now: NOW,
    });
    startDelivery({ editPlanId: plan.id, now: NOW });
  }
}

function countPrepares<T>(db: DatabaseSync, body: () => T): { result: T; prepares: number } {
  const original = db.prepare.bind(db);
  let prepares = 0;
  (db as unknown as { prepare: typeof original }).prepare = ((sql: string) => {
    prepares += 1;
    return original(sql);
  }) as typeof original;
  try {
    return { result: body(), prepares };
  } finally {
    (db as unknown as { prepare: typeof original }).prepare = original;
  }
}

describe("交付列表的批量回查（SPEC-10 §25.106）", () => {
  it("行数增长不会让回查次数跟着涨", () => {
    seedJobs(4); // 8 行
    const small = countPrepares(testState.db!, () => listDeliveryJobs({ projectId: "p1" }));

    seedJobs(8, true); // 再加 16 行，共 24 行
    const large = countPrepares(testState.db!, () => listDeliveryJobs({ projectId: "p1" }));

    expect(small.result).toHaveLength(8);
    expect(large.result).toHaveLength(24);
    // 常量级：1 条列表 SQL + 3 条批量回查，与行数无关。
    expect(small.prepares).toBe(4);
    expect(large.prepares).toBe(4);
  });

  it("批量回查的口径与单行版一致——取最后写入的那条事件", () => {
    seedJobs(1);
    const db = testState.db!;
    const [first, second] = listDeliveryJobs({ projectId: "p1" });
    // created_at 故意写反：判据是 rowid（写入顺序），不是时间戳。
    db.prepare(
      "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, ?, ?, 'progress', ?, ?)",
    ).run("e1", "p1", first.id, JSON.stringify({ stage: "rendering", percent: 10 }), "2026-12-05T03:00:10.000Z");
    db.prepare(
      "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, ?, ?, 'progress', ?, ?)",
    ).run("e2", "p1", first.id, JSON.stringify({ stage: "verifying", percent: 90 }), "2026-12-05T03:00:01.000Z");
    db.prepare(
      "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, ?, ?, 'succeeded', ?, ?)",
    ).run("e3", "p1", second.id, JSON.stringify({ timings: { portMs: 4000, qaMs: 250 } }), NOW);

    const jobs = listDeliveryJobs({ projectId: "p1" });
    const progressJob = jobs.find((job) => job.id === first.id)!;
    const timingJob = jobs.find((job) => job.id === second.id)!;

    expect(progressJob.progress).toMatchObject({ stage: "verifying", percent: 90 });
    expect(progressJob.timings).toBeNull();
    expect(timingJob.timings).toEqual({ portMs: 4000, qaMs: 250 });
    // 版本与链头同样来自批量回查。
    expect(typeof progressJob.planVersion).toBe("number");
    expect(progressJob.planIsHead).toBe(true);
  });

  it("空列表不产生任何回查", () => {
    seedProject(testState.db!, root);
    const { result, prepares } = countPrepares(testState.db!, () => listDeliveryJobs({ projectId: "p1" }));
    expect(result).toEqual([]);
    expect(prepares).toBe(1);
  });
});
