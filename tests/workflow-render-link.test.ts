import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

// 渲染执行相关模块：单测只验证"创建入口写入关联"，不真正跑 FFmpeg/QA。
vi.mock("../src/main/media/ffmpeg", () => ({
  ffmpegRenderSegments: vi.fn(async () => ({ durationMs: 100 })),
  ffmpegRenderClip: vi.fn(async () => ({ durationMs: 100 })),
}));
vi.mock("../src/main/media/qa", () => ({
  runQaChecks: vi.fn(async () => ({ overallStatus: "passed", checks: [] })),
}));
vi.mock("../src/main/media/disk", () => ({
  assertDiskSpace: vi.fn(),
  estimateRenderBytes: vi.fn(() => 1024),
}));
vi.mock("../src/main/services/budget-service", () => ({
  assertBatchBudgetAllowsStart: vi.fn(),
}));
vi.mock("../src/main/services/variant-validator", () => ({
  validateVariant: vi.fn(() => ({ ok: true, errors: [] })),
  listVariantSimilarities: vi.fn(() => []),
}));

import {
  findIdempotentRenderJob,
  getWorkflowLinkForRenderJob,
  linkRenderJob,
  linkRenderJobInTransaction,
  listWorkflowRenderJobs,
  resolveWorkflowRenderContext,
} from "../src/main/services/workflow-render-link";
import { startRender, startVariantRender } from "../src/main/services/render-service";
import { getTaskDetail } from "../src/main/services/task-service";

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const RUN_A = "33333333-3333-4333-8333-333333333333";
const RUN_B = "34444444-4444-4444-8444-444444444444";
const STAGE_KEY = "draft-build";
const ASSET_A = "44444444-4444-4444-8444-444444444445";
const CLIP_A = "55555555-5555-4555-8555-555555555555";
const BATCH_A = "66666666-6666-4666-8666-666666666666";
const VARIANT_A = "77777777-7777-4777-8777-777777777777";
const CANDIDATE_A = "88888888-8888-4888-8888-888888888888";
const SEGMENT_A = "89999999-9999-4999-8999-999999999999";

let tmpRoot = "";

function seedBase(db: DatabaseSync): void {
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '项目A', ?)").run(PROJECT_A, path.join(tmpRoot, "a"));
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '项目B', ?)").run(PROJECT_B, path.join(tmpRoot, "b"));

  for (const [runId, projectId] of [[RUN_A, PROJECT_A], [RUN_B, PROJECT_B]] as const) {
    db.prepare(
      `INSERT INTO workflow_runs (id, project_id, workflow_id, workflow_version, title, status, definition_json)
       VALUES (?, ?, 'short-drama.batch-edit', '0.3.0', '测试运行', 'running', '{}')`
    ).run(runId, projectId);
    db.prepare(
      `INSERT INTO workflow_stages (id, run_id, stage_id, title, stage_order, status, definition_json)
       VALUES (?, ?, ?, '成片合成', 7, 'completed', '{}')`
    ).run(`stage-row-${runId}`, runId, STAGE_KEY);
  }

  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, has_audio, availability_status)
     VALUES (?, ?, 'source.mp4', 60000, 1920, 1080, 1, 'available')`
  ).run(ASSET_A, PROJECT_A);
  db.prepare(
    "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status) VALUES (?, ?, ?, '片段', 0, 2000, 'draft')"
  ).run(CLIP_A, ASSET_A, PROJECT_A);
}

function seedVariantChain(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count) VALUES (?, ?, '批次', 3)`
  ).run(BATCH_A, PROJECT_A);
  db.prepare(
    `INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status)
     VALUES (?, ?, 'opening', '方案', 'ready', 'validated')`
  ).run(VARIANT_A, BATCH_A);
  db.prepare(
    `INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, evidence_status)
     VALUES (?, ?, ?, 0, 2000, 'verified')`
  ).run(CANDIDATE_A, ASSET_A, PROJECT_A);
  db.prepare(
    "INSERT INTO variant_segments (id, variant_id, candidate_id, order_index) VALUES (?, ?, ?, 0)"
  ).run(SEGMENT_A, VARIANT_A, CANDIDATE_A);
}

