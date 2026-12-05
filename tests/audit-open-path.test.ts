import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import type { DeliveryAuditDto } from "../src/shared/schemas/delivery-ipc";
import { DeliveryAuditPanel } from "../src/renderer/src/components/DeliveryAuditPanel";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { auditDeliveryJobs } = await import("../src/main/services/delivery-consistency");

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-audit-open-"));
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
  db.prepare(
    `INSERT INTO edit_plans (id, project_id, batch_id, variant_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json, expected_duration_ms, status, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run("plan_1", "p1", null, null, 1, 1, "b".repeat(64), JSON.stringify({ sources: [] }), "{}", 2000, "validated", "t", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("自检：每条残留能直接打开", () => {
  it("失败草稿的条目带磁盘路径，面板给「在文件夹中打开」", () => {
    const draftPath = path.join(root, "MUXI-5");
    fs.mkdirSync(draftPath, { recursive: true });
    testState.db!
      .prepare(
        `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, checks_json, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run("job_1", "p1", "plan_1", "jianying", "k1", "b".repeat(64), 1, "failed", JSON.stringify({ facts: { errorDetails: { draftPath } } }), "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");

    const audit = auditDeliveryJobs({ projectId: "p1" });
    expect(audit.issues[0]?.path).toBe(draftPath);

    // 明细默认收起，静态渲染看不到按钮：按源码断言接线（真正的点击路径是 Electron shell）。
    const panel = fs.readFileSync("src/renderer/src/components/DeliveryAuditPanel.tsx", "utf8");
    expect(panel).toContain("issue.path &&");
    expect(panel).toContain("showItemInFolder(issue.path!)");
    expect(panel).toContain("在文件夹中打开");
    const html = renderToStaticMarkup(h(DeliveryAuditPanel, { audit, busy: "", onRun: () => {} }));
    expect(html).toContain("自检");
  });

  it("没有磁盘位置的条目不带 path，界面不会出现空按钮", () => {
    testState.db!
      .prepare(
        `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, checks_json, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run("job_2", "p1", "plan_1", "mp4", "k2", "b".repeat(64), 1, "succeeded", null, "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
    const audit = auditDeliveryJobs({ projectId: "p1" });
    expect(audit.issues.every((item) => item.path === undefined)).toBe(true);
  });

  it("成片缺失指向所在目录（文件已经不在了，只能定位目录）", () => {
    const missing = path.join(root, "out", "final.mp4");
    fs.mkdirSync(path.dirname(missing), { recursive: true });
    testState.db!.prepare("INSERT INTO assets (id, project_id, source_path, created_at, updated_at) VALUES ('a1','p1',?,'2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z')").run(missing);
    testState.db!.prepare("INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms) VALUES ('c1','a1','p1','片段',0,2000)").run();
    testState.db!
      .prepare(
        `INSERT INTO render_jobs (id, project_id, clip_id, variant_id, status, output_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`
      )
      .run("rj1", "p1", "c1", null, "succeeded", missing, "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
    testState.db!
      .prepare(
        `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, render_job_id, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run("job_3", "p1", "plan_1", "mp4", "k3", "b".repeat(64), 1, "succeeded", "rj1", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");

    const audit = auditDeliveryJobs({ projectId: "p1" });
    const missingIssue = audit.issues.find((item) => item.kind === "mp4_output_missing");
    expect(missingIssue?.path).toBe(path.dirname(missing));
  });
});
