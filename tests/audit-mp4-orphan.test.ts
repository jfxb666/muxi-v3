import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCleanupList } from "../src/shared/cleanup-list";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { auditDeliveryJobs } = await import("../src/main/services/delivery-consistency");

let root = "";

function seed(db: DatabaseSync, planStatus: string) {
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    root,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run("plan_2", "p1", null, null, 1, 2, "b".repeat(64), JSON.stringify({ sources: [] }), "{}", 2000, planStatus, "t", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
  db.prepare("INSERT INTO assets (id, project_id, source_path, created_at, updated_at) VALUES ('a1','p1',?,'2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z')").run(path.join(root, "src.mp4"));
  db.prepare("INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES ('c1','a1','p1','片段',0,2000)").run();
}

function seedJob(db: DatabaseSync, outputPath: string) {
  db.prepare(
    "INSERT INTO render_jobs (id, project_id, clip_id, variant_id, status, output_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)"
  ).run("rj1", "p1", "c1", null, "succeeded", outputPath, "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
  db.prepare(
    `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, render_job_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run("job_1", "p1", "plan_2", "mp4", "k1", "b".repeat(64), 1, "succeeded", "rj1", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-mp4-orphan-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("旧版本成片的残留", () => {
  it("计划被取代而成片还在磁盘上 → mp4_orphan，带体量", () => {
    seed(testState.db!, "superseded");
    const output = path.join(root, "out", "final.mp4");
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, Buffer.alloc(4096));
    seedJob(testState.db!, output);

    const audit = auditDeliveryJobs({ projectId: "p1" });
    const issue = audit.issues.find((item) => item.kind === "mp4_orphan");
    expect(issue?.path).toBe(output);
    expect(issue?.bytes).toBe(4096);
    expect(audit.orphanMp4Bytes).toBe(4096);
    expect(issue?.detail).toContain("v2");
    expect(issue?.detail).toContain("4.0 KB");
  });

  it("计划仍然有效时不报（那是正常产物）", () => {
    seed(testState.db!, "validated");
    const output = path.join(root, "out", "final.mp4");
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, Buffer.alloc(10));
    seedJob(testState.db!, output);
    expect(auditDeliveryJobs({ projectId: "p1" }).issues).toHaveLength(0);
  });

  it("进得了清理清单，按成片分组", () => {
    const audit = {
      checked: 1,
      issues: [
        { kind: "mp4_orphan", jobId: "job_1", editPlanId: "plan_2", target: "mp4", detail: "x", path: "/d/final.mp4", bytes: 4096, files: 1 },
      ],
    };
    const text = buildCleanupList(audit, new Date("2026-12-05T13:00:00.000Z"));
    expect(text).toContain("## 被取代版本渲染出的成片");
    expect(text).toContain("/d/final.mp4（4.0 KB，1 个文件）");
  });
});
