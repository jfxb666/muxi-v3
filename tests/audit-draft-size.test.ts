import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { directorySize, formatBytes } from "../src/main/services/directory-size";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { auditDeliveryJobs } = await import("../src/main/services/delivery-consistency");

let root = "";

function seedBase(db: DatabaseSync, rootPath: string) {
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    rootPath,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run("plan_1", "p1", null, null, 1, 1, "b".repeat(64), JSON.stringify({ sources: [] }), "{}", 2000, "validated", "t", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
}

function seedFailedJob(db: DatabaseSync, draftPath: string) {
  db.prepare(
    `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, checks_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    "job_1",
    "p1",
    "plan_1",
    "jianying",
    "key_1",
    "b".repeat(64),
    1,
    "failed",
    JSON.stringify({ facts: { errorDetails: { draftPath } } }),
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-dirsize-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedBase(db, root);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("目录体量", () => {
  it("递归累加文件大小", () => {
    const dir = path.join(root, "MUXI-1");
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "a.json"), Buffer.alloc(1000));
    fs.writeFileSync(path.join(dir, "sub", "b.json"), Buffer.alloc(500));
    expect(directorySize(dir)).toEqual({ bytes: 1500, files: 2, truncated: false });
  });

  it("文件数超上限时标 truncated，不假装数完了", () => {
    const dir = path.join(root, "MUXI-2");
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 10; i += 1) fs.writeFileSync(path.join(dir, `f${i}.json`), "x");
    const size = directorySize(dir, { maxFiles: 4 });
    expect(size.truncated).toBe(true);
    expect(size.files).toBeLessThan(10);
  });

  it("目录不存在时安静返回 0", () => {
    expect(directorySize(path.join(root, "nope"))).toEqual({ bytes: 0, files: 0, truncated: false });
  });

  it("formatBytes 的档位", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12.0 MB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.0 GB");
  });
});

describe("自检把失败了留下的草稿体量算出来", () => {
  it("detail 里带体量与文件数，合计进 failedDraftBytes", () => {
    const dir = path.join(root, "MUXI-3");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "draft_content.json"), Buffer.alloc(2048));
    seedFailedJob(testState.db!, dir);

    const audit = auditDeliveryJobs({ projectId: "p1" });
    expect(audit.failedDraftBytes).toBe(2048);
    expect(audit.failedDraftTruncated).toBe(false);
    expect(audit.issues[0]?.detail).toContain("2.0 KB");
    expect(audit.issues[0]?.detail).toContain("1 个文件");
  });

  it("没有残留时合计是 0", () => {
    expect(auditDeliveryJobs({}).failedDraftBytes).toBe(0);
  });

  it("汇总文案报体量，但不把截断说成完整", async () => {
    const { auditSummary } = await import("../src/renderer/src/lib/delivery-audit-view");
    const base = { checked: 1, issues: [{ kind: "draft_failed_orphan", jobId: "job_1", editPlanId: "plan_1", target: "jianying", detail: "x" }] };
    expect(auditSummary({ ...base, failedDraftBytes: 2048 })).toContain("残留 2.0 KB");
    expect(auditSummary({ ...base, failedDraftBytes: 2048, failedDraftTruncated: true })).toContain("2.0 KB 以上");
    expect(auditSummary({ ...base, failedDraftBytes: 0 })).not.toContain("残留");
  });
});
