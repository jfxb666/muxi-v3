import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

/**
 * 创建期的提示要能留下来（§26.97）。
 *
 * `createEditPlanFromVariant` 的 warnings 只在那一次调用的返回值里——
 * 对话框关掉之后，没人知道这条计划为什么没有片尾轨。
 */
const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("测试数据库尚未初始化");
    return testState.db;
  },
}));

const { createEditPlan, getEditPlan } = await import("../src/main/services/edit-plan-service");
const { buildCepSpec } = await import("./helpers/cep-fixture");

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-note-"));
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

describe("创建期的提示落成 plan_note", () => {
  it("带 notes 创建 → 检查里有一条 warn，读回来还在", () => {
    const plan = createEditPlan({
      projectId: "p1",
      spec: buildCepSpec(),
      createdBy: "test",
      notes: ["片尾「订阅」的素材未登记为项目素材（缺 SHA-256），暂未写入 CEP"],
    });
    const note = plan.checks.find((item) => item.id === "plan_note");
    expect(note?.status).toBe("warn");
    expect(note?.severity).toBe("warning");
    expect(note?.message).toContain("片尾");

    const reread = getEditPlan(plan.id);
    expect(reread.checks.some((item) => item.id === "plan_note" && item.message.includes("片尾"))).toBe(true);
  });

  it("notes 不影响状态：仍然 validated", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test", notes: ["一条提示"] });
    expect(plan.status).toBe("validated");
  });

  it("没有 notes 时不出 plan_note（常亮提示等于没提示）", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
    expect(plan.checks.some((item) => item.id === "plan_note")).toBe(false);
  });
});
