import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

/** 超窗口要说清「差多少」（§26.101）。 */
const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { buildCepSpec } = await import("./helpers/cep-fixture");

let root = "";

function specOf(durationMs: number) {
  const spec = buildCepSpec();
  return { ...spec, segments: [{ ...spec.segments[0], srcInMs: 0, srcOutMs: durationMs }] };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-window-delta-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
    "p1",
    "项目",
    root,
    "2026-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z"
  );
  fs.writeFileSync(path.join(root, "source.mp4"), "x");
  // 窗口 20–30 秒、上限容差 10 秒 → [20000, 40000]
  db.prepare(
    "INSERT INTO batches (id, project_id, name, strategy, target_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, quality_threshold, dedupe_threshold, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run("b1", "p1", "批次", "standard", 3, 20, 30, 10, 0.5, 0.4, "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("窗口不达标时说清差多少", () => {
  it("超上限：消息给出超出的秒数，证据给出 excessMs", () => {
    const plan = createEditPlan({ projectId: "p1", batchId: "b1", spec: specOf(45_500), createdBy: "test" });
    const check = plan.checks.find((item) => item.id === "batch_duration_window");
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain("超出窗口上限 5.5 秒");
    expect(check?.evidence).toMatchObject({ excessMs: 5500, shortfallMs: 0 });
  });

  it("低于下限：消息给出还差多少，证据给出 shortfallMs", () => {
    const plan = createEditPlan({ projectId: "p1", batchId: "b1", spec: specOf(12_000), createdBy: "test" });
    const check = plan.checks.find((item) => item.id === "batch_duration_window");
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain("比窗口下限少 8.0 秒");
    expect(check?.evidence).toMatchObject({ shortfallMs: 8000, excessMs: 0 });
  });
});
