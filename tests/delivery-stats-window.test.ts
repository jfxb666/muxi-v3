import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getPath: () => tmpdir(), getAppPath: () => process.cwd() } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => testState.db }));

const { runMigrations } = await import("../src/main/database/migrations");
const { deliveryStats } = await import("../src/main/services/delivery-stats");
const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { buildCepSpec, seedProject } = await import("./helpers/cep-fixture");

let root = "";
let planId = "";

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  testState.db = db;
  root = mkdtempSync(join(tmpdir(), "muxi-window-"));
  seedProject(testState.db!, root);
  planId = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", now: NOW.toISOString() }).id;
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  rmSync(root, { recursive: true, force: true });
});

const NOW = new Date("2026-12-05T05:00:00.000Z");

function seedJob(status: string, createdAt: string): void {
  const db = testState.db!;
  const id = `${status}-${Math.random().toString(36).slice(2, 10)}`;
  db.prepare(
    [
      "INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, status, delivery_key, spec_sha256, profile_version,",
      "  attempt, max_attempts, created_at, updated_at)",
      "VALUES (?, 'p1', ?, 'mp4', ?, ?, ?, 1, 0, 3, ?, ?)",
    ].join("\n"),
  ).run(id, planId, status, id, "a".repeat(64), createdAt, createdAt);
}

/**
 * 总量会被历史无限稀释。一条方案早期失败两次、后来稳定交付二十次，总量仍是 91%，
 * 但用户此刻真正想知道的是「最近还稳不稳」。
 */
describe("交付统计的时间窗口（SPEC-10 §25.109）", () => {
  it("没请求窗口时不返回 window，行为与之前一致", () => {
    seedJob("succeeded", "2026-12-04T00:00:00.000Z");

    const stats = deliveryStats({ projectId: "p1" });

    expect(stats.total).toBe(1);
    expect(stats.windowDays).toBeNull();
    expect(stats.window).toBeNull();
  });

  it("窗口只数窗口内创建的任务，全量口径不变", () => {
    // 十天前的两次失败把全量成功率压到 60%，而最近七天是干净的 3/3。
    seedJob("failed", "2026-11-25T00:00:00.000Z");
    seedJob("failed", "2026-11-26T00:00:00.000Z");
    seedJob("succeeded", "2026-12-04T00:00:00.000Z");
    seedJob("succeeded", "2026-12-03T00:00:00.000Z");
    seedJob("succeeded", "2026-12-02T00:00:00.000Z");

    const stats = deliveryStats({ projectId: "p1", sinceDays: 7, now: NOW });

    expect(stats.total).toBe(5);
    expect(stats.decided).toBe(5);
    expect(stats.successRate).toBe(0.6);
    expect(stats.windowDays).toBe(7);
    expect(stats.window).toMatchObject({ days: 7, total: 3, decided: 3, successRate: 1 });
  });

  it("窗口内样本不足时给 null，而不是把小样本算成 100%", () => {
    seedJob("succeeded", "2026-12-04T00:00:00.000Z");

    const stats = deliveryStats({ projectId: "p1", sinceDays: 7, now: NOW });

    expect(stats.window?.decided).toBe(1);
    expect(stats.window?.successRate).toBeNull();
  });

  it("窗口内没有任务时 total 为 0，界面据此不显示这一行", () => {
    seedJob("succeeded", "2026-11-01T00:00:00.000Z");

    const stats = deliveryStats({ projectId: "p1", sinceDays: 7, now: NOW });

    expect(stats.total).toBe(1);
    expect(stats.window).toMatchObject({ total: 0, decided: 0, successRate: null });
  });

  it("按 created_at 划窗口，排队久但最近才完成的任务算在窗口内", () => {
    // created 在窗口内、finished 更近：两个字段同一天，关键是不要把排队时长算成窗口外。
    seedJob("queued", "2026-12-04T23:00:00.000Z");

    const stats = deliveryStats({ projectId: "p1", sinceDays: 1, now: NOW });

    expect(stats.window?.total).toBe(1);
  });
});
