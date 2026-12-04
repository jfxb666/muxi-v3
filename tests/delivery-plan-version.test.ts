import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";
import { createEditPlan } from "../src/main/services/edit-plan-service";
import { listDeliveryJobs, startDelivery } from "../src/main/services/delivery-service";

const testState = vi.hoisted(() => ({ db: null as unknown as DatabaseSync }));

vi.mock("electron", () => ({ app: { getPath: () => process.cwd(), getVersion: () => "0.0.0-test" } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => testState.db }));

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxi-jobver-"));
  const db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, dir, "p1");
});

afterEach(() => {
  testState.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function plan(version: number, supersedes?: string) {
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

function jobOf(editPlanId: string) {
  startDelivery({ editPlanId, targets: ["mp4"], now: "2026-12-04T00:00:09.000Z" });
  const [job] = listDeliveryJobs({ projectId: "p1" });
  if (!job) throw new Error("没有创建交付任务");
  return job;
}

describe("交付任务带着计划的版本（SPEC-10 §25.101）", () => {
  it("任务行给出它属于哪一版，且当前版本标为链头", () => {
    const v3 = plan(1);
    const job = jobOf(v3.id);

    expect(job.planVersion).toBe(1);
    expect(job.planIsHead).toBe(true);
  });

  it("计划被取代后，旧版任务仍记得版本号，但不再是链头", () => {
    const v1 = plan(1);
    const job = jobOf(v1.id);
    plan(2, v1.id);

    const [after] = listDeliveryJobs({ projectId: "p1" });
    expect(after?.id).toBe(job.id);
    expect(after?.planVersion).toBe(1);
    expect(after?.planIsHead).toBe(false);
  });

  it("两个版本的任务各自带自己的版本号，不会串", () => {
    const v1 = plan(1);
    jobOf(v1.id);
    const v2 = plan(2, v1.id);
    jobOf(v2.id);

    const rows = listDeliveryJobs({ projectId: "p1" });
    const byPlan = new Map(rows.map((row) => [row.editPlanId, row]));
    expect(byPlan.get(v1.id)?.planVersion).toBe(1);
    expect(byPlan.get(v2.id)?.planVersion).toBe(2);
    expect(byPlan.get(v1.id)?.planIsHead).toBe(false);
    expect(byPlan.get(v2.id)?.planIsHead).toBe(true);
  });
});
