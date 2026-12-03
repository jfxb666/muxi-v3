import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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

import { resolveDraftNameTemplate } from "../src/main/edit-plan/canonical";
import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan, type EditPlanView } from "../src/main/services/edit-plan-service";
import {
  aggregateDelivery,
  cancelDelivery,
  claimNextDeliveryJob,
  executeDeliveryJob,
  getDeliveryJob,
  recoverInterruptedDeliveries,
  retryDelivery,
  startDelivery,
  type DeliveryPorts,
} from "../src/main/services/delivery-service";

let db: DatabaseSync;
let plan: EditPlanView;

beforeEach(() => {
  draftRoot = mkdtempSync(join(tmpdir(), "muxi-draft-"));
  DRAFT_PATH = join(draftRoot, "muxi_batch_v1");
  mkdirSync(DRAFT_PATH, { recursive: true });
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
});

afterEach(() => {
  db.close();
  testState.db = null;
  if (draftRoot) rmSync(draftRoot, { recursive: true, force: true });
  draftRoot = "";
});

let draftRoot = "";
let DRAFT_PATH = "";

function fakePorts(overrides: { mp4DurationMs?: number; draftPath?: string } = {}): DeliveryPorts {
  const sequence = plan.spec.segments.map((segment) => segment.assetId);
  return {
    mp4: async () => ({
      renderJobId: null,
      outputPath: "C:/tmp/renders/delivery/cep.mp4",
      sizeBytes: 2048,
      durationMs: overrides.mp4DurationMs ?? 90000,
      sequence,
    }),
    jianying: async () => ({
      draftName: resolveDraftNameTemplate(plan.spec.delivery.jianying.draftNameTemplate, {
        variantId: plan.variantId,
        planVersion: plan.planVersion,
      }),
      draftPath: overrides.draftPath ?? DRAFT_PATH,
      draftPathExists: true,
      sidecarPresent: true,
      sidecarStatus: "ready",
      sidecarSha256: "b".repeat(64),
      mainTimelineId: "tl-main",
      timelineCount: 1,
      sumDurationUs: 90000000,
      capcutCliVersion: "0.36.0",
      lintExitCode: 0,
      jianyingSupport: "supported",
      sequence,
    }),
  };
}

function jobByTarget(target: "mp4" | "jianying") {
  return startDelivery({ editPlanId: plan.id }).jobs.find((job) => job.target === target)!;
}

/** 把某一条任务认领为 running（队列顺序由 created_at 决定，测试里直接点名单条）。 */
function claim(target: "mp4" | "jianying") {
  const job = jobByTarget(target);
  db.prepare("UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?").run(job.id);
  return getDeliveryJob(job.id);
}

describe("交付任务：创建与幂等（SPEC-10 §11）", () => {
  it("首次 startDelivery 创建两个 queued 任务，deliveryKey 不同", () => {
    const { jobs } = startDelivery({ editPlanId: plan.id });
    expect(jobs).toHaveLength(2);
    expect(jobs.every((job) => job.status === "queued")).toBe(true);
  });

  it("重复 startDelivery 不产生新行（幂等 ensure）", () => {
    const first = startDelivery({ editPlanId: plan.id }).jobs.map((job) => job.id).sort();
    const second = startDelivery({ editPlanId: plan.id }).jobs.map((job) => job.id).sort();
    expect(second).toEqual(first);
    expect((db.prepare("SELECT COUNT(*) AS c FROM delivery_jobs").get() as { c: number }).c).toBe(2);
  });

  it("只指定 mp4 时只建一条任务", () => {
    expect(startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs).toHaveLength(1);
  });

  it("rejected 的 CEP 不允许开始交付", () => {
    const spec = buildCepSpec();
    (spec.segments[1] as { index: number }).index = 7;
    const rejected = createEditPlan({ projectId: "p1", spec, createdBy: "tester" });
    expect(() => startDelivery({ editPlanId: rejected.id })).toThrow(/不允许交付/);
  });
});

describe("认领与尝试次数（SPEC-10 §10.2）", () => {
  it("认领使 attempt 单点 +1，第二次认领为空", () => {
    startDelivery({ editPlanId: plan.id });
    const claimed = claimNextDeliveryJob();
    expect(claimed?.status).toBe("running");
    expect(claimed?.attempt).toBe(1);
    claimNextDeliveryJob();
    // 两条任务各被认领一次之后队列即空
    expect(claimNextDeliveryJob()).toBeNull();
  });

  it("超过 max_attempts 的任务不再被认领", () => {
    startDelivery({ editPlanId: plan.id, targets: ["mp4"] });
    const job = jobByTarget("mp4");
    db.prepare("UPDATE delivery_jobs SET attempt = 3, status = 'queued' WHERE id = ?").run(job.id);
    expect(claimNextDeliveryJob()).toBeNull();
  });
});