function insertJob(db: DatabaseSync, id: string, projectId: string): void {
  db.prepare(
    `INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage)
     VALUES (?, ?, ?, 'out.mp4', 'queued', 'queued')`
  ).run(id, CLIP_A, projectId);
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-wf-link-"));
  testState.db = new DatabaseSync(":memory:");
  runMigrations(testState.db);
  seedBase(testState.db);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("workflow_render_jobs schema (migration 16)", () => {
  it("creates the link table with project scope and uniqueness", () => {
    const db = testState.db!;
    const columns = (db.prepare("PRAGMA table_info(workflow_render_jobs)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining([
      "id", "project_id", "workflow_run_id", "workflow_stage_id", "stage_key", "render_job_id", "idempotency_key",
    ]));
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='workflow_render_jobs'").all() as Array<{ name: string }>;
    const names = indexes.map((i) => i.name);
    expect(names).toContain("idx_workflow_render_jobs_stage");
    expect(names).toContain("idx_workflow_render_jobs_project");
    expect(names).toContain("idx_workflow_render_jobs_idempotency");
  });
});

describe("workflow render link service", () => {
  it("writes a bidirectional association with provenance", () => {
    const db = testState.db!;
    insertJob(db, "job-1", PROJECT_A);
    const link = linkRenderJob({ projectId: PROJECT_A, workflow: { runId: RUN_A, stageId: STAGE_KEY }, renderJobId: "job-1" });
    expect(link.projectId).toBe(PROJECT_A);
    expect(link.stageKey).toBe(STAGE_KEY);

    const forward = listWorkflowRenderJobs({ projectId: PROJECT_A, runId: RUN_A });
    expect(forward).toHaveLength(1);
    expect(forward[0].job.id).toBe("job-1");
    expect(forward[0].link.stageKey).toBe(STAGE_KEY);

    const byStage = listWorkflowRenderJobs({ projectId: PROJECT_A, runId: RUN_A, stageId: STAGE_KEY });
    expect(byStage).toHaveLength(1);
    expect(listWorkflowRenderJobs({ projectId: PROJECT_A, runId: RUN_A, stageId: "other-stage" })).toHaveLength(0);

    const reverse = getWorkflowLinkForRenderJob(PROJECT_A, "job-1");
    expect(reverse).not.toBeNull();
    expect(reverse!.run.id).toBe(RUN_A);
    expect(reverse!.run.projectId).toBe(PROJECT_A);
    expect(reverse!.stage.stageKey).toBe(STAGE_KEY);
    expect(reverse!.stage.status).toBe("completed");
  });

  it("enforces project isolation on every query direction", () => {
    const db = testState.db!;
    insertJob(db, "job-a", PROJECT_A);
    linkRenderJob({ projectId: PROJECT_A, workflow: { runId: RUN_A, stageId: STAGE_KEY }, renderJobId: "job-a" });

    // 反向查询：用项目 B 的身份查项目 A 的任务 → null
    expect(getWorkflowLinkForRenderJob(PROJECT_B, "job-a")).toBeNull();
    // 正向查询：项目 B 查项目 A 的 run → 空数组
    expect(listWorkflowRenderJobs({ projectId: PROJECT_B, runId: RUN_A })).toEqual([]);
    // 关联写入：任务属于项目 B 但 run 属于项目 A → 拒绝
    insertJob(db, "job-b", PROJECT_B);
    expect(() => linkRenderJob({ projectId: PROJECT_B, workflow: { runId: RUN_A, stageId: STAGE_KEY }, renderJobId: "job-b" }))
      .toThrow("工作流不属于当前项目");
    // 上下文解析：跨项目 run → 拒绝；不存在的阶段 → 拒绝
    expect(() => resolveWorkflowRenderContext(PROJECT_B, { runId: RUN_A, stageId: STAGE_KEY })).toThrow("工作流不属于当前项目");
    expect(() => resolveWorkflowRenderContext(PROJECT_A, { runId: RUN_A, stageId: "no-such-stage" })).toThrow("工作流阶段不存在");
    expect(() => resolveWorkflowRenderContext(PROJECT_A, { runId: "99999999-9999-4999-8999-999999999999", stageId: STAGE_KEY })).toThrow("工作流运行不存在");
  });

  it("supports idempotent resubmission keyed by run+stage+key", () => {
    const db = testState.db!;
    insertJob(db, "job-idem", PROJECT_A);
    linkRenderJob({ projectId: PROJECT_A, workflow: { runId: RUN_A, stageId: STAGE_KEY, idempotencyKey: "attempt-1" }, renderJobId: "job-idem" });

    expect(findIdempotentRenderJob(PROJECT_A, { runId: RUN_A, stageId: STAGE_KEY, idempotencyKey: "attempt-1" })?.id).toBe("job-idem");
    expect(findIdempotentRenderJob(PROJECT_A, { runId: RUN_A, stageId: STAGE_KEY, idempotencyKey: "attempt-2" })).toBeNull();
    expect(findIdempotentRenderJob(PROJECT_B, { runId: RUN_A, stageId: STAGE_KEY, idempotencyKey: "attempt-1" })).toBeNull();
    expect(findIdempotentRenderJob(PROJECT_A, { runId: RUN_A, stageId: STAGE_KEY })).toBeNull();
  });

  it("treats jobs without a link as historical (null provenance)", () => {
    const db = testState.db!;
    insertJob(db, "job-legacy", PROJECT_A);
    expect(getWorkflowLinkForRenderJob(PROJECT_A, "job-legacy")).toBeNull();
    expect(getWorkflowLinkForRenderJob(PROJECT_A, "99999999-9999-4999-8999-999999999999")).toBeNull();
  });

  it("keeps the link across job retries and cascades on job deletion", () => {
    const db = testState.db!;
    insertJob(db, "job-retry", PROJECT_A);
    linkRenderJob({ projectId: PROJECT_A, workflow: { runId: RUN_A, stageId: STAGE_KEY }, renderJobId: "job-retry" });
    // 重试复用同一 render_jobs 行（retryRender 只 UPDATE status），关联仍在：
    db.prepare("UPDATE render_jobs SET status = 'failed' WHERE id = 'job-retry'").run();
    expect(getWorkflowLinkForRenderJob(PROJECT_A, "job-retry")).not.toBeNull();

    // 任务被删除时关联随外键级联删除，不悬挂。
    db.prepare("DELETE FROM render_jobs WHERE id = 'job-retry'").run();
    expect(db.prepare("SELECT count(*) AS c FROM workflow_render_jobs WHERE render_job_id = 'job-retry'").get()).toMatchObject({ c: 0 });
  });

  it("is idempotent when the same job is linked twice", () => {
    const db = testState.db!;
    insertJob(db, "job-twice", PROJECT_A);
    const context = resolveWorkflowRenderContext(PROJECT_A, { runId: RUN_A, stageId: STAGE_KEY });
    const first = linkRenderJobInTransaction(db, { projectId: PROJECT_A, context: { ...context, idempotencyKey: "k" }, renderJobId: "job-twice" });
    const second = linkRenderJobInTransaction(db, { projectId: PROJECT_A, context: { ...context, idempotencyKey: "k" }, renderJobId: "job-twice" });
    expect(second.id).toBe(first.id);
    const rows = db.prepare("SELECT count(*) AS c FROM workflow_render_jobs WHERE render_job_id = 'job-twice'").get() as { c: number };
    expect(rows.c).toBe(1);
  });

  it("exposes provenance through task detail for linked jobs only", () => {
    const db = testState.db!;
    insertJob(db, "job-detail", PROJECT_A);
    insertJob(db, "job-plain", PROJECT_A);
    linkRenderJob({ projectId: PROJECT_A, workflow: { runId: RUN_A, stageId: STAGE_KEY, idempotencyKey: "k1" }, renderJobId: "job-detail" });

    const linked = getTaskDetail("job-detail");
    expect(linked?.workflowLink).not.toBeNull();
    expect(linked?.workflowLink?.workflowRunId).toBe(RUN_A);
    expect(linked?.workflowLink?.stage.stageKey).toBe(STAGE_KEY);

    const plain = getTaskDetail("job-plain");
    expect(plain?.workflowLink).toBeNull();
  });
});

