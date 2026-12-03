import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 纵向自检：把第 8–18 轮修掉的几十处行为串成一条真实链路跑一遍。
 *
 * 单测各自绿不代表组合起来成立——预检、闸门、认领会话、双端口、parity、投影、
 * 改版、诊断包之间会互相踩状态。这里只做一件事：像用户那样从「方案」走到
 * 「两份产物」，中途让一次交付失败、一次交付被取消，然后确认系统仍然自洽。
 */

const testState: { db: DatabaseSync | null } = { db: null };
vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir(), getVersion: () => "0.0.0-vertical" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => testState.db as DatabaseSync,
}));

const DRAFTS_DIR = path.join(os.tmpdir(), `muxi-vertical-drafts-${process.pid}`);
vi.mock("../src/main/workflows/short-drama-batch/jianying-adapter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/workflows/short-drama-batch/jianying-adapter")>();
  return { ...actual, resolveJianyingDraftsDir: () => DRAFTS_DIR };
});

const { runMigrations } = await import("../src/main/database/migrations");
const { sha256Hex, canonicalJson } = await import("../src/main/edit-plan/canonical");
const { buildCepSpecFromVariant } = await import("../src/main/edit-plan/from-variant");
const { createEditPlan, createEditPlanFromVariant, lockEditPlan, reviseEditPlan, getPlanChain, getEditPlan, compareEditPlans } =
  await import("../src/main/services/edit-plan-service");
const { preflightDelivery } = await import("../src/main/services/delivery-preflight");
const { runDeliveryTickOnce } = await import("../src/main/services/delivery-driver");
const {
  startDelivery,
  aggregateDelivery,
  cancelDelivery,
  retryDelivery,
  listDeliveryJobs,
} = await import("../src/main/services/delivery-service");
const { writeDeliveryDiagnostics, buildDeliveryDiagnostics } = await import("../src/main/services/delivery-diagnostics");
type PortContext = import("../src/main/services/delivery-service").DeliveryPortContext;
type Mp4PortResult = import("../src/main/services/delivery-service").Mp4PortResult;
type JianyingPortResult = import("../src/main/services/delivery-service").JianyingPortResult;
const { reconcileOrphanDrafts } = await import("../src/main/services/delivery-service");

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const VARIANT_ID = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-04T05:00:00.000Z";
const ROOT = path.join(os.tmpdir(), `muxi-vertical-${process.pid}`);

function quietLog() {
  return { info() {}, error() {} };
}

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  fs.mkdirSync(path.join(ROOT, "media"), { recursive: true });
  fs.mkdirSync(DRAFTS_DIR, { recursive: true });
});

afterEach(() => {
  db.close();
  testState.db = null;
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.rmSync(DRAFTS_DIR, { recursive: true, force: true });
});

function mediaFile(name: string, bytes: string): { relPath: string; absPath: string; sha: string } {
  const relPath = `media/${name}`;
  const absPath = path.join(ROOT, relPath);
  fs.writeFileSync(absPath, bytes);
  return { relPath, absPath, sha: createHash("sha256").update(bytes).digest("hex") };
}

