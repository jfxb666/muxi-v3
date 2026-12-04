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

import { createEditPlan } from "../src/main/services/edit-plan-service";
import {
  executeDeliveryJob,
  getDeliveryJob,
  startDelivery,
  type DeliveryPortContext,
  type DeliveryPorts,
  type Mp4PortResult,
} from "../src/main/services/delivery-service";

let db: DatabaseSync;
let root: string;

const NOW = "2026-12-04T09:00:00.000Z";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-progress-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function progressPayloads(jobId: string): Array<{ stage: string; percent: number | null }> {
  return (
    db
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'progress' ORDER BY rowid")
      .all(jobId) as unknown as Array<{ payload_json: string }>
  ).map((row) => JSON.parse(row.payload_json) as { stage: string; percent: number | null });
}

/** 跑一次只交 MP4 的交付，端口按给定序列回调进度。 */
async function runWithProgress(callbacks: Array<{ stage: string; percent?: number }>): Promise<{ jobId: string }> {
  const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
  db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
  const started = startDelivery({ editPlanId: plan.id, targets: ["mp4"], now: NOW });
  const jobId = started.jobs[0]!.id;
  // 认领：执行器只接受 running，正常由 driver 的 claim 完成，这里直接置位。
  db.prepare("UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?").run(jobId);

  const ports: DeliveryPorts = {
    async mp4(context: DeliveryPortContext): Promise<Mp4PortResult> {
      for (const callback of callbacks) context.onProgress(callback);
      mkdirSync(join(root, "renders"), { recursive: true });
      return {
        renderJobId: "phase-progress",
        outputPath: join(root, "renders", "out.mp4"),
        sizeBytes: 1024,
        durationMs: 2250,
        sequence: ["a1", "a1", "a1"],
      };
    },
    async jianying() {
      throw new Error("本用例只交 MP4");
    },
  };

  await executeDeliveryJob({ jobId, ports, now: NOW });
  return { jobId };
}

describe("进度只增不减", () => {
  it("端口回退百分比（按段渲染会把 66% 报回 33%）时，记录值停在最大值", async () => {
    const { jobId } = await runWithProgress([
      { stage: "rendering", percent: 0 },
      { stage: "rendering", percent: 33 },
      { stage: "rendering", percent: 66 },
      { stage: "rendering", percent: 33 },
      { stage: "rendering", percent: 66 },
      { stage: "rendering", percent: 90 },
    ]);
    const percents = progressPayloads(jobId).map((item) => item.percent);
    expect(percents).toEqual([0, 33, 66, 66, 66, 90]);
  });

  it("读回来的进度是最大值——进度条往前走，剩余时间不会往后跳", async () => {
    const { jobId } = await runWithProgress([
      { stage: "rendering", percent: 10 },
      { stage: "rendering", percent: 50 },
      { stage: "rendering", percent: 20 },
    ]);
    expect(getDeliveryJob(jobId)?.progress?.percent).toBe(50);
  });

  it("不带 percent 的回调沿用上一次的值，而不是把进度清空", async () => {
    const { jobId } = await runWithProgress([
      { stage: "rendering", percent: 40 },
      { stage: "qa" },
    ]);
    const payloads = progressPayloads(jobId);
    expect(payloads).toHaveLength(2);
    expect(payloads[1]).toEqual({ stage: "qa", percent: 40 });
    expect(getDeliveryJob(jobId)?.progress).toMatchObject({ stage: "qa", percent: 40 });
  });

  it("负数与非有限数按「没有新进度」处理", async () => {
    const { jobId } = await runWithProgress([
      { stage: "rendering", percent: 30 },
      { stage: "rendering", percent: Number.NaN },
      { stage: "rendering", percent: -5 },
    ]);
    expect(progressPayloads(jobId).map((item) => item.percent)).toEqual([30, 30, 30]);
  });
});
