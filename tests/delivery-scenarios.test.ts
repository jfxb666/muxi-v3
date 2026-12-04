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

import { resolveDraftNameTemplate } from "../src/main/edit-plan/canonical";
import { DeliveryError, isRetryableCode } from "../src/main/edit-plan/errors";
import { createEditPlan, type EditPlanView } from "../src/main/services/edit-plan-service";
import {
  cancelDelivery,
  getDeliveryJob,
  recoverInterruptedDeliveries,
  startDelivery,
  type DeliveryPorts,
} from "../src/main/services/delivery-service";
import { runDeliveryTickOnce } from "../src/main/services/delivery-driver";
import { preflightDelivery } from "../src/main/services/delivery-preflight";
import { deliveryErrorCopy } from "../src/renderer/src/lib/delivery-copy";

/**
 * 场景集：把「会出什么事」一条条跑出来，而不是只在单测里各测一个函数。
 *
 * 这里刻意用假端口（坏素材另有 `tests/delivery-render-segment-error.test.ts` 用真
 * FFmpeg 覆盖），因为这些场景要验的是**产品在异常下的行为**：拦不拦、退不退、
 * 能不能重试、用户看到的是哪句话。真编码器的正确性由另一条测试负责。
 *
 * 每个场景都断言「用户会看到的结论」，而不只是数据库里某个字段。
 */

/** 场景清单：新增场景必须同步这里，防止「加了一个只跑一次的测试」却没进清单。 */
export const SCENARIO_IDS = [
  "corrupt-asset",
  "unwritable-output",
  "draft-name-collision",
  "cancel-mid-render",
  "crash-recovery",
] as const;

let db: DatabaseSync;
let workDir: string;
let draftRoot: string;
let draftPath = "";

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "muxi-scenario-"));
  draftRoot = join(workDir, "drafts");
  mkdirSync(draftRoot, { recursive: true });
  draftPath = join(draftRoot, "muxi_plan_v1");
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(workDir, { recursive: true, force: true });
});

function newPlan(): EditPlanView {
  return createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
}