function seedSources() {
  db.prepare(
    "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)",
  ).run(PROJECT_ID, "纵向自检", ROOT, NOW, NOW);
  db.prepare(
    `INSERT INTO batches (id, project_id, name, status, target_count, min_count, max_count,
       duration_min_sec, duration_max_sec, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(BATCH_ID, PROJECT_ID, "纵向批次", "planning", 1, 1, 3, 20, 180, NOW, NOW);
  db.prepare(
    `INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(VARIANT_ID, BATCH_ID, "manual", "纵向方案", "ready", "validated", NOW, NOW);

  const files = [mediaFile("a.mp4", "AAA"), mediaFile("b.mp4", "BBB")];
  const insertAsset = db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height,
       fps, has_audio, file_size_bytes, availability_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  insertAsset.run("a1", PROJECT_ID, files[0].absPath, files[0].sha, 30000, 1080, 1920, 30, 1, 3, "available", NOW, NOW);
  insertAsset.run("a2", PROJECT_ID, files[1].absPath, files[1].sha, 30000, 1080, 1920, 30, 1, 3, "available", NOW, NOW);

  const insertSegment = db.prepare(
    `INSERT INTO variant_segments (id, variant_id, asset_id, candidate_id, order_index, role,
       start_ms, end_ms)
     VALUES (?,?,?,?,?,?,?,?)`,
  );
  insertSegment.run("s1", VARIANT_ID, "a1", null, 0, "hook", 0, 30000);
  insertSegment.run("s2", VARIANT_ID, "a2", null, 1, "body", 0, 30000);
}

/** 假的剪映端口：把草稿目录、侧车写成真文件，让 B 类检查读到真实形状。 */
function fakeJianyingPort(specFingerprint: string) {
  return async (ctx: PortContext): Promise<JianyingPortResult> => {
    ctx.onProgress?.({ stage: "drafting", percent: 50 });
    const draftName = "muxi_vertical";
    const draftPath = path.join(DRAFTS_DIR, draftName);
    fs.mkdirSync(draftPath, { recursive: true });
    const durationUs = 60000000;
    fs.writeFileSync(
      path.join(draftPath, ".muxi-workflow.json"),
      JSON.stringify({
        schemaVersion: 2,
        workflowRunId: `delivery:${ctx.job.id}`,
        sourceFingerprint: specFingerprint,
        capcutCliVersion: "0.36.0",
        status: "ready",
        timelines: [{ timelineId: "t1", name: "main", durationUs }],
        generatedAt: NOW,
      }),
    );
    return {
      draftName,
      draftPath,
      draftPathExists: true,
      sidecarPresent: true,
      sidecarStatus: "ready",
      sidecarSha256: "a".repeat(64),
      mainTimelineId: "t1",
      timelineCount: 1,
      sumDurationUs: durationUs,
      capcutCliVersion: "0.36.0",
      jianyingSupport: "supported" as const,
      lintExitCode: 0,
      sequence: (ctx.plan.spec.segments as Array<{ assetId: string }>).map((segment) => segment.assetId),
      sidecarSchemaVersion: 2,
      sidecarSourceFingerprint: specFingerprint,
      timelineIds: ["t1"],
    };
  };
}

function fakeMp4Port(fail = false) {
  return async (ctx: PortContext): Promise<Mp4PortResult> => {
    ctx.onProgress?.({ stage: "rendering", percent: 40 });
    if (fail) {
      const { DeliveryError } = await import("../src/main/edit-plan/errors");
      throw new DeliveryError("ffmpeg_exit", "ffmpeg 退出码 1（纵向自检注入）");
    }
    const outputPath = path.join(ROOT, "renders", "vertical.mp4");
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, "MP4");
    return {
      renderJobId: null,
      outputPath,
      sizeBytes: 3,
      durationMs: 60000,
      sequence: ctx.plan.spec.segments.map((segment) => segment.assetId),
      sequenceSource: "spec" as const,
    };
  };
}

