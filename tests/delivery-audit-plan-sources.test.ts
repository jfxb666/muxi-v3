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

function spec(relPaths: string[]): string {
  return JSON.stringify({
    sources: relPaths.map((relPath, index) => ({
      assetId: `a${index}`,
      assetSha256: "a".repeat(64),
      relPath,
      durationMs: 2000,
      width: 320,
      height: 240,
      fpsNum: 25,
      fpsDen: 1,
      hasAudio: true,
    })),
  });
}

function seedProject(db: DatabaseSync, rootPath: string) {
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    rootPath,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

function seedPlan(db: DatabaseSync, id: string, specJson: string, status = "validated", version = 1) {
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    "p1",
    null,
    null,
    1,
    version,
    "b".repeat(64),
    specJson,
    "{}",
    2000,
    status,
    "test",
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-audit-src-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
  fs.mkdirSync(path.join(root, "media"), { recursive: true });
  fs.writeFileSync(path.join(root, "media", "a1.mp4"), "x");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("自检：计划引用的素材还在不在", () => {
  it("素材还在时不出问题", () => {
    seedPlan(testState.db!, "plan_ok", spec(["media/a1.mp4"]));
    const audit = auditDeliveryJobs({});
    expect(audit.plansChecked).toBe(1);
    expect(audit.issues).toHaveLength(0);
  });

  it("素材被删之后计划仍在，自检要点出来", () => {
    seedPlan(testState.db!, "plan_gone", spec(["media/a1.mp4"]));
    fs.rmSync(path.join(root, "media", "a1.mp4"));

    const audit = auditDeliveryJobs({});
    expect(audit.issues).toHaveLength(1);
    const issue = audit.issues[0]!;
    expect(issue.kind).toBe("plan_source_missing");
    expect(issue.jobId).toBe("");
    expect(issue.editPlanId).toBe("plan_gone");
    expect(issue.detail).toContain("media/a1.mp4");
  });

  it("只有可交付状态（validated / locked）才查素材", () => {
    seedPlan(testState.db!, "plan_draft", spec(["media/a1.mp4"]), "draft", 2);
    seedPlan(testState.db!, "plan_superseded", spec(["media/a1.mp4"]), "superseded", 1);
    fs.rmSync(path.join(root, "media", "a1.mp4"));

    const audit = auditDeliveryJobs({});
    expect(audit.plansChecked).toBe(0);
    // 这里只断言「素材缺失」不报；人造的 superseded 行没有后继，会以取代关系断裂被报出（§26.90）。
    expect(audit.issues.filter((issue) => issue.kind === "plan_source_missing")).toHaveLength(0);
  });

  it("规格解析不了时按全部缺失报出，而不是静默跳过", () => {
    seedPlan(testState.db!, "plan_broken", "{ not json");
    const audit = auditDeliveryJobs({});
    expect(audit.issues).toHaveLength(1);
    expect(audit.issues[0]!.detail).toContain("规格无法解析");
  });

  it("素材引用多个、只缺一个时，只报缺失的那一个", () => {
    fs.writeFileSync(path.join(root, "media", "a2.mp4"), "y");
    seedPlan(testState.db!, "plan_partial", spec(["media/a1.mp4", "media/a2.mp4"]));
    fs.rmSync(path.join(root, "media", "a1.mp4"));

    const audit = auditDeliveryJobs({});
    expect(audit.issues).toHaveLength(1);
    expect(audit.issues[0]!.detail).toContain("media/a1.mp4");
    expect(audit.issues[0]!.detail).not.toContain("media/a2.mp4");
  });
});
