import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { recoverInterruptedJobs } from "../src/main/services/recovery-service";

const PROJECT_ID = "66666666-6666-4666-8666-666666666666";
const ASSET_ID = "recovery-asset";
const CLIP_ID = "recovery-clip";
const JOB_ID = "recovery-job";

let root = "";
let outputPath = "";

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-recovery-"));
  outputPath = path.join(root, "render.mp4");
  testState.db.prepare(
    "INSERT INTO projects (id, name, root_path) VALUES (?, '恢复项目', ?)"
  ).run(PROJECT_ID, root);
  testState.db.prepare(
    "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES (?, ?, ?, 'available')"
  ).run(ASSET_ID, PROJECT_ID, path.join(root, "source.mp4"));
  testState.db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES (?, ?, ?, 0, 4000)"
  ).run(CLIP_ID, ASSET_ID, PROJECT_ID);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  fs.rmSync(root, { recursive: true, force: true });
});

function addJob(status: string): void {
  testState.db!.prepare(
    "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status) VALUES (?, ?, ?, ?, ?)"
  ).run(JOB_ID, CLIP_ID, PROJECT_ID, outputPath, status);
}

describe("interrupted render recovery", () => {
  it("never treats a leftover output as a completed current render", () => {
    addJob("running");
    fs.writeFileSync(outputPath, "stale-output");
    fs.writeFileSync(`${outputPath}.partial`, "partial");

    const report = recoverInterruptedJobs();
    const job = testState.db!.prepare("SELECT status, error_code, error_message FROM render_jobs WHERE id = ?")
      .get(JOB_ID) as { status: string; error_code: string; error_message: string };

    expect(job.status).toBe("failed");
    expect(job.error_code).toBe("APP_RESTART");
    expect(job.error_message).toContain("遗留输出");
    expect(fs.existsSync(outputPath)).toBe(true);
    expect(fs.existsSync(`${outputPath}.partial`)).toBe(false);
    expect(report.markedFailed).toBe(1);
    expect(report.preservedOutputs).toBe(1);
    expect(report.orphanPartials).toBe(1);
  });

  it("marks an interrupted QA pass as failed instead of completed", () => {
    addJob("qa_checking");
    fs.writeFileSync(outputPath, "rendered-output");

    const report = recoverInterruptedJobs();
    const job = testState.db!.prepare("SELECT status, error_message FROM render_jobs WHERE id = ?")
      .get(JOB_ID) as { status: string; error_message: string };

    expect(job.status).toBe("failed");
    expect(job.error_message).toContain("QA 中断");
    expect(report.markedFailed).toBe(1);
    expect(report.preservedOutputs).toBe(1);
  });

  it("marks interrupted jobs without output as retryable failures", () => {
    addJob("running");
    const report = recoverInterruptedJobs();
    const job = testState.db!.prepare("SELECT status, error_message FROM render_jobs WHERE id = ?")
      .get(JOB_ID) as { status: string; error_message: string };

    expect(job.status).toBe("failed");
    expect(job.error_message).toContain("可重试");
    expect(report.markedFailed).toBe(1);
    expect(report.preservedOutputs).toBe(0);
  });
});
