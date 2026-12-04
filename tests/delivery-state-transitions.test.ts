import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan } from "../src/main/services/edit-plan-service";
import {
  cancelDelivery,
  claimNextDeliveryJob,
  executeDeliveryJob,
  getDeliveryJob,
  recoverInterruptedDeliveries,
  retryDelivery,
  retryDueDeliveries,
  retryFailedDeliveries,
  startDelivery,
} from "../src/main/services/delivery-service";

/**
 * 状态机的「不可能迁移」。
 *
 * 现有用例证明的是「正常路径能走通」，这里证明的是**走不通的路径确实走不通**：
 * 终态不被改写、取消不被覆盖、认领不挑中途状态。以后有人把条件 UPDATE 的 WHERE
 * 写宽一格，会在这里红，而不是在用户看到「已完成的任务又变回执行中」时才发现。
 */

let db: DatabaseSync;
let root: string;
let drafts: string;

function planWithJob(targets: Array<"mp4" | "jianying"> = ["mp4"]) {
  const spec = buildCepSpec();
  const plan = createEditPlan({ projectId: "p1", spec, createdBy: "test" });
  db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
  const started = startDelivery({ editPlanId: plan.id, targets });
  return { planId: plan.id, jobs: started.jobs };
}

function jobRow(jobId: string) {
  return db.prepare("SELECT * FROM delivery_jobs WHERE id = ?").get(jobId) as unknown as {
    status: string;
    attempt: number;
    checks_json: string | null;
    error_code: string | null;
    finished_at: string | null;
  };
}

function forceStatus(jobId: string, status: string, patch: { checks?: string | null; finished?: string | null } = {}) {
  db.prepare("UPDATE delivery_jobs SET status = ?, checks_json = ?, finished_at = ? WHERE id = ?").run(
    status,
    patch.checks ?? null,
    patch.finished ?? null,
    jobId,
  );
}

const okPorts = {
  mp4: async () => ({
    renderJobId: null,
    outputPath: join(root, "out", "x.mp4"),
    sizeBytes: 1024,
    durationMs: 9000,
    sequence: ["a1"],
  }),
  jianying: async () => ({
    draftName: "d1",
    draftPath: join(drafts, "d1"),
    draftPathExists: true,
    sidecarPresent: true,
    sidecarStatus: "ready" as const,
    sidecarSha256: "s".repeat(64),
    mainTimelineId: "t1",
    timelineCount: 1,
    sumDurationUs: 9_000_000,
    capcutCliVersion: "0.36.0",
    lintExitCode: 0,
    jianyingSupport: "supported",
    sequence: ["a1"],
  }),
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-state-"));
  drafts = mkdtempSync(join(tmpdir(), "muxi-state-drafts-"));
  mkdirSync(join(root, "out"), { recursive: true });
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(drafts, { recursive: true, force: true });
});

describe("终态就是终态", () => {
  it("已成功的任务不会被再次认领", () => {
    const { jobs } = planWithJob();
    forceStatus(jobs[0]!.id, "succeeded", { finished: "2026-12-04T00:00:00.000Z" });
    expect(claimNextDeliveryJob("2026-12-04T00:10:00.000Z")).toBeNull();
  });

  it("已取消的任务不会被再次认领", () => {
    const { jobs } = planWithJob();
    forceStatus(jobs[0]!.id, "cancelled");
    expect(claimNextDeliveryJob("2026-12-04T00:10:00.000Z")).toBeNull();
  });

  it("取消终态任务是空操作：不抛错，也不改写结论、不留事件", () => {
    const { jobs } = planWithJob();
    forceStatus(jobs[0]!.id, "succeeded", { finished: "2026-12-04T00:00:00.000Z" });
    // 取消是幂等的：重复点或误点不该报错，但更不该把「已完成」改成「已取消」。
    expect(() => cancelDelivery({ jobId: jobs[0]!.id })).not.toThrow();
    expect(jobRow(jobs[0]!.id).status).toBe("succeeded");
    const events = db
      .prepare("SELECT COUNT(*) AS c FROM delivery_events WHERE delivery_job_id = ? AND kind = 'cancelled'")
      .get(jobs[0]!.id) as { c: number };
    expect(events.c).toBe(0);
  });

  it("排队中的任务不能被「重试」——它还没跑过", () => {
    const { jobs } = planWithJob();
    expect(() => retryDelivery({ jobId: jobs[0]!.id })).toThrow(DeliveryError);
    expect(jobRow(jobs[0]!.id).status).toBe("queued");
  });

  it("已成功的任务不能被「重试」", () => {
    const { jobs } = planWithJob();
    forceStatus(jobs[0]!.id, "succeeded", { finished: "2026-12-04T00:00:00.000Z" });
    expect(() => retryDelivery({ jobId: jobs[0]!.id })).toThrow(DeliveryError);
    expect(jobRow(jobs[0]!.id).status).toBe("succeeded");
  });
});

