import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan } from "../src/main/services/edit-plan-service";
import { startDelivery } from "../src/main/services/delivery-service";
import { deliveryChainHistory } from "../src/main/services/delivery-chain";

/**
 * 「这个方案交出去过几次」是版本链的问题，不是单版计数的问题（§25.142）。
 */

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  db.prepare(
    "INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec) VALUES ('b1', 'p1', 'B', 1, 0, 600)",
  ).run();
  db.prepare(
    "INSERT INTO variants (id, batch_id, strategy_type, title, status) VALUES ('v1', 'b1', 'hook_first', '变体', 'planned')",
  ).run();
});

afterEach(() => {
  db.close();
  testState.db = null;
});

function plan(versionLabel: string) {
  return createEditPlan({ projectId: "p1", batchId: "b1", variantId: "v1", spec: buildCepSpec(), createdBy: versionLabel });
}

describe("方案级交付史", () => {
  it("跨版本串起来：v1 的失败不会因为 v2 成功而消失", () => {
    const v1 = plan("v1");
    startDelivery({ editPlanId: v1.id, targets: ["mp4"] });
    const v2 = plan("v2");
    startDelivery({ editPlanId: v2.id, targets: ["mp4"] });

    const history = deliveryChainHistory({ editPlanId: v2.id });
    expect(history.versions).toEqual([1, 2]);
    expect(history.entries).toHaveLength(2);
    expect(history.entries[0].planVersion).toBe(2);
  });

  it("同一版本两条目标都在，按写入顺序倒序给出", () => {
    const v1 = plan("v1");
    startDelivery({ editPlanId: v1.id, targets: ["mp4", "jianying"] });
    const entries = deliveryChainHistory({ editPlanId: v1.id }).entries;
    expect(entries.map((entry) => entry.target)).toEqual(["jianying", "mp4"]);
    expect(new Set(entries.map((entry) => entry.planVersion))).toEqual(new Set([1]));
  });

  it("没有 variant 的计划只回它自己，不牵连同批次的其它计划", () => {
    const loose = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "loose" });
    startDelivery({ editPlanId: loose.id, targets: ["mp4"] });
    const history = deliveryChainHistory({ editPlanId: loose.id });
    expect(history.variantId).toBeNull();
    expect(history.entries).toHaveLength(1);
  });

  it("limit 生效，且不影响 versions 的完整性判定范围（versions 取自返回页）", () => {
    const v1 = plan("v1");
    startDelivery({ editPlanId: v1.id, targets: ["mp4"] });
    const v2 = plan("v2");
    startDelivery({ editPlanId: v2.id, targets: ["mp4"] });
    const history = deliveryChainHistory({ editPlanId: v2.id, limit: 1 });
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0].planVersion).toBe(2);
  });

  it("没有任何交付任务时返回空列表，而不是抛错", () => {
    const v1 = plan("v1");
    expect(deliveryChainHistory({ editPlanId: v1.id })).toEqual({
      variantId: "v1",
      versions: [],
      entries: [],
    });
  });
});
