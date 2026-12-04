import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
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
  MIN_BASELINE_SAMPLES,
  SLOW_RATIO,
  compareToBaseline,
  timingBaseline,
} from "../src/main/services/delivery-baseline";

let db: DatabaseSync;
let root: string;
let planId: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-baseline-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
  planId = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" }).id;
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function seedJob(id: string, options: { target?: string; status?: string; portMs?: number; qaMs?: number; project?: string } = {}): void {
  const target = options.target ?? "mp4";
  const status = options.status ?? "succeeded";
  db.prepare(
    `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, attempt, max_attempts, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, 3, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')`,
  ).run(id, options.project ?? "p1", planId, target, "key_" + id, "a".repeat(64), status);
  if (status === "succeeded") {
    db.prepare(
      "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, schema_version, payload_json, created_at) VALUES (?, ?, ?, 'succeeded', 1, ?, '2026-12-04T00:00:01.000Z')",
    ).run("ev_" + id, options.project ?? "p1", id, JSON.stringify({ timings: { portMs: options.portMs ?? 8000, qaMs: options.qaMs ?? 500 } }));
  }
}

describe("历史耗时基准", () => {
  it("样本不足时明确说不够，而不是拿 1 次当中位数", () => {
    seedJob("j1", { portMs: 5000 });
    const baseline = timingBaseline({ projectId: "p1", target: "mp4" });
    expect(baseline.sufficient).toBe(false);
    expect(baseline.samples).toBe(1);
    expect(baseline.medianPortMs).toBeNull();
    expect(MIN_BASELINE_SAMPLES).toBe(3);
  });

  it("样本够了给中位数（偶数个取中间两数的均值）", () => {
    for (const [id, portMs] of [["j1", 4000], ["j2", 8000], ["j3", 12000], ["j4", 20000]] as const) {
      seedJob(id, { portMs });
    }
    const baseline = timingBaseline({ projectId: "p1", target: "mp4" });
    expect(baseline.sufficient).toBe(true);
    expect(baseline.samples).toBe(4);
    expect(baseline.medianPortMs).toBe(10000); // (8000 + 12000) / 2
  });

  it("只统计成功且同目标同项目的交付", () => {
    seedJob("ok1", { portMs: 4000 });
    seedJob("ok2", { portMs: 6000 });
    seedJob("ok3", { portMs: 8000 });
    seedJob("bad", { portMs: 999999, status: "failed" });
    seedJob("other-target", { portMs: 999999, target: "jianying" });
    const baseline = timingBaseline({ projectId: "p1", target: "mp4" });
    expect(baseline.samples).toBe(3);
    expect(baseline.medianPortMs).toBe(6000);
  });

  it("可以排除当前任务本身，避免「这次慢」把基准拉高", () => {
    seedJob("slow", { portMs: 90000 });
    seedJob("ok1", { portMs: 4000 });
    seedJob("ok2", { portMs: 6000 });
    seedJob("ok3", { portMs: 8000 });
    const without = timingBaseline({ projectId: "p1", target: "mp4", excludeJobId: "slow" });
    const withSlow = timingBaseline({ projectId: "p1", target: "mp4" });
    expect(without.medianPortMs).toBe(6000); // 3 个样本：4000 / 6000 / 8000
    expect(withSlow.medianPortMs).toBe(7000); // 4 个样本：慢的那次进来后中位数被拉高
  });

  it("样本上限生效：只取最近 sampleSize 条", () => {
    for (let index = 0; index < 6; index += 1) seedJob("s" + index, { portMs: 1000 * (index + 1) });
    const baseline = timingBaseline({ projectId: "p1", target: "mp4", sampleSize: 3 });
    expect(baseline.samples).toBe(3);
  });
});

describe("与基准比较", () => {
  const baseline = { samples: 5, medianPortMs: 8000, medianQaMs: 500, sufficient: true };

  it("给出倍数并按 1.5 倍判慢", () => {
    expect(compareToBaseline(31_000, baseline)).toEqual({ ratio: 3.88, verdict: "slow" });
    expect(compareToBaseline(9_000, baseline)).toEqual({ ratio: 1.13, verdict: "normal" });
    expect(SLOW_RATIO).toBe(1.5);
  });

  it("没有基准时 verdict 是 unknown，而不是 normal", () => {
    expect(compareToBaseline(31_000, null).verdict).toBe("unknown");
    expect(compareToBaseline(31_000, { samples: 1, medianPortMs: null, medianQaMs: null, sufficient: false }).verdict).toBe(
      "unknown",
    );
  });

  it("中位数为 0 或负耗时都不做除法", () => {
    expect(compareToBaseline(1000, { ...baseline, medianPortMs: 0 }).verdict).toBe("unknown");
    expect(compareToBaseline(-1, baseline).verdict).toBe("unknown");
    expect(compareToBaseline(null, baseline).verdict).toBe("unknown");
  });
});
