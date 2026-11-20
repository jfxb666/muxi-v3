import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { getTaskDetail, listTasks } from "../src/main/services/task-service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const CLIP_ID = "33333333-3333-4333-8333-333333333333";
const SINGLE_JOB_ID = "44444444-4444-4444-8444-444444444444";
const BATCH_ID = "55555555-5555-4555-8555-555555555555";
const VARIANT_ID = "66666666-6666-4666-8666-666666666666";
const BATCH_CLIP_ID = "77777777-7777-4777-8777-777777777777";
const BATCH_JOB_ID = "88888888-8888-4888-8888-888888888888";

function seed(db: DatabaseSync): void {
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '测试项目', 'C:/tmp/muxi')").run(PROJECT_ID);
  db.prepare(
    "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, has_audio) VALUES (?, ?, 'C:/tmp/source.mp4', 60000, 1920, 1080, 1)"
  ).run(ASSET_ID, PROJECT_ID);
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES (?, ?, ?, '手工片段', 1000, 8000)"
  ).run(CLIP_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent)
     VALUES (?, ?, ?, 'C:/tmp/single.mp4', 'completed', 'done', 100)`
  ).run(SINGLE_JOB_ID, CLIP_ID, PROJECT_ID);

  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '第一批', 3, 30, 60)`
  ).run(BATCH_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status)
     VALUES (?, ?, 'opening', '反转开场', '', '', 'ready', 'validated')`
  ).run(VARIANT_ID, BATCH_ID);
  db.prepare(
    `INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status)
     VALUES (?, ?, ?, '批量片段', 1000, 9000, 'derived')`
  ).run(BATCH_CLIP_ID, ASSET_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent, variant_id, batch_id, error_code, error_message)
     VALUES (?, ?, ?, 'C:/tmp/batch.mp4', 'qa_failed', 'done', 100, ?, ?, 'QA_FAILED', '黑帧阻断')`
  ).run(BATCH_JOB_ID, BATCH_CLIP_ID, PROJECT_ID, VARIANT_ID, BATCH_ID);
  db.prepare(
    `INSERT INTO qa_reports (id, render_job_id, overall_status, checks)
     VALUES ('99999999-9999-4999-8999-999999999999', ?, 'failed', ?)`
  ).run(BATCH_JOB_ID, JSON.stringify([
    { checkId: "black_frames", category: "visual", severity: "blocker", status: "failed", observedValue: "3.0s", expectedRange: "<50%", message: "黑屏", recommendedAction: "重新渲染" },
  ]));
  db.prepare(
    "INSERT INTO approvals (id, render_job_id, decision, qa_report_id) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ?, 'rejected', '99999999-9999-4999-8999-999999999999')"
  ).run(BATCH_JOB_ID);
  db.prepare(
    "INSERT INTO task_events (task_id, sequence, event_type, stage, message) VALUES (?, 1, 'queued', 'queued', '排队')"
  ).run(BATCH_JOB_ID);
  db.prepare(
    "INSERT INTO task_events (task_id, sequence, event_type, stage, message) VALUES (?, 2, 'failed', 'failed', 'QA 未通过')"
  ).run(BATCH_JOB_ID);
}

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  seed(testState.db);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
});

describe("task center queries", () => {
  it("lists single and batch tasks with joined metadata", () => {
    const rows = listTasks(PROJECT_ID);
    expect(rows).toHaveLength(2);
    const batch = rows.find((row) => row.id === BATCH_JOB_ID);
    expect(batch).toMatchObject({
      batch_name: "第一批",
      variant_title: "反转开场",
      qa_status: "failed",
      approval_decision: "rejected",
      event_count: 2,
    });
    const single = rows.find((row) => row.id === SINGLE_JOB_ID);
    expect(single?.batch_id).toBeNull();
    expect(single?.clip_name).toBe("手工片段");
  });

  it("filters failed and active tasks", () => {
    expect(listTasks(PROJECT_ID, "failed").map((row) => row.id)).toEqual([BATCH_JOB_ID]);
    expect(listTasks(PROJECT_ID, "done").map((row) => row.id)).toEqual([SINGLE_JOB_ID]);
    expect(listTasks(PROJECT_ID, "active")).toHaveLength(0);
  });

  it("returns detail with parsed QA checks and event log", () => {
    const detail = getTaskDetail(BATCH_JOB_ID);
    expect(detail?.qa?.overall_status).toBe("failed");
    expect(detail?.qa?.checks).toHaveLength(1);
    expect((detail?.qa?.checks[0] as { checkId: string }).checkId).toBe("black_frames");
    expect(detail?.events.map((event) => event.sequence)).toEqual([1, 2]);
    expect(getTaskDetail(SINGLE_JOB_ID)?.qa).toBeNull();
  });
});
