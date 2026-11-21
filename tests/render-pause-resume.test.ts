import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { cancelRender, pauseRender, resumeRender } from "../src/main/services/render-service";

function seedProject(db: DatabaseSync, rootPath: string): void {
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '测试项目', ?)").run(rootPath);
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, availability_status, has_audio)
     VALUES ('a1', 'p1', ?, 'available', 1)`
  ).run(path.join(rootPath, "source.mp4"));
  db.prepare(
    `INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status)
     VALUES ('c1', 'a1', 'p1', 'clip', 0, 2000, 'draft')`
  ).run();
}

function insertJob(
  db: DatabaseSync,
  input: {
    id: string;
    status: string;
    clipId?: string;
    outputPath: string;
    variantId?: string;
    batchId?: string;
  }
): void {
  db.prepare(
    `INSERT INTO render_jobs (
       id, clip_id, project_id, output_path, status, progress_stage, variant_id, batch_id
     ) VALUES (?, ?, 'p1', ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.clipId ?? "c1",
    input.outputPath,
    input.status,
    input.status,
    input.variantId ?? null,
    input.batchId ?? null
  );
}

function getJob(db: DatabaseSync, id: string): { status: string; pause_requested: number } {
  return db.prepare("SELECT status, pause_requested FROM render_jobs WHERE id = ?").get(id) as {
    status: string;
    pause_requested: number;
  };
}

function getClipStatus(db: DatabaseSync, id: string): string {
  return (db.prepare("SELECT status FROM clips WHERE id = ?").get(id) as { status: string }).status;
}

describe("render pause, cancel and resume semantics", () => {
  let db: DatabaseSync;
  let tempRoot: string;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-render-pause-test-"));
    seedProject(db, tempRoot);
  });

  afterEach(() => {
    testState.db = null;
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("rejects pausing a job that is already in QA instead of pretending it paused", () => {
    const outputPath = path.join(tempRoot, "qa.mp4");
    insertJob(db, { id: "j-qa", status: "qa_checking", outputPath });

    expect(() => pauseRender("j-qa")).toThrow("QA 校验阶段不可暂停");
    expect(getJob(db, "j-qa")).toMatchObject({ status: "qa_checking", pause_requested: 0 });
  });

  it("rejects cancelling a job that is already in QA instead of leaving it running", () => {
    const outputPath = path.join(tempRoot, "qa-cancel.mp4");
    insertJob(db, { id: "j-qa-cancel", status: "qa_checking", outputPath });

    expect(() => cancelRender("j-qa-cancel")).toThrow("QA 校验阶段不可取消");
    expect(getJob(db, "j-qa-cancel").status).toBe("qa_checking");
  });

  it("moves a queued single clip to paused instead of leaving it rendering", () => {
    db.prepare("UPDATE clips SET status = 'rendering' WHERE id = 'c1'").run();
    insertJob(db, { id: "j-queued", status: "queued", outputPath: path.join(tempRoot, "queued.mp4") });

    expect(pauseRender("j-queued")).toBe(true);
    expect(getJob(db, "j-queued")).toMatchObject({ status: "paused", pause_requested: 1 });
    expect(getClipStatus(db, "c1")).toBe("paused");
  });

  it("moves a cancelled paused single clip out of the rendering state", () => {
    db.prepare("UPDATE clips SET status = 'paused' WHERE id = 'c1'").run();
    insertJob(db, { id: "j-paused", status: "paused", outputPath: path.join(tempRoot, "paused.mp4") });

    expect(cancelRender("j-paused")).toBe(true);
    expect(getJob(db, "j-paused").status).toBe("cancelled");
    expect(getClipStatus(db, "c1")).toBe("cancelled");
  });

  it("does not mutate a paused variant job when its batch no longer exists", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    const outputPath = path.join(tempRoot, "variant.mp4");
    fs.writeFileSync(outputPath, "existing-output", "utf8");
    db.prepare("UPDATE clips SET status = 'paused' WHERE id = 'c1'").run();
    insertJob(db, {
      id: "j-variant-missing",
      status: "paused",
      outputPath,
      variantId: "v-missing",
      batchId: "b-missing",
    });

    expect(() => resumeRender("j-variant-missing")).toThrow("方案或批次已不存在");
    expect(getJob(db, "j-variant-missing")).toMatchObject({ status: "paused", pause_requested: 0 });
    expect(fs.readFileSync(outputPath, "utf8")).toBe("existing-output");
    expect(fs.existsSync(`${outputPath}.previous`)).toBe(false);
  });

  it("does not mutate a paused clip job when its clip no longer exists", () => {
    db.exec("PRAGMA foreign_keys = OFF");
    const outputPath = path.join(tempRoot, "missing-clip.mp4");
    fs.writeFileSync(outputPath, "existing-output", "utf8");
    insertJob(db, { id: "j-missing-clip", status: "paused", clipId: "missing", outputPath });

    expect(() => resumeRender("j-missing-clip")).toThrow("关联片段不存在");
    expect(getJob(db, "j-missing-clip")).toMatchObject({ status: "paused", pause_requested: 0 });
    expect(fs.readFileSync(outputPath, "utf8")).toBe("existing-output");
    expect(fs.existsSync(`${outputPath}.previous`)).toBe(false);
  });
});
