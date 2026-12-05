import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { auditDeliveryJobs } = await import("../src/main/services/delivery-consistency");

let root = "";

function seedProject(db: DatabaseSync, rootPath: string) {
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    rootPath,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

function seedPlan(db: DatabaseSync, id: string) {
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    "p1",
    null,
    null,
    1,
    1,
    "b".repeat(64),
    JSON.stringify({ sources: [] }),
    "{}",
    2000,
    "validated",
    "test",
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

function seedFailedJob(db: DatabaseSync, id: string, checksJson: string | null, target = "jianying") {
  db.prepare(
    `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, checks_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    "p1",
    "plan_1",
    target,
    `key_${id}`,
    "b".repeat(64),
    1,
    "failed",
    checksJson,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-audit-draft-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
  seedPlan(db, "plan_1");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("自检：失败时留下的草稿目录", () => {
  it("目录还在就报出来，并指出是哪个任务", () => {
    const draftPath = path.join(root, "MUXI-9");
    fs.mkdirSync(draftPath, { recursive: true });
    seedFailedJob(
      testState.db!,
      "job_1",
      JSON.stringify({ facts: { errorDetails: { draftPath, stage: "structure" } } })
    );

    const audit = auditDeliveryJobs({ projectId: "p1" });
    const issue = audit.issues.find((item) => item.kind === "draft_failed_orphan");
    expect(issue?.jobId).toBe("job_1");
    expect(issue?.detail).toContain(draftPath);
  });

  it("目录已被用户删掉就不再报（自检不是记账员）", () => {
    seedFailedJob(
      testState.db!,
      "job_1",
      JSON.stringify({ facts: { errorDetails: { draftPath: path.join(root, "gone") } } })
    );

    expect(auditDeliveryJobs({}).issues).toHaveLength(0);
  });

  it("失败的 mp4 任务没有草稿现场，不报", () => {
    const draftPath = path.join(root, "MUXI-9");
    fs.mkdirSync(draftPath, { recursive: true });
    seedFailedJob(testState.db!, "job_1", JSON.stringify({ facts: { errorDetails: { draftPath } } }), "mp4");

    expect(auditDeliveryJobs({}).issues).toHaveLength(0);
  });

  it("checks_json 坏掉或没有 errorDetails 时安静跳过，不抛", () => {
    seedFailedJob(testState.db!, "job_1", "{not json");
    seedFailedJob(testState.db!, "job_2", JSON.stringify({ facts: {} }));
    expect(() => auditDeliveryJobs({})).not.toThrow();
    expect(auditDeliveryJobs({}).issues).toHaveLength(0);
  });

  it("渲染层给这一类一个说得清的标题", async () => {
    const { auditKindCopy } = await import("../src/renderer/src/lib/delivery-audit-view");
    expect(auditKindCopy("draft_failed_orphan").label).toBe("失败时留下的草稿目录");
    expect(auditKindCopy("draft_failed_orphan").hint).toContain("自行删除");
  });
});
