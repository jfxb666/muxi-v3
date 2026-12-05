import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

/** 改版要把创建期的提示带着走（§26.98）。 */
const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { createEditPlan, reviseEditPlan } = await import("../src/main/services/edit-plan-service");
const { buildCepSpec } = await import("./helpers/cep-fixture");

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-note-carried-"));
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
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  testState.db?.close();
  testState.db = null;
});

describe("改版沿用创建期提示", () => {
  it("v1 有 plan_note → v2 也带着同一条", () => {
    const spec = buildCepSpec();
    const v1 = createEditPlan({
      projectId: "p1",
      spec,
      createdBy: "test",
      notes: ["片尾「订阅」的素材未登记为项目素材（缺 SHA-256），暂未写入 CEP"],
    });
    const v2 = reviseEditPlan({
      editPlanId: v1.id,
      segments: spec.segments.map((segment) => ({ assetId: segment.assetId, srcInMs: segment.srcInMs, srcOutMs: segment.srcOutMs })),
      createdBy: "test",
    });
    expect(v2.planVersion).toBe(2);
    expect(v2.checks.filter((item) => item.id === "plan_note").map((item) => item.message)).toEqual([
      "片尾「订阅」的素材未登记为项目素材（缺 SHA-256），暂未写入 CEP",
    ]);
  });

  it("v1 没有 plan_note → v2 也不凭空造一条", () => {
    const spec = buildCepSpec();
    const v1 = createEditPlan({ projectId: "p1", spec, createdBy: "test" });
    const v2 = reviseEditPlan({
      editPlanId: v1.id,
      segments: spec.segments.map((segment) => ({ assetId: segment.assetId, srcInMs: segment.srcInMs, srcOutMs: segment.srcOutMs })),
      createdBy: "test",
    });
    expect(v2.checks.some((item) => item.id === "plan_note")).toBe(false);
  });
});
