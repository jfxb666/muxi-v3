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

import { createEditPlan } from "../src/main/services/edit-plan-service";
import { getDeliveryJob, startDelivery, type DeliveryPorts } from "../src/main/services/delivery-service";
import { runDeliveryTickOnce } from "../src/main/services/delivery-driver";
import { elapsedSince, estimateRemainingMs, formatDuration } from "../src/renderer/src/lib/delivery-timing";

/**
 * 耗时：用户只问两句——「等了多久」「还差多少」。
 *
 * 这条测试同时钉住两个东西：文案公式对（纯函数），以及**耗时真的被记下来了**
 * （否则面板上的「已用」永远算不出来，只能拿 createdAt 糊弄）。
 */

describe("formatDuration", () => {
  it("按量级换单位，不出现 137 秒这种读着费劲的数", () => {
    expect(formatDuration(0)).toBe("0 毫秒");
    expect(formatDuration(850)).toBe("850 毫秒");
    expect(formatDuration(45_000)).toBe("45 秒");
    expect(formatDuration(134_000)).toBe("2 分 14 秒");
    expect(formatDuration(120_000)).toBe("2 分");
    expect(formatDuration(3_780_000)).toBe("1 时 03 分");
  });

  it("坏输入不抛异常，给破折号", () => {
    expect(formatDuration(Number.NaN)).toBe("—");
    expect(formatDuration(-5)).toBe("—");
  });
});

describe("elapsedSince", () => {
  it("算差值；时间戳坏掉时返回 null 而不是猜 0", () => {
    const now = Date.parse("2026-12-04T08:00:00.000Z");
    expect(elapsedSince("2026-12-04T07:58:30.000Z", now)).toBe(90_000);
    expect(elapsedSince(null, now)).toBeNull();
    expect(elapsedSince("not-a-date", now)).toBeNull();
  });

  it("时钟回拨（now 早于 startedAt）时不显示负数", () => {
    const now = Date.parse("2026-12-04T08:00:00.000Z");
    expect(elapsedSince("2026-12-04T08:05:00.000Z", now)).toBe(0);
  });
});

describe("estimateRemainingMs", () => {
  it("进度太小时不给估算：2% 会把误差放大 50 倍", () => {
    expect(estimateRemainingMs({ elapsedMs: 24_000, percent: 2 })).toBeNull();
    expect(estimateRemainingMs({ elapsedMs: 24_000, percent: null })).toBeNull();
  });

  it("有意义的进度按比例外推", () => {
    // 跑了 30 秒到 50%，剩下一半 → 还差 30 秒。
    expect(estimateRemainingMs({ elapsedMs: 30_000, percent: 50 })).toBe(30_000);
    expect(estimateRemainingMs({ elapsedMs: 10_000, percent: 25 })).toBe(30_000);
    expect(estimateRemainingMs({ elapsedMs: 10_000, percent: 100 })).toBeNull();
  });
});

describe("服务层：耗时真的落进终态事件", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    seedProject(db, "C:/tmp/p1");
    testState.db = db;
  });

  afterEach(() => {
    db.close();
    testState.db = null;
  });

  it("端口耗时有量、QA 耗时不为负，视图能读出来", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs[0];
    const sequence = plan.spec.segments.map((segment) => segment.assetId);
    const ports: DeliveryPorts = {
      mp4: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
          renderJobId: null,
          outputPath: "C:/tmp/x.mp4",
          sizeBytes: 1024,
          durationMs: plan.expectedDurationMs,
          sequence,
          sequenceSource: "spec" as const,
        };
      },
      jianying: async () => {
        throw new Error("unused");
      },
    };

    await runDeliveryTickOnce(undefined, ports);
    const after = getDeliveryJob(job.id);
    expect(after.status).toBe("succeeded");
    expect(after.timings).not.toBeNull();
    // 端口至少等了 30ms；用 >=20 给调度抖动留余量，不假装精确。
    expect(after.timings!.portMs).toBeGreaterThanOrEqual(20);
    expect(after.timings!.qaMs).toBeGreaterThanOrEqual(0);
  });

  it("还没跑完的任务没有耗时（不拿 0 冒充）", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs[0];
    expect(getDeliveryJob(job.id).timings).toBeNull();
  });
});
