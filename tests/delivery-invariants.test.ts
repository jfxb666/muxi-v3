import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

import { DELIVERY_ERROR_CODES } from "../src/shared/schemas/delivery-ipc";
import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan } from "../src/main/services/edit-plan-service";
import { aggregateDelivery, startDelivery } from "../src/main/services/delivery-service";

let db: DatabaseSync;
let root: string;

/** 固定种子的线性同余，保证用例可复现；随机组合的价值在于覆盖人想不到的搭配。 */
function rng(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

const PLAN_STATUSES = ["validated", "locked", "draft", "rejected"] as const;
const TARGET_SETS: Array<Array<"mp4" | "jianying">> = [["mp4"], ["jianying"], ["mp4", "jianying"]];

type Preflight = Parameters<typeof startDelivery>[0]["preflight"];

function makePlan(status: string, spec: ReturnType<typeof buildCepSpec>): { planId: string; specSha256: string } {
  const plan = createEditPlan({ projectId: "p1", spec, createdBy: "test" });
  db.prepare("UPDATE edit_plans SET status = ? WHERE id = ?").run(status, plan.id);
  return { planId: plan.id, specSha256: plan.specSha256 };
}

function preflightVariants(sha: string): Array<{ name: string; value: Preflight }> {
  return [
    { name: "none", value: null },
    { name: "matched", value: { ready: true, specSha256: sha, targets: ["mp4", "jianying"], checks: [{ id: "plan_state", status: "pass", message: "ok" }] } },
    { name: "warn", value: { ready: true, specSha256: sha, targets: ["mp4", "jianying"], checks: [{ id: "disk_space", status: "warn", message: "1.5x" }] } },
    { name: "fail", value: { ready: false, specSha256: sha, targets: ["mp4", "jianying"], checks: [{ id: "sources_present", status: "fail", message: "missing" }] } },
    { name: "stale_sha", value: { ready: true, specSha256: "f".repeat(64), targets: ["mp4", "jianying"], checks: [{ id: "plan_state", status: "pass", message: "ok" }] } },
    { name: "missing_target", value: { ready: true, specSha256: sha, targets: ["mp4"], checks: [{ id: "plan_state", status: "pass", message: "ok" }] } },
  ];
}

function rows(planId: string) {
  return db
    .prepare("SELECT * FROM delivery_jobs WHERE edit_plan_id = ? ORDER BY created_at, rowid")
    .all(planId) as unknown as Array<{
    id: string;
    target: string;
    status: string;
    attempt: number;
    max_attempts: number;
    delivery_key: string;
    render_job_id: string | null;
    draft_export_id: string | null;
  }>;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxi-inv-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  testState.db = db;
  seedProject(db, root);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe("startDelivery 的组合不变量", () => {
  it("六十组随机组合下：要么成功、要么是已定义的错误码，且后台不残留矛盾状态", () => {
    const random = rng(20261204);
    const STATUSES = ["queued", "running", "verifying", "succeeded", "failed", "cancelled"];
    let succeeded = 0;
    let rejected = 0;
    const seenCodes = new Set<string>();

    for (let index = 0; index < 60; index += 1) {
      const status = PLAN_STATUSES[Math.floor(random() * PLAN_STATUSES.length)]!;
      const targets = TARGET_SETS[Math.floor(random() * TARGET_SETS.length)]!;
      const spec = buildCepSpec();
      const { planId, specSha256 } = makePlan(status, spec);
      const variants = preflightVariants(specSha256);
      const preflight = variants[Math.floor(random() * variants.length)]!.value;
      const acknowledgeWarnings = random() > 0.5;

      let failure: unknown = null;
      try {
        startDelivery({ editPlanId: planId, targets, preflight, acknowledgeWarnings });
        succeeded += 1;
      } catch (error) {
        failure = error;
      }

      if (failure) {
        rejected += 1;
        expect(failure).toBeInstanceOf(DeliveryError);
        const code = (failure as DeliveryError).code;
        expect(DELIVERY_ERROR_CODES).toContain(code);
        seenCodes.add(code);
      }

      const rowsOfPlan = rows(planId);
      for (const row of rowsOfPlan) {
        expect(STATUSES).toContain(row.status);
        expect(row.attempt).toBeLessThanOrEqual(row.max_attempts);
        expect(row.target === "mp4" ? row.draft_export_id : row.render_job_id).toBeNull();
      }

      if (failure === null) {
        // 成功创建时：每个请求的目标恰好一行，且没有计划外的目标
        expect(rowsOfPlan.map((row) => row.target).sort()).toEqual([...targets].sort());
        const keys = rowsOfPlan.map((row) => row.delivery_key);
        expect(new Set(keys).size).toBe(keys.length);
      } else {
        expect(rowsOfPlan).toHaveLength(0);
      }

      // 聚合结论必须能由行状态推出，不能凭空出现 succeeded
      const aggregate = aggregateDelivery(planId);
      if (rowsOfPlan.length === 0) {
        expect(aggregate.overall).toBe("not_started");
      } else {
        expect(aggregate.overall).not.toBe("not_started");
      }
    }

    // 组合确实覆盖了两条路径，不是全绿也不是全红
    expect(succeeded).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
    // 拒绝必须来自真实守卫，而不是某个统一兜底码
    expect(seenCodes.has("invalid_state")).toBe(true);
    expect([...seenCodes].some((code) => code.startsWith("preflight_"))).toBe(true);
  });

  it("重复调用是幂等的：同一计划同一目标不会长出第二行", () => {
    const spec = buildCepSpec();
    const { planId } = makePlan("validated", spec);
    const first = startDelivery({ editPlanId: planId, targets: ["mp4", "jianying"] });
    const second = startDelivery({ editPlanId: planId, targets: ["mp4", "jianying"] });
    expect(second.jobs.map((job) => job.id).sort()).toEqual(first.jobs.map((job) => job.id).sort());
    expect(rows(planId)).toHaveLength(2);
  });
});
