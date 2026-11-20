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

vi.mock("../src/main/media/ffmpeg", () => ({
  ffprobeMedia: vi.fn(async () => ({ durationMs: 4000, hasAudio: true })),
}));

import { exportRender, listExportCandidates, listExportRecords } from "../src/main/services/export-service";

const PROJECT_ID = "55555555-5555-4555-8555-555555555555";
const JOB_ID = "66666666-6666-4666-8666-666666666666";

let root = "";
let sourcePath = "";
let outputDir = "";

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-export-test-"));
  outputDir = path.join(root, "output");
  fs.mkdirSync(outputDir, { recursive: true });
  sourcePath = path.join(root, "render.mp4");
  fs.writeFileSync(sourcePath, "rendered-video-content");

  testState.db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '导出项目', ?)").run(PROJECT_ID, root);
  testState.db.prepare(
    "INSERT INTO assets (id, project_id, source_path, availability_status) VALUES ('a1', ?, ?, 'available')"
  ).run(PROJECT_ID, path.join(root, "source.mp4"));
  testState.db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES ('c1', 'a1', ?, 0, 4000)"
  ).run(PROJECT_ID);
  testState.db.prepare(
    "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status) VALUES (?, 'c1', ?, ?, 'completed')"
  ).run(JOB_ID, PROJECT_ID, sourcePath);
  testState.db.prepare(
    "INSERT INTO qa_reports (id, render_job_id, overall_status, checks) VALUES ('q1', ?, 'passed', '[]')"
  ).run(JOB_ID);
  testState.db.prepare(
    "INSERT INTO approvals (id, render_job_id, decision, reviewer_label) VALUES ('ap1', ?, 'approved', '测试审核')"
  ).run(JOB_ID);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("final export", () => {
  it("copies an approved render, verifies it and records the export", async () => {
    const record = await exportRender({ renderJobId: JOB_ID, targetDir: outputDir, fileName: "成片-001.mp4" });
    const targetPath = path.join(outputDir, "成片-001.mp4");
    expect(record.status).toBe("exported");
    expect(record.target_path).toBe(targetPath);
    expect(fs.readFileSync(targetPath, "utf8")).toBe("rendered-video-content");
    expect(record.file_size_bytes).toBe(Buffer.byteLength("rendered-video-content"));
    expect(record.content_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(listExportRecords(PROJECT_ID)).toHaveLength(1);
    expect(listExportCandidates(PROJECT_ID)[0].export_path).toBe(targetPath);
    const events = testState.db!.prepare("SELECT event_type FROM task_events WHERE task_id = ? ORDER BY sequence").all(JOB_ID) as Array<{ event_type: string }>;
    expect(events.map((event) => event.event_type)).toContain("export_completed");
  });

  it("blocks export without approval", async () => {
    testState.db!.prepare("DELETE FROM approvals WHERE render_job_id = ?").run(JOB_ID);
    await expect(exportRender({ renderJobId: JOB_ID, targetDir: outputDir, fileName: "x.mp4" }))
      .rejects.toThrow(/人工批准/);
    expect(fs.existsSync(path.join(outputDir, "x.mp4"))).toBe(false);
  });

  it("blocks export when QA failed", async () => {
    testState.db!.prepare("UPDATE qa_reports SET overall_status = 'failed' WHERE render_job_id = ?").run(JOB_ID);
    await expect(exportRender({ renderJobId: JOB_ID, targetDir: outputDir, fileName: "x.mp4" }))
      .rejects.toThrow(/QA 未通过/);
  });

  it("refuses to overwrite an existing file unless explicitly allowed", async () => {
    fs.writeFileSync(path.join(outputDir, "exists.mp4"), "old");
    await expect(exportRender({ renderJobId: JOB_ID, targetDir: outputDir, fileName: "exists.mp4" }))
      .rejects.toThrow(/已存在/);
    const record = await exportRender({ renderJobId: JOB_ID, targetDir: outputDir, fileName: "exists.mp4", overwrite: true });
    expect(record.status).toBe("exported");
    expect(fs.readFileSync(path.join(outputDir, "exists.mp4"), "utf8")).toBe("rendered-video-content");
  });
});
