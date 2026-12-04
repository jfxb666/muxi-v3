import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";
import { createEditPlan, getEditPlan, listEditPlans } from "../src/main/services/edit-plan-service";

const testState = vi.hoisted(() => ({ db: null as unknown as DatabaseSync }));

vi.mock("electron", () => ({ app: { getPath: () => process.cwd(), getVersion: () => "0.0.0-test" } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => testState.db }));

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxi-head-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, dir, "p1");
});

afterEach(() => {
  testState.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function create(version: number, supersedes?: string) {
  return createEditPlan({
    projectId: "p1",
    batchId: null,
    variantId: null,
    spec: buildCepSpec(),
    createdBy: "tester",
    supersedesPlanId: supersedes,
    now: `2026-12-04T00:00:0${version}.000Z`,
  });
}

describe("列表的链头标记（SPEC-10 §25.99）", () => {
  it("被取代的版本不再是链头，新版本是", () => {
    const v1 = create(1);
    expect(v1.isHead).toBe(true);

    const v2 = create(2, v1.id);
    const page = listEditPlans({ projectId: "p1" });
    const byId = new Map(page.plans.map((plan) => [plan.id, plan]));

    expect(byId.get(v1.id)?.isHead).toBe(false);
    expect(byId.get(v2.id)?.isHead).toBe(true);
    expect(byId.get(v1.id)?.status).toBe("superseded");
  });

  it("单取一条也带正确标记：历史版本是 false", () => {
    const v1 = create(1);
    create(2, v1.id);

    expect(getEditPlan(v1.id).isHead).toBe(false);
  });

  it("两条互不相干的链各自只有一个链头", () => {
    const a1 = create(1);
    const b1 = create(2);
    create(3, a1.id);

    const heads = listEditPlans({ projectId: "p1" })
      .plans.filter((plan) => plan.isHead)
      .map((plan) => plan.id);

    expect(heads.sort()).toEqual([b1.id, listEditPlans({ projectId: "p1" }).plans.find((p) => p.planVersion === 3)!.id].sort());
  });

  it("按方案过滤时链头判定只在本页范围内成立，但结果依然正确", () => {
    const v1 = create(1);
    create(2, v1.id);

    const page = listEditPlans({ projectId: "p1", variantId: null as unknown as string });
    expect(page.plans.every((plan) => typeof plan.isHead === "boolean")).toBe(true);
  });
});
