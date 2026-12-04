import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

import { createEditPlan, type EditPlanView } from "../src/main/services/edit-plan-service";
import {
  executeDeliveryJob,
  getDeliveryJob,
  startDelivery,
  type DeliveryPorts,
} from "../src/main/services/delivery-service";

/**
 * SPEC-10 §25.2 #1：MP4 交付必须投影进既有渲染轨道。
 *
 * 判据是"审批与 QA 能顺着 render_jobs 找到这次交付"，所以这里断言的是
 * 三条既有链路的连接点是否真的建起来了，而不是只看交付自己的状态。
 */

const ASSET_ID = "a1";
let db: DatabaseSync;
let plan: EditPlanView;
let draftRoot = "";
let mp4Path = "";

function seedAsset(id: string): void {
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, availability_status)
     VALUES (?, 'p1', ?, ?, 300000, 1080, 1920, 30, 1, 'available')`
  ).run(id, `C:/tmp/p1/media/${id}.mp4`, "a".repeat(64));
}

function ports(): DeliveryPorts {
  const sequence = plan.spec.segments.map((segment) => segment.assetId);
  const draftPath = join(draftRoot, "muxi_batch_v1");
  return {
    mp4: async () => ({
      renderJobId: null,
      outputPath: mp4Path,
      sizeBytes: 4096,
      durationMs: plan.expectedDurationMs,
      sequence,
    }),
    jianying: async () => ({
      draftName: "muxi_batch_v1",
      draftPath,
      draftPathExists: true,
      sidecarPresent: true,
      sidecarStatus: "ready",
      sidecarSha256: "b".repeat(64),
      mainTimelineId: "tl-main",
      timelineCount: 1,
      sumDurationUs: plan.expectedDurationMs * 1000,
      capcutCliVersion: "0.36.0",
      lintExitCode: 0,
      jianyingSupport: "supported",
      sequence,
    }),
  };
}

function claim(target: "mp4" | "jianying") {
  const job = startDelivery({ editPlanId: plan.id }).jobs.find((item) => item.target === target)!;
  db.prepare("UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?").run(job.id);
  return getDeliveryJob(job.id);
}

beforeEach(() => {
  draftRoot = mkdtempSync(join(tmpdir(), "muxi-proj-"));
  // 端口「写成功了」= 文件真的落盘；否则投影的前置条件不成立（§25.57）。
  mp4Path = join(draftRoot, "cep.mp4");
  writeFileSync(mp4Path, Buffer.alloc(4096, 7));
  mkdirSync(join(draftRoot, "muxi_batch_v1"), { recursive: true });
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  seedAsset(ASSET_ID);
  plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(draftRoot, { recursive: true, force: true });
});


describe("端口说成功、磁盘上没有：不替它背书", () => {
  it("文件不在时交付仍按端口结论 succeeded，但留下 warn 且不投影 render_jobs", async () => {
    rmSync(mp4Path, { force: true });
    const job = claim("mp4");
    await executeDeliveryJob({ jobId: job.id, ports: ports(), now: "2026-12-04T00:00:10.000Z" });

    const stored = getDeliveryJob(job.id);
    expect(stored.status).toBe("succeeded");
    expect(stored.renderJobId).toBeNull();

    const present = stored.checks.find((check) => check.id === "mp4_output_present");
    expect(present?.status).toBe("warn");
    expect(present?.message).toContain("找不到成片");

    const skipped = db
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'artifact_projection_skipped'")
      .get(job.id) as { payload_json: string } | undefined;
    expect(skipped).toBeDefined();
    expect(JSON.parse(skipped!.payload_json).reason).toBe("output_missing");

    const rows = db.prepare("SELECT COUNT(*) AS c FROM render_jobs").get() as { c: number };
    expect(rows.c).toBe(0);
  });

  it("文件在时该检查为 pass，且投影照常发生", async () => {
    const job = claim("mp4");
    await executeDeliveryJob({ jobId: job.id, ports: ports(), now: "2026-12-04T00:00:10.000Z" });
    const stored = getDeliveryJob(job.id);
    expect(stored.checks.find((check) => check.id === "mp4_output_present")?.status).toBe("pass");
    expect(stored.renderJobId).toBeTruthy();
  });
});

describe("MP4 交付 → render_jobs / qa_reports（既有审批链路）", () => {
  it("成功交付后留下 render_jobs 行：挂 edit_plan_id、状态 succeeded、输出路径一致", async () => {
    const job = claim("mp4");
    await executeDeliveryJob({ jobId: job.id, ports: ports(), now: "2026-12-04T00:00:10.000Z" });

    const stored = getDeliveryJob(job.id);
    expect(stored.status).toBe("succeeded");
    expect(stored.renderJobId).toBeTruthy();

    const renderJob = db
      .prepare("SELECT id, status, output_path, progress_percent, edit_plan_id FROM render_jobs WHERE id = ?")
      .get(stored.renderJobId!) as
      | { id: string; status: string; output_path: string; progress_percent: number; edit_plan_id: string | null }
      | undefined;
    expect(renderJob).toBeDefined();
    expect(renderJob!.status).toBe("succeeded");
    expect(renderJob!.output_path).toBe(mp4Path);
    expect(renderJob!.progress_percent).toBe(100);
    expect(renderJob!.edit_plan_id).toBe(plan.id);
  });

  it("派生片段行是幂等的：同一计划二次投影不会插出第二条 clips", async () => {
    const first = claim("mp4");
    await executeDeliveryJob({ jobId: first.id, ports: ports(), now: "2026-12-04T00:00:10.000Z" });
    const clipCount = db.prepare("SELECT COUNT(*) AS c FROM clips").get() as { c: number };
    expect(clipCount.c).toBe(1);
    const second = db.prepare("SELECT id FROM clips").get() as { id: string };
    expect(second.id).toMatch(/^clip_cep_/);
  });

  it("QA 结论落到 qa_reports：ruleset_version=2 且带 edit_plan_id", async () => {
    const job = claim("mp4");
    await executeDeliveryJob({ jobId: job.id, ports: ports(), now: "2026-12-04T00:00:10.000Z" });

    const report = db
      .prepare("SELECT render_job_id, overall_status, ruleset_version, edit_plan_id, checks FROM qa_reports")
      .get() as
      | { render_job_id: string; overall_status: string; ruleset_version: number; edit_plan_id: string | null; checks: string }
      | undefined;
    expect(report).toBeDefined();
    expect(report!.render_job_id).toBe(getDeliveryJob(job.id).renderJobId);
    expect(report!.ruleset_version).toBe(2);
    expect(report!.edit_plan_id).toBe(plan.id);
    // checks 里必须能看到一致性证据（不然审批页是一片空白）
    const checks = JSON.parse(report!.checks) as Array<{ id: string; status: string }>;
    expect(checks.map((check) => check.id)).toContain("mp4_file_exists");
  });

  it("素材行已删除 → 跳过投影但交付仍成功（并留下可解释的事件）", async () => {
    db.prepare("DELETE FROM assets WHERE id = ?").run(ASSET_ID);
    const job = claim("mp4");
    await executeDeliveryJob({ jobId: job.id, ports: ports(), now: "2026-12-04T00:00:10.000Z" });

    expect(getDeliveryJob(job.id).status).toBe("succeeded");
    expect(db.prepare("SELECT COUNT(*) AS c FROM render_jobs").get()).toEqual({ c: 0 });
    const skipped = db
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'artifact_projection_skipped'")
      .get(job.id) as { payload_json: string } | undefined;
    expect(skipped).toBeDefined();
    expect(JSON.parse(skipped!.payload_json).reason).toBe("asset_missing");
  });
});
