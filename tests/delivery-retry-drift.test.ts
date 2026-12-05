import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null, userData: "" }));

vi.mock("electron", () => ({
  app: {
    getVersion: () => "0.1.0",
    getPath: () => testState.userData,
  },
}));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan, reviseEditPlan } from "../src/main/services/edit-plan-service";
import {
  claimNextDeliveryJob,
  executeDeliveryJob,
  getDeliveryJob,
  retryDelivery,
  retryDueDeliveries,
  retryFailedDeliveries,
  startDelivery,
} from "../src/main/services/delivery-service";

let db: DatabaseSync;
let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-drift-"));
  testState.userData = root;
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(root, { recursive: true, force: true });
});

/** 起一条失败的 mp4 任务（端口直接抛可重试错误）。 */
async function failedJob(planId: string): Promise<string> {
  const started = startDelivery({ editPlanId: planId, targets: ["mp4"] });
  const jobId = started.jobs[0]!.id;
  claimNextDeliveryJob();
  await executeDeliveryJob({
    jobId,
    ports: {
      mp4: () => {
        throw new DeliveryError("ffmpeg_exit", "编码器炸了");
      },
      jianying: () => {
        throw new Error("unused");
      },
    },
  });
  expect(getDeliveryJob(jobId).status).toBe("failed");
  return jobId;
}

describe("重试 vs 重做：计划改过就不许重试（§25.134）", () => {
  it("计划内容改过之后，重试被拒并指向重做", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const jobId = await failedJob(plan.id);

    // 改一段的入点 → 新内容、新指纹
    reviseEditPlan({
      editPlanId: plan.id,
      segments: [
        { assetId: "a1", srcInMs: 1000, srcOutMs: 30000 },
        { assetId: "a1", srcInMs: 40000, srcOutMs: 70000 },
        { assetId: "a1", srcInMs: 140000, srcOutMs: 170000 },
      ],
      createdBy: "tester",
    });

    expect(() => retryDelivery({ jobId })).toThrow(DeliveryError);
    expect(() => retryDelivery({ jobId })).toThrow(/旧版本内容/);
    expect(getDeliveryJob(jobId).status).toBe("failed");
  });

  it("计划被取代后，旧任务不许再排队——哪怕内容逐字相同（§26.36）", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const jobId = await failedJob(plan.id);

    // 内容一个字都没改，只是被新版本取代：旧任务代表「已退休的版本」。
    db.prepare("UPDATE edit_plans SET status = 'superseded' WHERE id = ?").run(plan.id);

    expect(() => retryDelivery({ jobId })).toThrow(/已被新版本取代/);
    expect(getDeliveryJob(jobId).status).toBe("failed");
  });
  it("计划没改过时重试照常（不是一律拒绝）", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const jobId = await failedJob(plan.id);

    const view = retryDelivery({ jobId });
    expect(view.status).toBe("queued");
  });

  it("批量重试把漂移的标成 plan_changed，其余照常排队", async () => {
    const drifted = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const clean = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const driftedJob = await failedJob(drifted.id);
    const cleanJob = await failedJob(clean.id);
    reviseEditPlan({
      editPlanId: drifted.id,
      segments: [
        { assetId: "a1", srcInMs: 1000, srcOutMs: 30000 },
        { assetId: "a1", srcInMs: 40000, srcOutMs: 70000 },
        { assetId: "a1", srcInMs: 140000, srcOutMs: 170000 },
      ],
      createdBy: "tester",
    });

    const result = retryFailedDeliveries({ projectId: "p1" });

    expect(result.retried).toEqual([cleanJob]);
    expect(result.skipped).toContainEqual({ jobId: driftedJob, reason: "plan_changed" });
  });

  it("自动重试也不碰漂移任务——旧内容不该被后台悄悄重跑", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const jobId = await failedJob(plan.id);
    reviseEditPlan({
      editPlanId: plan.id,
      segments: [
        { assetId: "a1", srcInMs: 1000, srcOutMs: 30000 },
        { assetId: "a1", srcInMs: 40000, srcOutMs: 70000 },
        { assetId: "a1", srcInMs: 140000, srcOutMs: 170000 },
      ],
      createdBy: "tester",
    });

    expect(retryDueDeliveries(new Date(Date.now() + 60_000).toISOString())).toEqual([]);
    expect(getDeliveryJob(jobId).status).toBe("failed");
  });
});
