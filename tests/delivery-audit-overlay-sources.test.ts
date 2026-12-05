import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

/** 自检的「计划引用的素材还在不在」也要看片尾/模板（§26.96）。 */
const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { auditDeliveryJobs } = await import("../src/main/services/delivery-consistency");

let root = "";

function spec(outroRelPath: string | null): string {
  return JSON.stringify({
    sources: [{ assetId: "a1", relPath: "media/a1.mp4" }],
    segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 1000 }],
    outro: outroRelPath ? { relPath: outroRelPath, durationMs: 3000, displayName: "片尾" } : null,
    template: null,
  });
}

function seedPlan(db: DatabaseSync, id: string, specJson: string) {
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, "p1", null, null, 1, 1, "b".repeat(64), specJson, "{}", 2000, "validated", "test", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-audit-overlay-"));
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
  fs.mkdirSync(path.join(root, "media"), { recursive: true });
  fs.writeFileSync(path.join(root, "media", "a1.mp4"), "x");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("自检要发现片尾文件丢了", () => {
  it("片尾不在 → 报 plan_source_missing 并点名路径", () => {
    seedPlan(testState.db!, "plan_bad", spec("outro.mp4"));
    const issue = auditDeliveryJobs({}).issues.find((item) => item.kind === "plan_source_missing");
    expect(issue).toBeDefined();
    expect(JSON.stringify(issue)).toContain("outro.mp4");
  });

  it("片尾也在 → 不报", () => {
    fs.writeFileSync(path.join(root, "outro.mp4"), "x");
    seedPlan(testState.db!, "plan_ok", spec("outro.mp4"));
    expect(auditDeliveryJobs({}).issues.some((item) => item.kind === "plan_source_missing")).toBe(false);
  });
});
