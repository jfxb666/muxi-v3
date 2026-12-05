import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { buildCepSpec, seedBatch, seedProject } from "./helpers/cep-fixture";

/**
 * 批次窗口的上限容差（SPEC §26.8）。
 *
 * 旧版 `validate-iterate` 的上限是 `duration_max_sec + duration_tolerance_sec`，下限严格。
 * 新版此前一律严格比较上限，等于比旧版更严——超出容忍带一点点的方案会被判超限。
 */

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({
  app: { getPath: () => join(process.cwd(), ".tmp-window-test") },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("未初始化数据库");
    return state.db;
  },
}));

const { DatabaseSync: Sqlite } = await import("node:sqlite");
const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan } = await import("../src/main/services/edit-plan-service");

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-window-"));
  state.db = new Sqlite(":memory:");
  runMigrations(state.db);
  seedProject(state.db, root);
  seedBatch(state.db, { minSec: 60, maxSec: 60 });
});

afterEach(() => {
  state.db?.close();
  state.db = null;
  rmSync(root, { recursive: true, force: true });
});

/** 三段各 `eachMs`，总时长 = 3 × eachMs。 */
function specOf(eachMs: number) {
  const base = buildCepSpec();
  return {
    ...base,
    segments: base.segments.map((segment) => ({ ...segment, srcInMs: 0, srcOutMs: eachMs })),
    sources: base.sources.map((source) => ({ ...source, durationMs: 600_000 })),
  };
}

describe("批次窗口的上限容差", () => {
  it("上限内 + 容差内：不判超限（75s 对 60s 上限、30s 容差）", () => {
    const plan = createEditPlan({ projectId: "p1", batchId: "b1", spec: specOf(25_000), createdBy: "test" });
    const window = plan.checks.find((check) => check.id === "batch_duration_window");
    expect(window?.status).toBe("pass");
    expect(window?.message).toContain("含 30s 上限容差");
  });

  it("超过上限 + 容差：仍然判超限", () => {
    const plan = createEditPlan({ projectId: "p1", batchId: "b1", spec: specOf(35_000), createdBy: "test" });
    const window = plan.checks.find((check) => check.id === "batch_duration_window");
    expect(window?.status).toBe("fail");
    expect(plan.status).toBe("rejected");
  });

  it("下限不给容差（旧版也只放宽上限）", () => {
    const plan = createEditPlan({ projectId: "p1", batchId: "b1", spec: specOf(15_000), createdBy: "test" });
    const window = plan.checks.find((check) => check.id === "batch_duration_window");
    expect(window?.status).toBe("fail");
  });
});
