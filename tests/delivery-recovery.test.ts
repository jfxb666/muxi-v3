import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan } from "../src/main/services/edit-plan-service";
import {
  claimNextDeliveryJob,
  executeDeliveryJob,
  getDeliveryJob,
  retryDelivery,
  startDelivery,
  type DeliveryPorts,
} from "../src/main/services/delivery-service";

/**
 * 「这次好了」需要留痕：从第几次、什么错误恢复过来的（SPEC-10 §25.141）。
 * 只看状态的话，重试三次成功与一次成功在库里长得一模一样。
 */

let db: DatabaseSync;
let draftDir: string;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  draftDir = mkdtempSync(join(tmpdir(), "muxi-recovery-"));
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(draftDir, { recursive: true, force: true });
});

function portsThat(failTimes: number): { ports: DeliveryPorts; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    ports: {
      jianying: async () => {
        throw new DeliveryError("capcut_spawn_failed", "not used");
      },
      mp4: async (ctx) => {
        calls += 1;
        if (calls <= failTimes) throw new DeliveryError("ffmpeg_exit", `第 ${calls} 次失败`);
        ctx.onProgress?.({ stage: "assembling", percent: 90 });
        return {
          renderJobId: null,
          outputPath: join(draftDir, "out.mp4"),
          sizeBytes: 1024,
          durationMs: 90000,
          sequence: ["a1", "a1", "a1"],
          sequenceSource: "spec" as const,
        };
      },
    },
  };
}

async function run(jobId: string, ports: DeliveryPorts) {
  const claimed = claimNextDeliveryJob();
  expect(claimed?.id).toBe(jobId);
  return executeDeliveryJob({ jobId, ports });
}

function job(target: "mp4" | "jianying" = "mp4") {
  const spec = buildCepSpec();
  const plan = createEditPlan({ projectId: "p1", spec, createdBy: "test" });
  const started = startDelivery({ editPlanId: plan.id, targets: [target] });
  return { plan, jobId: started.jobs[0].id };
}

describe("恢复来源", () => {
  it("第一次就成功的任务不写「从什么恢复」——没有恢复可言", async () => {
    const { jobId } = job();
    const { ports } = portsThat(0);
    const result = await run(jobId, ports);
    expect(result.status).toBe("succeeded");
    expect(result.facts?.recoveredFrom).toBeUndefined();
  });

  it("重试后成功，事实里记得第几次失败、什么错误", async () => {
    const { jobId } = job();
    const { ports } = portsThat(1);

    const first = await run(jobId, ports);
    expect(first.status).toBe("failed");
    retryDelivery({ jobId });

    const second = await run(jobId, ports);
    expect(second.status).toBe("succeeded");
    expect(second.facts?.recoveredFrom).toEqual({
      attempt: 1,
      errorCode: "ffmpeg_exit",
      at: expect.any(String),
    });
  });

  it("第二次重试也失败时，最后一次失败不带恢复记录", async () => {
    const { jobId } = job();
    const { ports } = portsThat(2);

    await run(jobId, ports);
    retryDelivery({ jobId });
    const second = await run(jobId, ports);
    expect(second.status).toBe("failed");
    expect(second.facts?.recoveredFrom).toBeUndefined();
    expect(getDeliveryJob(jobId).attempt).toBe(2);
  });
});
