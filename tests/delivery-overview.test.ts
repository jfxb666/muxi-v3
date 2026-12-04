import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getPath: () => tmpdir(), getAppPath: () => process.cwd() } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => testState.db }));

const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { startDelivery } = await import("../src/main/services/delivery-service");
const { deliveryOverview } = await import("../src/main/services/delivery-overview");
const { buildCepSpec, seedProject } = await import("./helpers/cep-fixture");

let root = "";

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  testState.db = db;
  root = mkdtempSync(join(tmpdir(), "muxi-overview-"));
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  rmSync(root, { recursive: true, force: true });
});

const NOW = "2026-12-05T04:00:00.000Z";

/**
 * 快照的意义是「同一时刻」：面板一屏上有聚合、统计、健康、队列四块，
 * 分四次读就会读到四个时刻，于是可以合法地出现「MP4 还在跑、队列里那条已成功」。
 */
describe("交付面板快照（SPEC-10 §25.107）", () => {
  it("一次读给出四块内容，且都带同一时间戳", () => {
    const db = testState.db!;
    seedProject(db, root);
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", now: NOW });
    startDelivery({ editPlanId: plan.id, targets: ["mp4"], now: NOW });

    const overview = deliveryOverview({ projectId: "p1", editPlanId: plan.id, now: NOW });

    expect(overview.at).toBe(NOW);
    expect(overview.projectId).toBe("p1");
    expect(overview.editPlanId).toBe(plan.id);
    expect(overview.aggregate?.overall).toBe("queued");
    expect(overview.queue).toHaveLength(1);
    expect(overview.queue[0].target).toBe("mp4");
    expect(overview.stats.total).toBe(1);
    expect(overview.health.state).toBe("unknown");
  });

  it("选中计划不存在时，队列与统计照常给出——整屏不该因为一个坏 id 变错误", () => {
    const db = testState.db!;
    seedProject(db, root);
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", now: NOW });
    startDelivery({ editPlanId: plan.id, now: NOW });

    const overview = deliveryOverview({ projectId: "p1", editPlanId: "plan_zzzzzzzzzzzzzzzzzzzzzzzzzz", now: NOW });

    expect(overview.aggregate).toBeNull();
    expect(overview.queue).toHaveLength(2);
    expect(overview.stats.total).toBe(2);
  });

  it("未选中计划时不聚合，只给项目级信息", () => {
    const db = testState.db!;
    seedProject(db, root);

    const overview = deliveryOverview({ projectId: "p1", now: NOW });

    expect(overview.aggregate).toBeNull();
    expect(overview.editPlanId).toBeNull();
    expect(overview.queue).toEqual([]);
    expect(overview.stats.total).toBe(0);
    // 没有任务时成功率是 null，不是 0：没有样本不等于全是失败。
    expect(overview.stats.successRate).toBeNull();
  });

  it("队列上限被夹在 1..200，越界不会把整表拖出来", () => {
    const db = testState.db!;
    seedProject(db, root);
    for (let index = 0; index < 3; index += 1) {
      const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", now: NOW });
      startDelivery({ editPlanId: plan.id, now: NOW });
    }

    expect(deliveryOverview({ projectId: "p1", queueLimit: 2, now: NOW }).queue).toHaveLength(2);
    expect(deliveryOverview({ projectId: "p1", queueLimit: 0, now: NOW }).queue).toHaveLength(1);
    expect(deliveryOverview({ projectId: "p1", queueLimit: 10_000, now: NOW }).queue).toHaveLength(6);
  });
});