describe("取消不会被迟到的写入覆盖", () => {
  it("端口还在跑时用户取消：迟到的成功结果不会把任务写成 succeeded", async () => {
    const { jobs } = planWithJob();
    const jobId = jobs[0]!.id;
    claimNextDeliveryJob("2026-12-04T00:00:00.000Z");

    // 端口卡在一个我们控制的 gate 上，模拟「ffmpeg 还在编码，用户已点取消」。
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const enteredPort = new Promise<void>((resolve) => { entered = resolve; });
    const ports = {
      ...okPorts,
      mp4: async () => {
        entered();
        await gate;
        return { renderJobId: null, outputPath: join(root, "out", "late.mp4"), sizeBytes: 1024, durationMs: 9000, sequence: ["a1"] };
      },
    };

    const running = executeDeliveryJob({ jobId, ports });
    await enteredPort;
    cancelDelivery({ jobId });
    release();
    const view = await running;

    expect(view.status).toBe("cancelled");
    expect(jobRow(jobId).status).toBe("cancelled");
    // cancel 之后不该再落检查结果——那会让「已取消」带着一份成功证据。
    expect(jobRow(jobId).checks_json).toBeNull();
  });
});

describe("重新生成只在终态上生效", () => {
  it("任务还在跑时点「重新生成」不会把它打回队列，也不改写 attempt", () => {
    const { planId, jobs } = planWithJob();
    const jobId = jobs[0]!.id;
    forceStatus(jobId, "running");
    db.prepare("UPDATE delivery_jobs SET attempt = 2 WHERE id = ?").run(jobId);

    const result = startDelivery({ editPlanId: planId, targets: ["mp4"], mode: "recreate" });

    expect(result.jobs[0]!.status).toBe("running");
    expect(jobRow(jobId).status).toBe("running");
    expect(jobRow(jobId).attempt).toBe(2);
    const events = db
      .prepare("SELECT COUNT(*) AS c FROM delivery_events WHERE delivery_job_id = ? AND kind = 'recreate_requested'")
      .get(jobId) as { c: number };
    expect(events.c).toBe(0);
  });
});

describe("恢复只碰「跑了一半」的任务", () => {
  it("running 与 verifying 被退回排队，终态原样不动", () => {
    const { jobs } = planWithJob(["mp4", "jianying"]);
    const [first, second] = jobs;
    forceStatus(first!.id, "running");
    forceStatus(second!.id, "verifying");

    recoverInterruptedDeliveries("2026-12-04T00:05:00.000Z");

    expect(jobRow(first!.id).status).toBe("queued");
    expect(jobRow(second!.id).status).toBe("queued");

    const { jobs: more } = planWithJob();
    forceStatus(more[0]!.id, "succeeded", { finished: "2026-12-04T00:00:00.000Z" });
    recoverInterruptedDeliveries("2026-12-04T00:05:00.000Z");
    expect(jobRow(more[0]!.id).status).toBe("succeeded");
  });

  it("重试排期只处理 queued 且到达退避时间的任务，不碰终态", () => {
    const { jobs } = planWithJob(["mp4", "jianying"]);
    const [first, second] = jobs;
    forceStatus(first!.id, "succeeded", { finished: "2026-12-04T00:00:00.000Z" });
    forceStatus(second!.id, "failed");
    // 退避以 updated_at 为基准（不是 started_at）：到期才知道该重排。
    db.prepare(
      "UPDATE delivery_jobs SET error_code = 'io_transient', attempt = 1, updated_at = ? WHERE id = ?",
    ).run("2026-12-04T00:00:00.000Z", second!.id);

    retryDueDeliveries("2026-12-04T00:00:10.000Z");

    expect(jobRow(first!.id).status).toBe("succeeded");
    expect(jobRow(second!.id).status).toBe("queued");
  });
});

describe("批量与单条重试的判定必须一致", () => {
  it("不可重试的失败件单条重试与批量重试给出相同结论", () => {
    const { planId, jobs } = planWithJob();
    forceStatus(jobs[0]!.id, "failed");
    db.prepare("UPDATE delivery_jobs SET error_code = 'disk_full', attempt = 1 WHERE id = ?").run(jobs[0]!.id);

    expect(() => retryDelivery({ jobId: jobs[0]!.id })).toThrow(DeliveryError);
    const bulk = retryFailedDeliveries({ projectId: "p1", editPlanId: planId });
    expect(bulk.retried).toEqual([]);
    expect(bulk.skipped.map((item) => item.reason)).toContain("not_retryable");
    expect(getDeliveryJob(jobs[0]!.id).status).toBe("failed");
  });
});
