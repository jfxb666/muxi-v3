import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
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

import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan, type EditPlanView } from "../src/main/services/edit-plan-service";
import { startDelivery } from "../src/main/services/delivery-service";

let db: DatabaseSync;
let plan: EditPlanView;

const READY = { ready: true, checks: [{ id: "plan_state", status: "pass", message: "ok" }] };
const WARNED = {
  ready: true,
  checks: [
    { id: "plan_state", status: "pass", message: "ok" },
    { id: "disk_space", status: "warn", message: "剩余空间只有预估体积的 1.5 倍" },
  ],
};
const FAILED = {
  ready: false,
  checks: [{ id: "sources_present", status: "fail", message: "有素材不在原路径" }],
};

function jobCount(): number {
  return (db.prepare("SELECT COUNT(*) AS c FROM delivery_jobs").get() as { c: number }).c;
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("交付前预检闸门（SPEC-10 §25.17）", () => {
  it("预检通过时正常建任务", () => {
    const created = startDelivery({ editPlanId: plan.id, preflight: READY, targets: ["mp4"] });
    expect(created.jobs).toHaveLength(1);
    expect(jobCount()).toBe(1);
  });

  it("有 fail 时拒绝开始，且一行任务都不落库", () => {
    expect(() => startDelivery({ editPlanId: plan.id, preflight: FAILED, targets: ["mp4"] })).toThrow(DeliveryError);
    try {
      startDelivery({ editPlanId: plan.id, preflight: FAILED, targets: ["mp4"] });
    } catch (err) {
      const failure = err as DeliveryError;
      expect(failure.code).toBe("preflight_failed");
      expect(failure.retryable).toBe(false);
      expect((failure.details as { checks: unknown[] }).checks).toHaveLength(1);
    }
    expect(jobCount()).toBe(0);
  });

  it("有 warn 且未确认时要求二次确认", () => {
    try {
      startDelivery({ editPlanId: plan.id, preflight: WARNED, targets: ["mp4"] });
      throw new Error("should have thrown");
    } catch (err) {
      const failure = err as DeliveryError;
      expect(failure.code).toBe("preflight_needs_ack");
      expect((failure.details as { checks: unknown[] }).checks).toHaveLength(1);
    }
    expect(jobCount()).toBe(0);
  });

  it("用户确认提醒后放行，并在事件里留下确认痕迹", () => {
    const created = startDelivery({
      editPlanId: plan.id,
      preflight: WARNED,
      acknowledgeWarnings: true,
      targets: ["mp4"],
    });
    expect(created.jobs).toHaveLength(1);
    const payload = db
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'created'")
      .get(created.jobs[0].id) as { payload_json: string };
    expect(JSON.parse(payload.payload_json).acknowledgedWarnings).toBe(true);
  });

  it("不传预检快照时保持旧行为（内部调用/兼容路径）", () => {
    const created = startDelivery({ editPlanId: plan.id, targets: ["mp4"] });
    expect(created.jobs).toHaveLength(1);
  });
});

describe("预检闸门：内容层过期", () => {
  it("快照对应的 spec 与当前计划不一致时拒绝，并指出两边指纹", () => {
    expect(() =>
      startDelivery({
        editPlanId: plan.id,
        targets: ["mp4"],
        preflight: { ...READY, specSha256: "f".repeat(64) },
      }),
    ).toThrow(/另一个版本/);
    expect(jobCount()).toBe(0);
  });

  it("快照没有覆盖要交付的目标时拒绝，而不是放行", () => {
    let error: DeliveryError | null = null;
    try {
      startDelivery({
        editPlanId: plan.id,
        targets: ["mp4", "jianying"],
        preflight: { ...READY, specSha256: plan.specSha256, targets: ["mp4"] },
      });
    } catch (caught) {
      error = caught as DeliveryError;
    }
    expect(error?.code).toBe("preflight_stale");
    expect(String(error?.details?.missing)).toContain("jianying");
    expect(jobCount()).toBe(0);
  });

  it("快照与当前版本、目标都对得上时正常创建任务", () => {
    const result = startDelivery({
      editPlanId: plan.id,
      targets: ["mp4"],
      preflight: { ...READY, specSha256: plan.specSha256, targets: ["mp4"] },
    });
    expect(result.jobs).toHaveLength(1);
  });
});
