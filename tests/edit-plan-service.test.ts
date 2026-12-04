import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { DeliveryError } from "../src/main/edit-plan/errors";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import {
  createEditPlan,
  getEditPlan,
  listEditPlans,
  lockEditPlan,
  supersedeEditPlan,
  validateEditPlan,
} from "../src/main/services/edit-plan-service";

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
});

function specRowCount(): number {
  return (db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number }).c;
}

describe("CEP 落库与版本管理（SPEC-10 §8）", () => {
  it("首次创建：版本 1、状态 validated、spec 与 envelope 都有哈希", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    expect(plan.planVersion).toBe(1);
    expect(plan.status).toBe("validated");
    expect(plan.specSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.expectedDurationMs).toBe(90000);
    expect(plan.envelope.planVersion).toBe(1);
  });

  it("同一 variant 连续创建版本号 max+1 单调递增", () => {
    createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const second = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const third = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    expect([second.planVersion, third.planVersion]).toEqual([2, 3]);
  });

  it("L1 结构错误直接抛出且不落库", () => {
    expect(() => createEditPlan({ projectId: "p1", spec: { segments: [] }, createdBy: "tester" })).toThrow(DeliveryError);
    expect(specRowCount()).toBe(0);
  });

  it("L2 语义错误落库为 rejected，且不能被锁定", () => {
    const spec = buildCepSpec();
    (spec.segments[1] as { index: number }).index = 9;
    const plan = createEditPlan({ projectId: "p1", spec, createdBy: "tester" });
    expect(plan.status).toBe("rejected");
    expect(plan.checks.some((check) => check.status === "fail")).toBe(true);
    expect(() => lockEditPlan({ editPlanId: plan.id })).toThrow(DeliveryError);
  });

  it("L3 素材缺失时落 draft 而不是直接拒绝", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const validated = await validateEditPlan({
      editPlanId: plan.id,
      resolver: { resolve: () => null, sha256: () => null, probe: () => null },
    });
    expect(validated.status).toBe("draft");
  });

  it("校验过程中计划被取代：不把结果写回，如实报错", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    // 借 resolver 的调用点在「读状态」与「写回」之间插一手，正是竞态所在的位置。
    const resolver = {
      resolve: (relPath: string) => ({ relPath, absolutePath: "media/a1.mp4", sizeBytes: 1024 }),
      sha256: () => {
        db.prepare("UPDATE edit_plans SET status = 'superseded' WHERE id = ?").run(plan.id);
        return "a".repeat(64);
      },
      probe: () => ({ durationMs: 90000, width: 1080, height: 1920 }),
    };

    // 创建时已经写过一份「语义校验」结果，所以这里比的是「写回没发生」：
    const before = db.prepare("SELECT validation_json, validated_at FROM edit_plans WHERE id = ?").get(plan.id) as {
      validation_json: string;
      validated_at: string | null;
    };

    await expect(validateEditPlan({ editPlanId: plan.id, resolver })).rejects.toMatchObject({
      code: "invalid_state",
    });
    expect(getEditPlan(plan.id).status).toBe("superseded");

    const after = db.prepare("SELECT validation_json, validated_at FROM edit_plans WHERE id = ?").get(plan.id) as {
      validation_json: string;
      validated_at: string | null;
    };
    // 内容与时间戳都没有被这次失败的校验改写。
    expect(after.validation_json).toBe(before.validation_json);
    expect(after.validated_at).toBe(before.validated_at);
  });

  it("已锁定的基线可以被新版本取代，但旧版内容一个字节都不改", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const locked = lockEditPlan({ editPlanId: plan.id });
    expect(locked.status).toBe("locked");
    expect(locked.lockedAt).not.toBeNull();

    const next = supersedeEditPlan({ editPlanId: plan.id, spec: buildCepSpec(), createdBy: "tester" });
    expect(next.planVersion).toBe(2);

    const previous = getEditPlan(plan.id);
    expect(previous.status).toBe("superseded");
    // 审计要素保留：锁定时间与内容哈希都还在，能证明「当时批准的是这一版」。
    expect(previous.lockedAt).toBe(locked.lockedAt);
    expect(previous.specSha256).toBe(locked.specSha256);
  });

  it("取代：新行 supersedesPlanId 指向旧行，旧行转 superseded", () => {
    const first = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const next = supersedeEditPlan({ editPlanId: first.id, spec: buildCepSpec(), createdBy: "tester" });
    expect(next.supersedesPlanId).toBe(first.id);
    expect(next.planVersion).toBe(2);
    expect(getEditPlan(first.id).status).toBe("superseded");
  });

  it("list 按项目/方案过滤，并给出总数用于分页", () => {
    for (let index = 0; index < 3; index += 1) {
      createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    }
    const firstPage = listEditPlans({ projectId: "p1", limit: 2 });
    expect(firstPage.total).toBe(3);
    expect(firstPage.plans).toHaveLength(2);

    const secondPage = listEditPlans({ projectId: "p1", limit: 2, offset: 2 });
    expect(secondPage.total).toBe(3);
    expect(secondPage.plans).toHaveLength(1);
    // 两页不重叠：offset 真的往下走了。
    const seen = new Set(firstPage.plans.map((item) => item.id));
    expect(secondPage.plans.every((item) => !seen.has(item.id))).toBe(true);

    expect(listEditPlans({ projectId: "p1", variantId: "missing" })).toEqual({ plans: [], total: 0 });
  });
});
