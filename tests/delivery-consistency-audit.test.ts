import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MEDIA_REL_PATH, buildCepSpec, seedBatch, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan, reviseEditPlan } from "../src/main/services/edit-plan-service";
import { startDelivery } from "../src/main/services/delivery-service";
import { auditDeliveryJobs } from "../src/main/services/delivery-consistency";

let db: DatabaseSync;
let testRoot = "";

afterEach(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

function newJob(targets: Array<"mp4" | "jianying"> = ["mp4"]): { jobId: string; planId: string } {
  const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
  db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
  const job = startDelivery({ editPlanId: plan.id, targets }).jobs[0]!;
  return { jobId: job.id, planId: plan.id };
}

/** 悬空引用只可能来自「关掉外键后手工改库」，测试必须模拟那个前提。 */
function withoutForeignKeyChecks(run: () => void): void {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    run();
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

function seedRenderJob(id: string): void {
  const { planId } = newJob();
  void planId;
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, preset, status, progress_stage, progress_percent, edit_plan_id)
     VALUES (?, 'clip_x', 'p1', 'C:/tmp/out.mp4', '{}', 'succeeded', 'done', 100, NULL)`,
  ).run(id);
}

function setJob(jobId: string, fields: Record<string, string | null>): void {
  const keys = Object.keys(fields);
  const sets = keys.map((key) => `${key} = ?`).join(", ");
  db.prepare(`UPDATE delivery_jobs SET ${sets} WHERE id = ?`).run(...Object.values(fields), jobId);
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  // 计划级素材检查要读磁盘：项目根用一个真实临时目录，并放好夹具引用的那个文件。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-audit-"));
  fs.writeFileSync(path.join(root, MEDIA_REL_PATH), "x");
  testRoot = root;
  seedProject(db, root);
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("交付数据自洽审计", () => {
  it("干净的数据没有结论", () => {
    newJob();
    const result = auditDeliveryJobs();
    expect(result.checked).toBe(1);
    expect(result.issues).toEqual([]);
  });

  it("已取消却挂着产物行 → cancelled_with_artifact", () => {
    const { jobId } = newJob();
    withoutForeignKeyChecks(() => {
      seedRenderJob("rj-1");
      setJob(jobId, { status: "cancelled", render_job_id: "rj-1" });
    });
    const result = auditDeliveryJobs();
    expect(result.issues.map((issue) => issue.kind)).toContain("cancelled_with_artifact");
    expect(result.issues[0]!.jobId).toBe(jobId);
  });

  it("已完成却没有任何产物 → succeeded_without_artifact", () => {
    const { jobId } = newJob();
    setJob(jobId, { status: "succeeded" });
    const result = auditDeliveryJobs();
    expect(result.issues.map((issue) => issue.kind)).toEqual(["succeeded_without_artifact"]);
  });

  it("子行 id 指向不存在的记录 → dangling_reference", () => {
    const { jobId } = newJob();
    withoutForeignKeyChecks(() => {
      setJob(jobId, { status: "succeeded", render_job_id: "rj-missing" });
    });
    const kinds = auditDeliveryJobs().issues.map((issue) => issue.kind);
    expect(kinds).toContain("dangling_reference");
  });

  it("按项目过滤，不越界看别的项目", () => {
    const { jobId } = newJob();
    setJob(jobId, { status: "succeeded" });
    expect(auditDeliveryJobs({ projectId: "p1" }).issues).toHaveLength(1);
    expect(auditDeliveryJobs({ projectId: "p-other" }).checked).toBe(0);
  });
});

describe("待定口径的实测跟着计划走（§26.82）", () => {
  it("片尾与模板从 spec 里算出来，而不是靠文档拍脑袋", () => {
    const plan = createEditPlan({
      projectId: "p1",
      spec: buildCepSpec({
        outro: { kind: "asset", assetId: "o1", libraryId: null, relPath: "outro.mp4", assetSha256: "0".repeat(64), durationMs: 3_000, displayName: "片尾" },
        template: { kind: "asset", assetId: "t1", libraryId: null, relPath: "tpl.mp4", assetSha256: "1".repeat(64), durationMs: 1_000, loop: true, displayName: "模板" },
      }),
      createdBy: "test",
    });
    db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
    const audit = auditDeliveryJobs({ projectId: "p1" });
    expect(audit.policy.withOutro).toBe(1);
    expect(audit.policy.outroMs).toBe(3_000);
    expect(audit.policy.templateShort).toBe(1);
    expect(audit.policy.templateGapMs).toBeGreaterThan(0);
  });

  it("规格解析不了的计划不参与，也不把审计搞崩", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
    db.prepare("UPDATE edit_plans SET status = 'validated', spec_json = '{broken' WHERE id = ?").run(plan.id);
    const audit = auditDeliveryJobs({ projectId: "p1" });
    expect(audit.policy.plans).toBe(0);
    expect(audit.checked).toBeGreaterThanOrEqual(0);
  });
});

describe("素材没登记的代价（§26.83）", () => {
  it("绑定挂在资产表之外的路径会被数出来", () => {
    // 登记过的那条要真的在 assets 里：先插一行与它路径完全一致的素材。
    db.prepare("INSERT INTO assets (id, project_id, source_path, has_audio, availability_status) VALUES ('a1', 'p1', ?, 1, 'available')").run(path.join(testRoot, MEDIA_REL_PATH));
    db.prepare("INSERT INTO outro_library (id, project_id, name, asset_path, asset_kind) VALUES ('o1', 'p1', '片尾A', 'D:/x/outro.mp4', 'video')").run();
    db.prepare("INSERT INTO outro_library (id, project_id, name, asset_path, asset_kind) VALUES ('o2', 'p1', '片尾B', ?, 'video')").run(path.join(testRoot, MEDIA_REL_PATH));
    seedBatch(db, { projectId: "p1", batchId: "b1", variantId: "v1" });
    seedBatch(db, { projectId: "p1", batchId: "b2", variantId: "v2" });
    db.prepare("INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json) VALUES ('a1', 'v1', 'o1', 'manual', 1, '{}')").run();
    db.prepare("INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json) VALUES ('a2', 'v2', 'o2', 'manual', 1, '{}')").run();
    const audit = auditDeliveryJobs({ projectId: "p1" });
    expect(audit.overlays.outroBindings).toBe(2);
    expect(audit.overlays.outroUnregistered).toBe(1);
    expect(audit.overlays.templateBindings).toBe(0);
  });
});

describe("没登记的绑定要指名道姓（§26.84）", () => {
  it("明细里给出类型、名称与路径，且与汇总条数一致", () => {
    db.prepare("INSERT INTO assets (id, project_id, source_path, has_audio, availability_status) VALUES ('a1', 'p1', ?, 1, 'available')").run(path.join(testRoot, MEDIA_REL_PATH));
    db.prepare("INSERT INTO outro_library (id, project_id, name, asset_path, asset_kind) VALUES ('o1', 'p1', '片尾B', ?, 'video')").run(path.join(testRoot, MEDIA_REL_PATH));
    db.prepare("INSERT INTO outro_library (id, project_id, name, asset_path, asset_kind) VALUES ('o2', 'p1', '片尾A', 'D:/x/lost.mp4', 'video')").run();
    seedBatch(db, { projectId: "p1", batchId: "b1", variantId: "v1" });
    seedBatch(db, { projectId: "p1", batchId: "b2", variantId: "v2" });
    db.prepare("INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json) VALUES ('a1', 'v1', 'o1', 'manual', 1, '{}')").run();
    db.prepare("INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json) VALUES ('a2', 'v2', 'o2', 'manual', 1, '{}')").run();

    const audit = auditDeliveryJobs({ projectId: "p1" });
    expect(audit.overlays.outroUnregistered).toBe(1);
    expect(audit.overlayIssues).toEqual([{ kind: "outro", name: "片尾A", path: "D:/x/lost.mp4" }]);
  });
});

describe("取代关系只剩一半（§26.90）", () => {
  it("正常改版之后不报；把后继删掉就报「找不到取代它的新版本」", () => {
    const base = createEditPlan({ projectId: "p1", createdBy: "tester", spec: buildCepSpec() });
    const next = reviseEditPlan({
      editPlanId: base.id,
      createdBy: "tester",
      segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 3000 }],
    });
    const clean = auditDeliveryJobs({ projectId: "p1" });
    expect(clean.issues.filter((issue) => issue.kind === "plan_superseded_broken")).toEqual([]);

    // 模拟版本链断掉：后继行被删，旧行仍停在 superseded（外键默认阻止，只能在关掉外键时造）。
    withoutForeignKeyChecks(() => {
      db.prepare("DELETE FROM edit_plans WHERE id = ?").run(next.id);
    });
    const broken = auditDeliveryJobs({ projectId: "p1" });
    const hits = broken.issues.filter((issue) => issue.kind === "plan_superseded_broken");
    expect(hits).toHaveLength(1);
    expect(hits[0].detail).toContain("找不到取代它的新版本");
  });
});