describe("执行与一致性 QA（SPEC-10 §10.4 / §13）", () => {
  it("mp4 端口成功 → succeeded 且保留 checks 证据", async () => {
    const job = claim("mp4");
    const finished = await executeDeliveryJob({ jobId: job.id, ports: fakePorts() });
    expect(finished.status).toBe("succeeded");
    expect(finished.checks.length).toBeGreaterThan(0);
    const stored = db.prepare("SELECT checks_json FROM delivery_jobs WHERE id = ?").get(job.id) as { checks_json: string };
    expect(stored.checks_json).toContain("mp4_duration");
  });

  it("时长漂移超容差 → failed/qa_failed", async () => {
    const job = claim("mp4");
    const finished = await executeDeliveryJob({ jobId: job.id, ports: fakePorts({ mp4DurationMs: 120000 }) });
    expect(finished.status).toBe("failed");
    expect(finished.error?.code).toBe("qa_failed");
  });

  it("剪映端口成功 → 写入 draft_exports 并关联任务", async () => {
    const job = claim("jianying");
    const finished = await executeDeliveryJob({ jobId: job.id, ports: fakePorts() });
    expect(finished.status).toBe("succeeded");
    const draft = db.prepare("SELECT * FROM draft_exports WHERE edit_plan_id = ?").get(plan.id) as {
      draft_path: string;
      timeline_count: number;
    };
    expect(draft.draft_path).toBe(DRAFT_PATH);
    expect(draft.timeline_count).toBe(1);
  });

  it("端口抛 ffmpeg_exit → failed 且标记可重试", async () => {
    const job = claim("mp4");
    const ports = fakePorts();
    const finished = await executeDeliveryJob({
      jobId: job.id,
      ports: {
        ...ports,
        mp4: async () => {
          throw new DeliveryError("ffmpeg_exit", "ffmpeg 退出码 1");
        },
      },
    });
    expect(finished.status).toBe("failed");
    expect(finished.error?.code).toBe("ffmpeg_exit");
    expect(finished.error?.retryable).toBe(true);
  });

  it("端口抛未知错误 → internal_error，不可重试", async () => {
    const job = claim("mp4");
    const ports = fakePorts();
    const finished = await executeDeliveryJob({
      jobId: job.id,
      ports: {
        ...ports,
        mp4: async () => {
          throw new Error("boom");
        },
      },
    });
    expect(finished.error?.code).toBe("internal_error");
    expect(finished.error?.retryable).toBe(false);
  });
});

describe("聚合、取消、重试、恢复（SPEC-10 §10.3 / §12）", () => {
  it("一成一败聚合为 partial", async () => {
    const mp4 = claim("mp4");
    await executeDeliveryJob({ jobId: mp4.id, ports: fakePorts({ mp4DurationMs: 120000 }) });
    const jianying = claim("jianying");
    await executeDeliveryJob({ jobId: jianying.id, ports: fakePorts() });
    expect(aggregateDelivery(plan.id).overall).toBe("partial");
  });

  it("queued 任务可取消，取消后不再被认领", () => {
    const job = jobByTarget("mp4");
    expect(cancelDelivery({ jobId: job.id }).status).toBe("cancelled");
    expect(claimNextDeliveryJob()?.id).not.toBe(job.id);
  });

  it("可重试失败回到 queued 且不自增 attempt", async () => {
    const job = claim("mp4");
    const ports = fakePorts();
    await executeDeliveryJob({
      jobId: job.id,
      ports: { ...ports, mp4: async () => Promise.reject(new DeliveryError("io_transient", "磁盘瞬时错误")) },
    });
    const retried = retryDelivery({ jobId: job.id });
    expect(retried.status).toBe("queued");
    expect(retried.attempt).toBe(1);
  });

  it("recreate 把已成功任务重置为 queued 并清空 attempt/checks", async () => {
    const job = claim("mp4");
    await executeDeliveryJob({ jobId: job.id, ports: fakePorts() });
    const recreated = startDelivery({ editPlanId: plan.id, targets: ["mp4"], mode: "recreate" }).jobs[0]!;
    expect(recreated.status).toBe("queued");
    expect(recreated.attempt).toBe(0);
    expect(recreated.checks).toHaveLength(0);
  });

  it("崩溃恢复把 running 任务退回 queued", () => {
    const job = claim("mp4");
    const recovered = recoverInterruptedDeliveries();
    expect(recovered.requeued).toContain(job.id);
    expect(getDeliveryJob(job.id).status).toBe("queued");
  });
});

describe("产物事实（UI 靠它给出「打开成片 / 打开草稿」）", () => {
  it("mp4 成功后 facts 带 outputPath 与 sizeBytes", async () => {
    const job = claim("mp4");
    const ports = fakePorts();
    await executeDeliveryJob({ jobId: job.id, ports, now: "2026-12-04T00:00:10.000Z" });
    const stored = getDeliveryJob(job.id);
    expect(stored.status).toBe("succeeded");
    expect(stored.facts).toMatchObject({
      outputPath: "C:/tmp/renders/delivery/cep.mp4",
      sizeBytes: 2048,
    });
  });

  it("剪映成功后 facts 带 draftPath，且指向实际落库路径", async () => {
    const job = claim("jianying");
    // 草稿目录必须真实存在：B 类 draft_path_exists 读的是磁盘，不是端口自述。
    mkdirSync(join(DRAFT_PATH, "nested"), { recursive: true });
    const ports = fakePorts({ draftPath: join(DRAFT_PATH, "nested") });
    await executeDeliveryJob({ jobId: job.id, ports, now: "2026-12-04T00:00:10.000Z" });
    const stored = getDeliveryJob(job.id);
    expect(stored.status).toBe("succeeded");
    expect(stored.facts?.draftPath).toBe(join(DRAFT_PATH, "nested"));
  });
});
