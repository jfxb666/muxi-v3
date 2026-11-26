import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import {
  assertBatchBudgetAllowsStart,
  getBatchBudgetStatus,
  normalizeApiBudget,
} from "../src/main/services/budget-service";
import { createBatch, updateBatchBudget } from "../src/main/services/batch-service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const ASSET_ID = "33333333-3333-4333-8333-333333333333";
const BATCH_ID = "44444444-4444-4444-8444-444444444444";

function seed(): void {
  const db = testState.db!;
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '预算项目', 'C:/tmp/muxi')").run(PROJECT_ID);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '其他项目', 'C:/tmp/other')").run(OTHER_PROJECT_ID);
  db.prepare("INSERT INTO assets (id, project_id, source_path) VALUES (?, ?, 'C:/tmp/muxi/source.mp4')")
    .run(ASSET_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec, api_budget_usd)
     VALUES (?, ?, '预算批次', 2, 5, 30, NULL)`
  ).run(BATCH_ID, PROJECT_ID);
}

function setBudget(value: number | null): void {
  testState.db!.prepare("UPDATE batches SET api_budget_usd = ? WHERE id = ?").run(value, BATCH_ID);
}

function insertRun(id: string, cost: number | null, status = "completed", projectId = PROJECT_ID): void {
  testState.db!.prepare(
    `INSERT INTO analysis_runs (id, project_id, asset_id, status, estimated_cost_usd)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, projectId, ASSET_ID, status, cost);
}

