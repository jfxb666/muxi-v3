import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan } from "../src/main/services/edit-plan-service";
import { reconcileOrphanDrafts, startDelivery } from "../src/main/services/delivery-service";

/**
 * SPEC-10 §12.1 / §25.2 #3：上次进程死在「草稿已写盘、draft_exports 行还没插」之间，
 * 磁盘上会留一个没登记的草稿目录。启动时必须能识别并隔离它，否则下一次同名交付
 * 会一直撞「目录已存在」，用户看到的是「每次都失败但目录一直在」。
 */

let db: DatabaseSync;
let draftsRoot = "";

function writeSidecar(draftName: string, workflowRunId: string): string {
  const dir = join(draftsRoot, draftName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, ".muxi-workflow.json"),
    JSON.stringify({ schemaVersion: 2, workflowRunId, projectId: "p1" }, null, 2),
    "utf8"
  );
  return dir;
}

beforeEach(() => {
  draftsRoot = mkdtempSync(join(tmpdir(), "muxi-scan-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(draftsRoot, { recursive: true, force: true });
});

describe("reconcileOrphanDrafts（崩溃恢复的草稿目录扫描）", () => {
  it("没有 draft_exports 行的 delivery 草稿 → 改名隔离并留事件", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id }).jobs.find((item) => item.target === "jianying")!;
    const dir = writeSidecar("muxi_orphan_v1", `delivery:${job.id}`);

    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });

    expect(result.quarantined).toHaveLength(1);
    expect(existsSync(dir)).toBe(false);
    expect(result.quarantined[0]).toContain("-dup-2026-12-04T00-10-00-000Z");
    expect(existsSync(result.quarantined[0])).toBe(true);

    const event = db
      .prepare("SELECT kind, payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'orphan_draft_quarantined'")
      .get(job.id) as { kind: string; payload_json: string } | undefined;
    expect(event).toBeDefined();
    expect(JSON.parse(event!.payload_json).from).toBe(dir);
  });

  it("不是交付任务写的草稿（workflowRunId 不是 delivery:）→ 不碰", () => {
    const dir = writeSidecar("muxi_batch_v3", "workflow-run-abc");
    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });
    expect(result.quarantined).toHaveLength(0);
    expect(result.skipped).toContain(dir);
    expect(existsSync(dir)).toBe(true);
  });

  it("没有侧车的目录（用户自己的草稿）→ 不碰", () => {
    const dir = join(draftsRoot, "my_own_draft");
    mkdirSync(dir, { recursive: true });
    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });
    expect(result.quarantined).toHaveLength(0);
    expect(result.skipped).toContain(dir);
    expect(existsSync(dir)).toBe(true);
  });

  it("目录不存在时安全返回空", () => {
    const result = reconcileOrphanDrafts({ draftsDir: join(draftsRoot, "nope"), now: () => "2026-12-04T00:10:00.000Z" });
    expect(result).toEqual({ quarantined: [], skipped: [] });
  });

  it("草稿目录已被 draft_exports 登记 → 不隔离（那是正常产出）", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id }).jobs.find((item) => item.target === "jianying")!;
    const dir = writeSidecar("muxi_known_v1", `delivery:${job.id}`);
    db.prepare(
      `INSERT INTO draft_exports (
         id, project_id, edit_plan_id, draft_name, draft_path, main_timeline_id, timeline_count,
         sidecar_sha256, capcut_cli_version, jianying_support, lint_exit_code, generated_at
       ) VALUES ('d1', 'p1', ?, 'muxi_known_v1', ?, 'tl', 1, 'b', '0.36.0', 'supported', 0, '2026-12-04T00:00:00.000Z')`
    ).run(plan.id, dir);

    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });
    expect(result.quarantined).toHaveLength(0);
    expect(existsSync(dir)).toBe(true);
  });
});
