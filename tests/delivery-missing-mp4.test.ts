import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp/muxi-test" } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db as DatabaseSync }));

const { runMigrations } = await import("../src/main/database/migrations");
const { auditDeliveryJobs } = await import("../src/main/services/delivery-consistency");

const ROOT = mkdtempSync(join(tmpdir(), "muxi-missing-mp4-"));
const OUT = join(ROOT, "out.mp4");

function seed(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '项目', ?)").run(ROOT);
  writeFileSync(join(ROOT, "source.mp4"), "x");
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, has_audio, availability_status, file_size_bytes)
     VALUES ('a1', 'p1', ?, ?, 60000, 1080, 1920, 1, 'available', 1)`,
  ).run(join(ROOT, "source.mp4"), "a".repeat(64));
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES ('c1', 'a1', 'p1', 0, 2000)",
  ).run();
  db.prepare(
    "INSERT INTO render_jobs (id, clip_id, project_id, output_path, status) VALUES ('r1', 'c1', 'p1', ?, 'completed')",
  ).run(OUT);
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json,
      expected_duration_ms, status, created_by)
     VALUES ('plan_1', 'p1', 1, 1, ?, '{}', '{}', 2000, 'locked', 'test')`,
  ).run("b".repeat(64));
  db.prepare(
    `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version,
      status, render_job_id, attempt)
     VALUES ('job_1', 'p1', 'plan_1', 'mp4', 'k1', ?, 1, 'succeeded', 'r1', 1)`,
  ).run("b".repeat(64));
  return db;
}

beforeEach(() => {
  state.db = seed();
});

afterAll(() => {
  state.db?.close();
  rmSync(ROOT, { recursive: true, force: true });
});

describe("成片文件不在了（§26.50）", () => {
  it("任务已完成但成片文件被清掉 → 报一条并给出路径", () => {
    const issues = auditDeliveryJobs({ projectId: "p1" }).issues.filter((i) => i.kind === "mp4_output_missing");
    expect(issues).toHaveLength(1);
    expect(issues[0]!.jobId).toBe("job_1");
    expect(issues[0]!.detail).toContain("成片文件不在磁盘上");
    expect(issues[0]!.detail).toContain("out.mp4");
  });

  it("文件在就不报", () => {
    writeFileSync(OUT, "mp4");
    expect(auditDeliveryJobs({ projectId: "p1" }).issues.filter((i) => i.kind === "mp4_output_missing")).toEqual([]);
  });

  it("没完成的任务不查文件——它本来就没有成片", () => {
    state.db!.prepare("UPDATE delivery_jobs SET status = 'failed' WHERE id = 'job_1'").run();
    expect(auditDeliveryJobs({ projectId: "p1" }).issues.filter((i) => i.kind === "mp4_output_missing")).toEqual([]);
  });
});
