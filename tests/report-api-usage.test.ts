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

import { getBatchReport } from "../src/main/services/report-service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "55555555-5555-4555-8555-555555555555";
const ASSET_ID = "22222222-2222-4222-8222-222222222222";

function seed(db: DatabaseSync): void {
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, '成本项目', 'C:/tmp/muxi')").run(PROJECT_ID);
  db.prepare(
    "INSERT INTO assets (id, project_id, source_path) VALUES (?, ?, 'C:/tmp/muxi/source.mp4')"
  ).run(ASSET_ID, PROJECT_ID);
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '成本批次', 3, 30, 60)`
  ).run(BATCH_ID, PROJECT_ID);
}

function insertRun(db: DatabaseSync, id: string, inputTokens: number | null, outputTokens: number | null, cost: number | null): void {
  db.prepare(
    `INSERT INTO analysis_runs
       (id, project_id, asset_id, status, input_tokens, output_tokens, estimated_cost_usd)
     VALUES (?, ?, ?, 'completed', ?, ?, ?)`
  ).run(id, PROJECT_ID, ASSET_ID, inputTokens, outputTokens, cost);
}

describe("batch report API usage", () => {
  beforeEach(() => {
    testState.db = new DatabaseSync(":memory:");
    runMigrations(testState.db);
    seed(testState.db);
  });

  afterEach(() => {
    testState.db?.close();
    testState.db = null;
  });

  it("reports tokens without a fake dollar amount when prices are not set", () => {
    insertRun(testState.db!, "run1", 1200, 800, null);
    const report = getBatchReport(BATCH_ID);
    expect(report.apiUsage.scope).toBe("project");
    expect(report.apiUsage.inputTokens).toBe(1200);
    expect(report.apiUsage.outputTokens).toBe(800);
    expect(report.apiUsage.estimatedCostUsd).toBeNull();
    expect(report.apiUsage.note).toContain("未设置单价");
    expect(report.apiUsage.note).toContain("项目累计");
  });

  it("sums priced runs and exposes the cost basis", () => {
    insertRun(testState.db!, "run1", 1000, 500, 0.0123);
    insertRun(testState.db!, "run2", 2000, 1000, 0.0246);
    insertRun(testState.db!, "run3", 500, 200, null);
    const report = getBatchReport(BATCH_ID);
    expect(report.apiUsage.scope).toBe("project");
    expect(report.apiUsage.inputTokens).toBe(3500);
    expect(report.apiUsage.outputTokens).toBe(1700);
    expect(report.apiUsage.pricedRuns).toBe(2);
    expect(report.apiUsage.estimatedCostUsd).toBeCloseTo(0.0369, 4);
  });
});
