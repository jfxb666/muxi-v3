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

import { registerEditPlanAndDeliveryIpc } from "../src/main/ipc/register-delivery-ipc";
import { MAX_SPEC_BYTES } from "../src/main/edit-plan/schemas";

/**
 * SPEC-10 §15：12 个契约 channel 的接线回归。
 *
 * 这里不测业务语义（那在 edit-plan-service / delivery-service 的用例里），
 * 只保证：channel 名不漂、入参错误报 `invalid_input` 而不是 `internal_error`、
 * 512KiB 在边界就被挡住、查不到的资源给 `plan_not_found`。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const UNKNOWN_PLAN = "plan_00000000000000000000000000";

type Handler = (event: unknown, raw: unknown) => unknown;

let db: DatabaseSync;
let handlers: Map<string, Handler>;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  testState.db = db;
  handlers = new Map();
  registerEditPlanAndDeliveryIpc(((channel: string, handler: Handler) => {
    handlers.set(channel, handler);
  }) as never);
});

afterEach(() => {
  db.close();
  testState.db = null;
});

function call(channel: string, payload: unknown): Record<string, unknown> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`channel 未注册：${channel}`);
  return handler({}, payload) as Record<string, unknown>;
}

describe("channel 面", () => {
  it("注册 31 个契约 channel + 1 个宿主扩展", () => {
    expect([...handlers.keys()].sort()).toEqual(
      [
        "muxi:delivery:aggregate",
        "muxi:delivery:audit",
        "muxi:delivery:startMany",
        "muxi:delivery:baseline",
        "muxi:delivery:stats",
        "muxi:delivery:health",
        "muxi:delivery:overview",
        "muxi:delivery:reclaimables",
        "muxi:delivery:reclaim",
        "muxi:delivery:reclaimHistory",
        "muxi:delivery:diskUsage",
        "muxi:delivery:planHistory",
        "muxi:delivery:chainHistory",
        "muxi:delivery:draftFootprint",
        "muxi:delivery:exportBatchDraft",
        "muxi:delivery:cancel",
        "muxi:delivery:diagnose",
        "muxi:delivery:executeNext",
        "muxi:delivery:get",
        "muxi:delivery:exportDiagnostics",
        "muxi:delivery:list",
        "muxi:delivery:retry",
        "muxi:delivery:retryFailed",
        "muxi:delivery:preflight",
        "muxi:delivery:start",
        "muxi:editPlans:create",
        "muxi:editPlans:createFromBatch",
        "muxi:editPlans:chain",
        "muxi:editPlans:createFromVariant",
        "muxi:editPlans:diff",
        "muxi:editPlans:get",
        "muxi:editPlans:list",
        "muxi:editPlans:lock",
        "muxi:editPlans:regenerate",
        "muxi:editPlans:revise",
        "muxi:editPlans:snap",
        "muxi:editPlans:supersede",
        "muxi:editPlans:validate",
      ].sort()
    );
  });
});

describe("入参错误：invalid_input 而不是 internal_error", () => {
  it("projectId 不是 uuid → invalid_input，且 details 指明字段", () => {
    const result = call("muxi:editPlans:create", { projectId: "p1", spec: {}, createdBy: "t" });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("invalid_input");
    const issues = (result.details as { issues?: Array<{ path: string }> }).issues ?? [];
    expect(issues.some((issue) => issue.path === "projectId")).toBe(true);
  });

  it("空载荷的 get → invalid_input", () => {
    expect(call("muxi:editPlans:get", {})).toMatchObject({ ok: false, code: "invalid_input" });
  });
});

describe("边界与资源不存在", () => {
  it("超过 512KiB 的 spec 在 IPC 边界被拒（spec_invalid）", () => {
    const huge = { blob: "x".repeat(MAX_SPEC_BYTES + 1024) };
    const result = call("muxi:editPlans:create", {
      projectId: PROJECT_ID,
      spec: huge,
      createdBy: "tester",
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("spec_invalid");
  });

  it("查不存在的计划 → plan_not_found", () => {
    expect(call("muxi:editPlans:get", { editPlanId: UNKNOWN_PLAN })).toMatchObject({
      ok: false,
      code: "plan_not_found",
    });
  });

  it("对不存在的计划开始交付 → plan_not_found", async () => {
    await expect(call("muxi:delivery:start", { editPlanId: UNKNOWN_PLAN })).resolves.toMatchObject({
      ok: false,
      code: "plan_not_found",
    });
  });

  it("合法 spec 能创建计划，并通过 get 读回同一份 sha", () => {
    const created = call("muxi:editPlans:create", {
      projectId: PROJECT_ID,
      spec: buildCepSpec(),
      createdBy: "tester",
    });
    expect(created.ok).toBe(true);
    const plan = created.data as { id: string; specSha256: string; status: string };
    expect(plan.status).toBe("validated");

    const fetched = call("muxi:editPlans:get", { editPlanId: plan.id });
    expect(fetched.ok).toBe(true);
    expect((fetched.data as { specSha256: string }).specSha256).toBe(plan.specSha256);
  });
});

describe("入参契约由 zod 在边界执行", () => {
  it("枚举值写错时报 invalid_input 并指到具体字段，而不是 internal_error", async () => {
    const result = (await call("muxi:delivery:start", { editPlanId: UNKNOWN_PLAN, mode: "resume" })) as Record<string, unknown>;
    expect(result.ok).toBe(false);
    expect(result.code).toBe("invalid_input");
    expect(JSON.stringify(result.details)).toContain("mode");
  });

  it("targets 里出现未知目标同样被拦下", async () => {
    const result = (await call("muxi:delivery:start", { editPlanId: UNKNOWN_PLAN, targets: ["dvd"] })) as Record<string, unknown>;
    expect(result.ok).toBe(false);
    expect(result.code).toBe("invalid_input");
    expect(JSON.stringify(result.details)).toContain("targets");
  });

  it("缺少必填字段时错误里带出该字段名，界面据此能指到输入框", () => {
    const result = call("muxi:editPlans:createFromVariant", { createdBy: "test" });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("invalid_input");
    expect(JSON.stringify(result.details)).toContain("variantId");
  });

  it("delivery:list 的 statuses 只接受已知状态", () => {
    const result = call("muxi:delivery:list", { projectId: PROJECT_ID, statuses: ["paused"] });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("invalid_input");
  });
});
