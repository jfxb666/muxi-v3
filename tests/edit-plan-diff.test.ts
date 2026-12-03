import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { diffSegmentLists, diffSpecs } from "../src/main/edit-plan/diff";
import { buildCepSpec } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({
  app: { getPath: () => "C:/tmp/muxi-diff-test" },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("数据库未初始化");
    return testState.db;
  },
}));

const { createEditPlan, compareEditPlans } = await import("../src/main/services/edit-plan-service");

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  testState.db.exec("PRAGMA foreign_keys = ON;");
  runMigrations(testState.db);
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
});

function withSegments(dropIndex: number | null, trimMs = 0) {
  const spec = buildCepSpec();
  const segments = spec.segments
    .filter((segment) => segment.index !== dropIndex)
    .map((segment, index) => ({
      ...segment,
      index,
      srcOutMs: segment.srcOutMs - trimMs,
    }));
  return { ...spec, segments };
}

describe("段级差异（纯函数）", () => {
  it("同一份 spec：内容一致，没有任何加减改", () => {
    const spec = buildCepSpec();
    const diff = diffSpecs(spec, spec);
    expect(diff.identicalContent).toBe(true);
    expect(diff.segments).toMatchObject({ added: [], removed: [], changed: [], reordered: false, unchanged: 3 });
    expect(diff.duration.deltaMs).toBe(0);
    expect(diff.styleChanged).toBe(false);
  });

  it("删掉中间一段：removed 定位到原下标，其余保持 unchanged", () => {
    const left = buildCepSpec();
    const right = withSegments(1);
    const diff = diffSpecs(left, right);
    expect(diff.identicalContent).toBe(false);
    expect(diff.segments.removed.map((item) => item.index)).toEqual([1]);
    expect(diff.segments.added).toEqual([]);
    expect(diff.segments.changed).toEqual([]);
    expect(diff.segments.unchanged).toBe(2);
    // 删段不算重排：这是刻意的，否则用户每次删段都会看到「顺序变了」。
    expect(diff.segments.reordered).toBe(false);
    expect(diff.duration.deltaMs).toBe(-30000);
  });

  it("重排两段：reordered 为真，且不误报成加减", () => {
    const left = buildCepSpec();
    const reorderedSegments = [left.segments[0], left.segments[2], left.segments[1]]
      .map((segment, index) => ({ ...segment, index }));
    const diff = diffSpecs(left, { ...left, segments: reorderedSegments });
    expect(diff.segments.reordered).toBe(true);
    expect(diff.segments.added).toEqual([]);
    expect(diff.segments.removed).toEqual([]);
    expect(diff.segments.changed).toEqual([]);
    expect(diff.duration.deltaMs).toBe(0);
  });

  it("只改出点：changed 指出 srcOutMs，时长随之变化", () => {
    const left = buildCepSpec();
    const right = withSegments(null, 2000);
    const diff = diffSpecs(left, right);
    expect(diff.segments.changed).toHaveLength(3);
    expect(diff.segments.changed.every((item) => item.fields.join(",") === "srcOutMs")).toBe(true);
    expect(diff.duration.deltaMs).toBe(-6000);
  });

  it("改静音与角色：字段逐个列出", () => {
    const left = buildCepSpec();
    const segments = left.segments.map((segment, index) => ({
      ...segment,
      audioMode: index === 1 ? ("mute" as const) : segment.audioMode,
      role: index === 2 ? ("outro" as const) : segment.role,
    }));
    const diff = diffSegmentLists(left.segments, segments);
    const fields = diff.changed.flatMap((item) => item.fields).sort();
    expect(fields).toEqual(["audioMode", "role"]);
  });
});

describe("计划对比（走库）", () => {
  function seedProject(id = "p1") {
    testState.db!.prepare(
      "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    ).run(id, "项目", `C:/tmp/${id}`, "2026-12-04T00:00:00.000Z", "2026-12-04T00:00:00.000Z");
    return id;
  }

  it("同项目 v1 vs v2：给出左右身份与差异", () => {
    const projectId = seedProject();
    const v1 = createEditPlan({ projectId, spec: buildCepSpec(), createdBy: "tester", now: "2026-12-04T01:00:00.000Z" });
    const v2 = createEditPlan({
      projectId,
      spec: withSegments(1),
      createdBy: "tester",
      supersedesPlanId: v1.id,
      now: "2026-12-04T01:01:00.000Z",
    });
    const diff = compareEditPlans({ leftPlanId: v1.id, rightPlanId: v2.id });
    expect(diff.left.planVersion).toBe(1);
    expect(diff.right.planVersion).toBe(2);
    expect(diff.segments.removed).toHaveLength(1);
    expect(diff.duration.deltaMs).toBe(-30000);
  });

  it("跨项目比较直接拒绝：这种「差异」没有业务含义", () => {
    const a = seedProject("p1");
    const b = seedProject("p2");
    const left = createEditPlan({ projectId: a, spec: buildCepSpec(), createdBy: "tester", now: "2026-12-04T01:00:00.000Z" });
    const right = createEditPlan({ projectId: b, spec: buildCepSpec(), createdBy: "tester", now: "2026-12-04T01:00:00.000Z" });
    expect(() => compareEditPlans({ leftPlanId: left.id, rightPlanId: right.id })).toThrow(/只能比较同一个项目内的版本/);
  });
});
