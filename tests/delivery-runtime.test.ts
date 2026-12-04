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
import { createEditPlan, type EditPlanView } from "../src/main/services/edit-plan-service";
import {
  cancelDelivery,
  claimNextDeliveryJob,
  executeDeliveryJob,
  getDeliveryJob,
  startDelivery,
  type DeliveryPorts,
} from "../src/main/services/delivery-service";
import { runDeliveryTickOnce } from "../src/main/services/delivery-driver";

/**
 * 2026-12-04 review 回归：
 * - 取消必须真的掐掉端口（不是只改一个状态）；
 * - C 类 parity 必须在两侧都成功之后真的跑；
 * - 进度必须能从 delivery_events 读出来（UI 画进度条要有数据）；
 * - 调度器必须能把 queued 任务推进到终态（否则用户点完没人跑）。
 */

let db: DatabaseSync;
let plan: EditPlanView;
let draftRoot = "";
let draftPath = "";

beforeEach(() => {
  draftRoot = mkdtempSync(join(tmpdir(), "muxi-delivery-"));
  draftPath = join(draftRoot, "muxi_batch_v1");
  mkdirSync(draftPath, { recursive: true });
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(draftRoot, { recursive: true, force: true });
});

function fakePorts(overrides: { mp4DurationMs?: number } = {}): DeliveryPorts {
  // 复用判定会查产物是否真的在磁盘上（§25.120），所以假端口必须真的写一个文件。
  const writtenMp4Path = join(draftRoot, "cep.mp4");
  writeFileSync(writtenMp4Path, "mp4");
  const sequence = plan.spec.segments.map((segment) => segment.assetId);
  return {
    mp4: async (context) => {
      context.onProgress({ stage: "rendering", percent: 42 });
      return {
        renderJobId: null,
        outputPath: writtenMp4Path,
        sizeBytes: 2048,
        durationMs: overrides.mp4DurationMs ?? 90000,
        sequence,
      };
    },
    jianying: async () => ({
      draftName: resolveDraftNameTemplate(plan.spec.delivery.jianying.draftNameTemplate, {
        variantId: plan.variantId,
        planVersion: plan.planVersion,
      }),
      draftPath,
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

function claim(target: "mp4" | "jianying") {
  const job = jobByTarget(target);
  db.prepare("UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?").run(job.id);
  return getDeliveryJob(job.id);
}

describe("取消：必须真的中断正在跑的端口", () => {
  it("running 时取消 → 端口收到 abort，最终状态是 cancelled", async () => {
    const job = claim("mp4");
    let abortObserved = false;
    const ports: DeliveryPorts = {
      ...fakePorts(),
      mp4: (context) =>
        new Promise((_resolve, reject) => {
          context.signal?.addEventListener("abort", () => {
            abortObserved = true;
            reject(new Error("FFMPEG_CANCELLED"));
          });
        }),
    };

    const running = executeDeliveryJob({ jobId: job.id, ports });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cancelDelivery({ jobId: job.id }).status).toBe("cancelled");
    const finished = await running;
    expect(abortObserved).toBe(true);
    expect(finished.status).toBe("cancelled");
  });
});

describe("C 类 parity：两侧都成功后才算，且顺序无关", () => {
  it("先 mp4 后 jianying：后完成的一侧带上 parity 证据", async () => {
    const mp4 = claim("mp4");
    await executeDeliveryJob({ jobId: mp4.id, ports: fakePorts() });
    const jianying = claim("jianying");
    const finished = await executeDeliveryJob({ jobId: jianying.id, ports: fakePorts() });
    expect(finished.status).toBe("succeeded");
    const parity = finished.checks.filter((check) => check.level === "C");
    expect(parity.map((check) => check.id).sort()).toEqual([
      "delivery_parity_duration",
      "delivery_parity_sequence",
    ]);
  });

  it("只跑一侧时不产生 parity（没有可比对象）", async () => {
    const mp4 = claim("mp4");
    const finished = await executeDeliveryJob({ jobId: mp4.id, ports: fakePorts() });
    expect(finished.checks.some((check) => check.level === "C")).toBe(false);
  });
});

describe("进度：UI 需要的进度来自 delivery_events", () => {
  it("端口上报一次 progress 之后，View 能读到 stage/percent", async () => {
    const job = claim("mp4");
    await executeDeliveryJob({ jobId: job.id, ports: fakePorts() });
    const view = getDeliveryJob(job.id);
    expect(view.progress?.stage).toBe("rendering");
    expect(view.progress?.percent).toBe(42);
    expect(view.progress?.at).toBeTruthy();
  });
});

describe("调度器：queued 任务会被真正推进", () => {
  it("runDeliveryTickOnce 认领并跑完一条任务", async () => {
    startDelivery({ editPlanId: plan.id, targets: ["mp4"] });
    const progressed = await runDeliveryTickOnce(undefined, fakePorts());
    expect(progressed).toBe(true);
    expect(claimNextDeliveryJob()).toBeNull();
    const view = getDeliveryJob(jobByTarget("mp4").id);
    expect(view.status).toBe("succeeded");
  });

  it("队列为空时返回 false，不抛错", async () => {
    await expect(runDeliveryTickOnce(undefined, fakePorts())).resolves.toBe(false);
  });
});