describe("纵向自检：方案 → CEP → 预检 → 双交付 → 改版 → 失败排障", () => {
  it("一条链路走完，中途一次失败一次取消，系统仍然自洽", async () => {
    seedSources();

    // 1) 方案 → CEP（用户视角的第一个动作）
    const created = createEditPlanFromVariant({ variantId: VARIANT_ID, createdBy: "vertical", now: NOW });
    expect(created.plan.status).toBe("validated");
    expect(created.plan.planVersion).toBe(1);
    const planId = created.plan.id;

    // 2) 预检：这台机器能不能交（不是问我们想不想交）
    const preflight = await preflightDelivery({
      // 预检里的草稿库体检默认会真的拉起 capcut-cli；这条纵向自检用假探针，
      // 否则它要么扫到本机真实库，要么在空的临时库上报「没有 5.9 种子」。
      libraryProbe: async () => ({
        scanned: 1,
        total: 1,
        unreadable: [],
        unknownSource: [],
        nonJianying: [],
        unsupportedVersion: [],
        writeGuardRefused: [],
        compatibleSeeds: 1,
        ok: true,
      }),
      editPlanId: planId,
      targets: ["mp4", "jianying"],
      draftsDir: DRAFTS_DIR,
      capcutCliVersion: "0.36.0",
      now: NOW,
    });
    expect(preflight.ready).toBe(true);

    // 3) 开始交付：闸门放行，两个目标各一个 job
    const started = startDelivery({
      editPlanId: planId,
      preflight: { ready: preflight.ready, checks: preflight.checks },
      now: NOW,
    });
    expect(started.jobs.map((job) => job.target).sort()).toEqual(["jianying", "mp4"]);

    // 4) 驱动一次：两个 job 都跑完，产物落库
    const fingerprint = sha256Hex(canonicalJson(getEditPlan(planId).spec));
    // 每个 tick 只推进一个 job（这是 driver 的设计：一次一件，避免并发抢同一项目）。
    let advanced = false;
    for (let tick = 0; tick < 3; tick += 1) {
      advanced = (await runDeliveryTickOnce(quietLog(), {
        mp4: fakeMp4Port(),
        jianying: fakeJianyingPort(fingerprint),
      })) || advanced;
    }
    expect(advanced).toBe(true);

    const aggregate = aggregateDelivery(planId);
    expect(aggregate.overall).toBe("succeeded");
    expect(aggregate.jobs.every((job) => job.status === "succeeded")).toBe(true);

    // 5) 投影与证据：MP4 进了 render_jobs/qa_reports，草稿进了 draft_exports
    const mp4Job = aggregate.jobs.find((job) => job.target === "mp4")!;
    expect(mp4Job.renderJobId).toBeTruthy();
    const renderRow = db.prepare("SELECT edit_plan_id, status FROM render_jobs WHERE id = ?").get(mp4Job.renderJobId) as {
      edit_plan_id: string;
      status: string;
    };
    expect(renderRow).toEqual({ edit_plan_id: planId, status: "succeeded" });
    const qaRow = db
      .prepare("SELECT ruleset_version FROM qa_reports WHERE edit_plan_id = ? AND render_job_id = ?")
      .get(planId, mp4Job.renderJobId) as { ruleset_version: number };
    expect(qaRow.ruleset_version).toBe(2);
    const draftRow = db
      .prepare("SELECT checks_json FROM draft_exports WHERE edit_plan_id = ?")
      .get(planId) as { checks_json: string };
    expect(JSON.parse(draftRow.checks_json).length).toBeGreaterThan(0);

    // 6) parity 真的跑了：两侧状态一致时两条 C 类 check 都在
    const jianyingJob = aggregate.jobs.find((job) => job.target === "jianying")!;
    const jianyingChecks = db
      .prepare("SELECT checks_json FROM delivery_jobs WHERE id = ?")
      .get(jianyingJob.id) as { checks_json: string };
    const ids = (JSON.parse(jianyingChecks.checks_json).checks as Array<{ id: string }>).map((check) => check.id);
    expect(ids).toContain("delivery_parity_duration");

    // 7) 改版：锁定当前版本，再按段改一版，链上两版、差异可见
    lockEditPlan({ editPlanId: planId, now: NOW });
    const revised = reviseEditPlan({
      editPlanId: planId,
      segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 30000 }],
      createdBy: "vertical",
      now: NOW,
    });
    expect(revised.planVersion).toBe(2);
    expect(revised.spec.segments).toHaveLength(1);
    expect(compareEditPlans({ leftPlanId: planId, rightPlanId: revised.id }).segments.removed).toHaveLength(1);
    const chain = getPlanChain({ editPlanId: revised.id });
    expect(chain.plans.map((entry) => entry.planVersion)).toEqual([1, 2]);
    expect(chain.plans[1].isHead).toBe(true);

    // 8) 失败路径：新计划用坏端口跑一次，failed 可重试，诊断包能导出
    const second = createEditPlan({
      projectId: PROJECT_ID,
      batchId: BATCH_ID,
      variantId: VARIANT_ID,
      spec: buildCepSpecFromVariant(VARIANT_ID).spec,
      createdBy: "vertical",
      now: NOW,
    });
    startDelivery({ editPlanId: second.id, targets: ["mp4"], now: NOW });
    await runDeliveryTickOnce(quietLog(), { mp4: fakeMp4Port(true), jianying: fakeJianyingPort(fingerprint) });
    const failed = listDeliveryJobs({ projectId: PROJECT_ID, editPlanId: second.id })[0];
    expect(failed.status).toBe("failed");
    expect(failed.error?.code).toBe("ffmpeg_exit");
    expect(failed.error?.retryable).toBe(true);

    // 失败任务的诊断包：没有 checks（失败发生在端口执行阶段），但事件链完整。
    const failurePack = buildDeliveryDiagnostics(failed.id, new Date(NOW));
    expect(failurePack.checks).toEqual([]);
    expect(failurePack.job.errorCode).toBe("ffmpeg_exit");
    expect(failurePack.events.map((event) => event.kind)).toContain("failed");

    // 成功任务的诊断包：checks 齐全，能直接回答「当时绿的是什么」。
    const successPack = buildDeliveryDiagnostics(mp4Job.id, new Date(NOW));
    expect(successPack.checks.length).toBeGreaterThan(0);
    expect(successPack.job.facts).toMatchObject({ sizeBytes: 3 });
    const written = writeDeliveryDiagnostics(failed.id, new Date(NOW));
    expect(fs.existsSync(written.path)).toBe(true);
    expect(JSON.parse(fs.readFileSync(written.path, "utf8")).job.errorCode).toBe("ffmpeg_exit");

    // 9) 取消路径：排队中的 job 取消后可以重新排队，attempt 不自增
    const third = createEditPlan({
      projectId: PROJECT_ID,
      batchId: BATCH_ID,
      variantId: VARIANT_ID,
      spec: buildCepSpecFromVariant(VARIANT_ID).spec,
      createdBy: "vertical",
      now: NOW,
    });
    const queued = startDelivery({ editPlanId: third.id, targets: ["jianying"], now: NOW }).jobs[0];
    cancelDelivery({ jobId: queued.id, now: NOW });
    const retried = retryDelivery({ jobId: queued.id, now: NOW });
    expect(retried.status).toBe("queued");
    expect(retried.attempt).toBe(0);

    // 10) 恢复扫描不会碰用户自己的草稿：只认 delivery: 前缀的侧车
    const orphan = reconcileOrphanDrafts({ draftsDir: DRAFTS_DIR, now: () => NOW });
    expect(orphan.quarantined).toEqual([]);
  });
});