function fakePorts(input: {
  plan: EditPlanView;
  mp4Failure?: () => never;
  waitForAbort?: boolean;
}): DeliveryPorts {
  const sequence = input.plan.spec.segments.map((segment) => segment.assetId);
  return {
    mp4: async (context) => {
      if (input.waitForAbort) {
        await new Promise<void>((resolve) => {
          context.signal?.addEventListener("abort", () => resolve());
        });
        throw new DeliveryError("io_transient", "端口在取消后被中断", { aborted: true });
      }
      if (input.mp4Failure) input.mp4Failure();
      return {
        renderJobId: null,
        outputPath: join(workDir, "cep.mp4"),
        sizeBytes: 2048,
        durationMs: 90000,
        sequence,
        sequenceSource: "spec" as const,
      };
    },
    jianying: async () => ({
      draftName: resolveDraftNameTemplate(input.plan.spec.delivery.jianying.draftNameTemplate, {
        variantId: input.plan.variantId,
        planVersion: input.plan.planVersion,
      }),
      draftPath: (() => {
        // 真实端口「先写盘再回报」：目录不落盘，隔离就没有东西可改名。
        mkdirSync(draftPath, { recursive: true });
        return draftPath;
      })(),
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

/** 只交付一个目标：多目标会让调度器去跑「另一个」任务，场景就不成立了。 */
function startOne(plan: EditPlanView, target: "mp4" | "jianying") {
  return startDelivery({ editPlanId: plan.id, targets: [target] }).jobs[0];
}

describe("场景集", () => {
  it("清单不遗漏：场景编号唯一且与产品承诺的清单一致", () => {
    expect(new Set(SCENARIO_IDS).size).toBe(SCENARIO_IDS.length);
    expect(SCENARIO_IDS).toHaveLength(5);
  });

  it("坏素材：失败指到具体段，可重试，用户看到的是「渲染出错」", async () => {
    const plan = newPlan();
    const job = startOne(plan, "mp4");
    await runDeliveryTickOnce(
      undefined,
      fakePorts({
        plan,
        mp4Failure: () => {
          throw new DeliveryError("ffmpeg_exit", "第 2 段渲染失败（b.mp4 40000-70000ms）：Invalid data found", {
            segmentIndex: 1,
          });
        },
      }),
    );

    const after = getDeliveryJob(job.id);
    expect(after.status).toBe("failed");
    expect(after.error?.code).toBe("ffmpeg_exit");
    expect(after.error?.retryable).toBe(true);
    expect(after.error?.message).toContain("第 2 段");
    // 用户看到的话术必须与后端判断一致：能重试就要显示能重试。
    expect(deliveryErrorCopy(after.error?.code).retryable).toBe(true);
  });

  it("输出目录写不进去：预检就拦住，任务根本不创建", async () => {
    // 把项目根指到一个普通文件上：mkdir 必然失败，等于「输出目录不可写」。
    const blocker = join(workDir, "not-a-dir");
    writeFileSync(blocker, "x");
    seedProject(db, blocker, "p2");
    const plan = createEditPlan({ projectId: "p2", spec: buildCepSpec(), createdBy: "tester" });

    const preflight = await preflightDelivery({
      editPlanId: plan.id,
      targets: ["mp4"],
      capcutCliVersion: "0.36.0",
    });
    expect(preflight.ready).toBe(false);
    expect(preflight.checks.find((check) => check.id === "mp4_output_writable")?.status).toBe("fail");

    // 服务层是最终闸门：把预检快照传进去，启动必须被拒。
    expect(() =>
      startDelivery({ editPlanId: plan.id, preflight: { ready: false, checks: preflight.checks } }),
    ).toThrow(/预检未通过/);
    const jobs = db.prepare("SELECT COUNT(*) AS c FROM delivery_jobs WHERE edit_plan_id = ?").get(plan.id) as {
      c: number;
    };
    expect(jobs.c).toBe(0);
  });

  it("草稿名撞车：第二个交付改名隔离，两条记录都留痕", async () => {
    const first = newPlan();
    const second = newPlan();
    // 两个计划共用同一个草稿目录：第二次必须隔离，而不是原地覆盖别人的草稿。
    startOne(first, "jianying");
    await runDeliveryTickOnce(undefined, fakePorts({ plan: first }));
    startOne(second, "jianying");
    await runDeliveryTickOnce(undefined, fakePorts({ plan: second }));

    const rows = db
      .prepare("SELECT edit_plan_id, draft_path FROM draft_exports ORDER BY created_at ASC, rowid ASC")
      .all() as Array<{ edit_plan_id: string; draft_path: string }>;
    expect(rows).toHaveLength(2);
    expect(rows[0].draft_path).toBe(draftPath);
    expect(rows[1].draft_path).not.toBe(draftPath);
    expect(rows[1].draft_path).toMatch(/(dup-|a\d+-)/);
    const quarantined = db
      .prepare("SELECT COUNT(*) AS c FROM delivery_events WHERE kind = 'quarantined_draft'")
      .get() as { c: number };
    expect(quarantined.c).toBeGreaterThan(0);
  });

  it("跑到一半取消：任务落 cancelled，不留草稿记录", async () => {
    const plan = newPlan();
    const job = startOne(plan, "mp4");
    const tick = runDeliveryTickOnce(undefined, fakePorts({ plan, waitForAbort: true }));

    // 等端口真正跑起来（状态变 running）再取消：取消一个还没开始的任务不算这个场景。
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (getDeliveryJob(job.id).status === "running") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(getDeliveryJob(job.id).status).toBe("running");

    cancelDelivery({ jobId: job.id });
    await tick;

    expect(getDeliveryJob(job.id).status).toBe("cancelled");
    const exports = db.prepare("SELECT COUNT(*) AS c FROM draft_exports WHERE edit_plan_id = ?").get(plan.id) as {
      c: number;
    };
    expect(exports.c).toBe(0);
  });

  it("崩溃重启：遗留的 running 任务回到队列，再跑一次就成", async () => {
    const plan = newPlan();
    const job = startOne(plan, "mp4");
    // 模拟进程在 running 时被杀：认领已经发生，但没有任何终态。
    db.prepare("UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?").run(job.id);

    const recovered = recoverInterruptedDeliveries();
    expect(recovered.requeued).toContain(job.id);
    expect(getDeliveryJob(job.id).status).toBe("queued");

    await runDeliveryTickOnce(undefined, fakePorts({ plan }));
    const after = getDeliveryJob(job.id);
    expect(after.status).toBe("succeeded");
    // 恢复不白送机会：崩溃前那次 running 与恢复后这次各计一次 attempt。
    expect(after.attempt).toBe(2);
    expect(isRetryableCode("recovered_interrupted")).toBe(true);
  });
});
