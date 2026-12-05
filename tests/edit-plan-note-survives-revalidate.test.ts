import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

/** 重新校验不该抹掉创建期的提示（§26.100）。 */
const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { createEditPlan, validateEditPlan, getEditPlan } = await import("../src/main/services/edit-plan-service");
const { buildCepSpec } = await import("./helpers/cep-fixture");

let root = "";
const NOTE = "片尾「订阅」的素材未登记为项目素材（缺 SHA-256），暂未写入 CEP";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-note-revalidate-"));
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

describe("重新校验保留创建期提示", () => {
  it("带 note 的计划重校验后 note 还在", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", notes: [NOTE] });
    const revalidated = await validateEditPlan({
      editPlanId: plan.id,
      resolver: {
        resolve: (relPath: string) => ({ relPath, absolutePath: path.join(root, relPath), sizeBytes: 1 }),
        sha256: async () => "a".repeat(64),
        probe: () => ({ durationMs: 5000, width: 1920, height: 1080 }),
      },
    });
    expect(revalidated.checks.filter((item) => item.id === "plan_note").map((item) => item.message)).toEqual([NOTE]);
    // 读回来也一样（落库的是带 note 的那份）
    expect(getEditPlan(plan.id).checks.some((item) => item.id === "plan_note")).toBe(true);
  });

  it("没有 note 的计划重校验后也不会凭空多一条", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
    const revalidated = await validateEditPlan({
      editPlanId: plan.id,
      resolver: {
        resolve: (relPath: string) => ({ relPath, absolutePath: path.join(root, relPath), sizeBytes: 1 }),
        sha256: async () => "a".repeat(64),
        probe: () => ({ durationMs: 5000, width: 1920, height: 1080 }),
      },
    });
    expect(revalidated.checks.some((item) => item.id === "plan_note")).toBe(false);
  });
});