describe("API budget", () => {
  beforeEach(() => {
    testState.db = new DatabaseSync(":memory:");
    runMigrations(testState.db);
    seed();
  });

  afterEach(() => {
    testState.db?.close();
    testState.db = null;
  });

  it("normalizes optional dollar values and rejects invalid precision or ranges", () => {
    expect(normalizeApiBudget(null)).toBeNull();
    expect(normalizeApiBudget(undefined)).toBeNull();
    expect(normalizeApiBudget("")).toBeNull();
    expect(normalizeApiBudget(5.5)).toBe(5.5);
    expect(() => normalizeApiBudget("5")).toThrow("必须是数字");
    expect(() => normalizeApiBudget(-0.01)).toThrow("$0–$10000");
    expect(() => normalizeApiBudget(10_000.01)).toThrow("$0–$10000");
    expect(() => normalizeApiBudget(1.001)).toThrow("两位小数");
  });

  it("does not claim a budget pass when no cap is configured", () => {
    insertRun("run1", 0.63);
    const status = getBatchBudgetStatus(BATCH_ID);
    expect(status.severity).toBe("unset");
    expect(status.allowed).toBe(true);
    expect(status.verified).toBe(false);
    expect(status.spentUsd).toBe(0.63);
    expect(status.reason).toContain("未设置 API 预算上限");
  });

  it("passes only when the project's completed AI cost is fully priced and below the cap", () => {
    setBudget(5);
    insertRun("run1", 0.0123);
    insertRun("run2", 0.0246);
    const status = getBatchBudgetStatus(BATCH_ID);
    expect(status.severity).toBe("ok");
    expect(status.allowed).toBe(true);
    expect(status.verified).toBe(true);
    expect(status.spentUsd).toBeCloseTo(0.0369, 4);
    expect(status.remainingUsd).toBeCloseTo(4.9631, 4);
    expect(status.reason).toContain("预算内");
  });

  it("blocks production when the project's AI cost exceeds the batch cap", () => {
    setBudget(0.5);
    insertRun("run1", 0.63);
    const status = getBatchBudgetStatus(BATCH_ID);
    expect(status.severity).toBe("over");
    expect(status.allowed).toBe(false);
    expect(status.reason).toContain("$0.50");
    expect(status.reason).toContain("$0.6300");
    expect(status.reason).toContain("已阻止启动渲染");
    expect(status.note).toContain("项目累计");
    expect(() => assertBatchBudgetAllowsStart(BATCH_ID)).toThrow("已阻止启动渲染");
  });

  it("blocks at the exact limit because further spend would exceed it", () => {
    setBudget(0.63);
    insertRun("run1", 0.63);
    const status = getBatchBudgetStatus(BATCH_ID);
    expect(status.severity).toBe("at_limit");
    expect(status.allowed).toBe(false);
    expect(status.reason).toContain("已达到");
  });

  it("warns instead of pretending to verify when some completed runs have no recorded price", () => {
    setBudget(5);
    insertRun("run1", 0.1);
    insertRun("run2", null);
    const status = getBatchBudgetStatus(BATCH_ID);
    expect(status.severity).toBe("unknown");
    expect(status.allowed).toBe(true);
    expect(status.verified).toBe(false);
    expect(status.spentUsd).toBe(0.1);
    expect(status.spentIsLowerBound).toBe(true);
    expect(status.reason).toContain("不能视为预算通过");
  });

  it("still blocks when the known lower-bound cost already exceeds the cap", () => {
    setBudget(0.05);
    insertRun("run1", 0.1);
    insertRun("run2", null);
    const status = getBatchBudgetStatus(BATCH_ID);
    expect(status.severity).toBe("over");
    expect(status.allowed).toBe(false);
    expect(status.reason).toContain("下限");
  });

  it("does not mix another project's AI cost into the batch budget", () => {
    setBudget(1);
    testState.db!.prepare("INSERT INTO assets (id, project_id, source_path) VALUES (?, ?, 'C:/tmp/other/source.mp4')")
      .run("55555555-5555-4555-8555-555555555555", OTHER_PROJECT_ID);
    insertRun("run-other", 99, "completed", OTHER_PROJECT_ID);
    const status = getBatchBudgetStatus(BATCH_ID);
    expect(status.spentUsd).toBe(0);
    expect(status.severity).toBe("ok");
  });

  it("persists and clears the budget through real batch service calls", () => {
    const created = createBatch({
      projectId: PROJECT_ID,
      name: "持久化预算",
      targetCount: 3,
      minCount: 1,
      maxCount: 5,
      durationMinSec: 30,
      durationMaxSec: 60,
      qualityThreshold: "medium",
      dedupeThreshold: 0.65,
      strategy: "auto",
      apiBudgetUsd: 2.5,
    });
    expect(created.api_budget_usd).toBe(2.5);
    expect(created.budget?.budgetUsd).toBe(2.5);
    expect(getBatchBudgetStatus(created.id).budgetUsd).toBe(2.5);

    const degenerate = {
      projectId: PROJECT_ID, name: "非法时长", targetCount: 2, minCount: 1, maxCount: 3,
      durationMinSec: 30, durationMaxSec: 60, qualityThreshold: "medium" as const,
      dedupeThreshold: 0.65, strategy: "auto",
    };
    expect(() => createBatch({ ...degenerate, durationMinSec: 0 })).toThrow(/时长下限/);
    expect(() => createBatch({ ...degenerate, durationMaxSec: 1200 })).toThrow(/时长上限/);
    expect(() => createBatch({ ...degenerate, targetCount: 0, minCount: 0 })).toThrow(/条数/);
    expect(() => createBatch({ ...degenerate, maxHookReuse: 0 })).toThrow(/复用上限/);
    expect(() => createBatch({ ...degenerate, maxEndingReuse: 21 })).toThrow(/复用上限/);
    const withLimits = createBatch({ ...degenerate, maxHookReuse: 2, maxEndingReuse: 5 });
    expect(withLimits.max_hook_reuse).toBe(2);
    expect(withLimits.max_ending_reuse).toBe(5);
    const defaults = createBatch({ ...degenerate, name: "默认复用上限" } as never);
    expect([defaults.max_hook_reuse, defaults.max_ending_reuse]).toEqual([3, 3]);

    const cleared = updateBatchBudget(created.id, null);
    expect(cleared.api_budget_usd).toBeNull();
    expect(getBatchBudgetStatus(created.id).severity).toBe("unset");
    expect(() => updateBatchBudget(created.id, 1.001)).toThrow("两位小数");
  });
});