describe("render service creation entry writes the association", () => {
  it("startVariantRender links the job to the stage and dedupes repeated submissions", () => {
    const db = testState.db!;
    seedVariantChain(db);
    const workflow = { runId: RUN_A, stageId: STAGE_KEY, idempotencyKey: "variant-submit-1" };

    const first = startVariantRender({ projectId: PROJECT_A, batchId: BATCH_A, variantId: VARIANT_A, outputDir: path.join(tmpRoot, "out"), workflow });
    // 队列可能同步开跑（queued/running），失败补偿后也可能已是 failed——只断言任务真实落库。
    expect(["queued", "running", "failed"]).toContain(first.status);

    const link = getWorkflowLinkForRenderJob(PROJECT_A, first.id);
    expect(link).not.toBeNull();
    expect(link!.workflowRunId).toBe(RUN_A);
    expect(link!.stage.stageKey).toBe(STAGE_KEY);
    expect(link!.idempotencyKey).toBe("variant-submit-1");

    // 重复提交（同幂等键）返回既有任务，不新建。
    const second = startVariantRender({ projectId: PROJECT_A, batchId: BATCH_A, variantId: VARIANT_A, outputDir: path.join(tmpRoot, "out"), workflow });
    expect(second.id).toBe(first.id);
    const jobCount = db.prepare("SELECT count(*) AS c FROM render_jobs").get() as { c: number };
    expect(jobCount.c).toBe(1);
    const linkCount = db.prepare("SELECT count(*) AS c FROM workflow_render_jobs").get() as { c: number };
    expect(linkCount.c).toBe(1);

    // Task Center 反查可见。
    const detail = getTaskDetail(first.id);
    expect(detail?.workflowLink?.workflowRunId).toBe(RUN_A);
  });

  it("startVariantRender refuses cross-project workflow context without creating a job", () => {
    const db = testState.db!;
    seedVariantChain(db);
    const before = (db.prepare("SELECT count(*) AS c FROM render_jobs").get() as { c: number }).c;
    expect(() => startVariantRender({
      projectId: PROJECT_A,
      batchId: BATCH_A,
      variantId: VARIANT_A,
      outputDir: path.join(tmpRoot, "out"),
      workflow: { runId: RUN_B, stageId: STAGE_KEY },
    })).toThrow("工作流不属于当前项目");
    const after = (db.prepare("SELECT count(*) AS c FROM render_jobs").get() as { c: number }).c;
    expect(after).toBe(before);
  });

  it("startRender (single clip) links the job to the stage", () => {
    const db = testState.db!;
    const job = startRender({
      clipId: CLIP_A,
      outputDir: path.join(tmpRoot, "out-single"),
      workflow: { runId: RUN_A, stageId: STAGE_KEY, idempotencyKey: "clip-submit-1" },
    });
    expect(["queued", "running", "failed"]).toContain(job.status);
    const link = getWorkflowLinkForRenderJob(PROJECT_A, job.id);
    expect(link).not.toBeNull();
    expect(link!.workflowRunId).toBe(RUN_A);
    expect(listWorkflowRenderJobs({ projectId: PROJECT_A, runId: RUN_A, stageId: STAGE_KEY }).map((v) => v.job.id)).toContain(job.id);
  });
});
