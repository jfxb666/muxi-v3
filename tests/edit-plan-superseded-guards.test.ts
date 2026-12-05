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

import {
  createEditPlan,
  getEditPlan,
  listEditPlans,
  lockEditPlan,
  regenerateEditPlanFromPlan,
  reviseEditPlan,
  validateEditPlan,
} from "../src/main/services/edit-plan-service";
import { startDelivery } from "../src/main/services/delivery-service";
import type { MaterialResolver } from "../src/main/edit-plan/validate";

/**
 * 被取代的版本只能看（SPEC-10 §26.12）。
 *
 * 这一条是被怀疑出来的缺陷：一个 `superseded` 的 CEP，如果「校验 / 锁定 / 改版 /
 * 从方案重生成 / 开始交付」里任何一条还能往下走，用户就会拿到一份**指向旧内容**
 * 的新交付，而新版唯一的承诺是「交付的就是你看的那一版」。
 *
 * 读完代码后发现五条入口全都已经拦住了，所以这个文件不是修 bug，是把「已经对的
 * 事」钉住：任何一条防线被后来的重构拆掉，这里会红。
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const VARIANT_ID = "33333333-3333-4333-8333-333333333333";

let db: DatabaseSync;

/** 只用来证明「被取代的计划根本走不到素材校验」——真被调用就算泄漏。 */
const explodingResolver: MaterialResolver = {
  resolve: () => {
    throw new Error("resolver 不应该被调用");
  },
  sha256: () => {
    throw new Error("resolver 不应该被调用");
  },
  probe: () => {
    throw new Error("resolver 不应该被调用");
  },
};

function seedBatchAndVariant(): void {
  db.prepare(
    `INSERT INTO batches (id, project_id, name, target_count, duration_min_sec, duration_max_sec)
     VALUES (?, ?, '测试批次', 10, 30, 180)`
  ).run(BATCH_ID, PROJECT_ID);
  db.prepare(`INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, 'auto', ?)`).run(
    VARIANT_ID,
    BATCH_ID,
    "第一组 A"
  );
}

function createPlan(): string {
  const plan = createEditPlan({
    projectId: PROJECT_ID,
    batchId: BATCH_ID,
    variantId: VARIANT_ID,
    spec: buildCepSpec(),
    createdBy: "test",
  });
  return plan.id;
}

/** 把计划推成 superseded：真实链路里是新版本创建时顺带做的，这里直接改状态。 */
function markSuperseded(planId: string): void {
  db.prepare("UPDATE edit_plans SET status = 'superseded' WHERE id = ?").run(planId);
}

function planCount(): number {
  const row = db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number };
  return row.c;
}

beforeEach(() => {
  testState.db = new DatabaseSync(":memory:");
  db = testState.db;
  runMigrations(db);
  seedProject(db, "C:/tmp/p1", PROJECT_ID);
  seedBatchAndVariant();
});

afterEach(() => {
  db.close();
  testState.db = null;
});

describe("被取代的版本只能看", () => {
  it("校验被拒，且解析器一次都没有被调用", async () => {
    const planId = createPlan();
    markSuperseded(planId);

    await expect(validateEditPlan({ editPlanId: planId, resolver: explodingResolver })).rejects.toThrow(/已被取代/);
    expect(getEditPlan(planId).status).toBe("superseded");
  });

  it("锁定被拒", () => {
    const planId = createPlan();
    markSuperseded(planId);

    expect(() => lockEditPlan({ editPlanId: planId })).toThrow(/已被取代/);
    expect(getEditPlan(planId).lockedAt).toBeNull();
  });

  it("改版被拒，并提示基于最新版本", () => {
    const planId = createPlan();
    markSuperseded(planId);

    expect(() =>
      reviseEditPlan({
        editPlanId: planId,
        segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 30_000 }],
        createdBy: "test",
      })
    ).toThrow(/最新版本/);
  });

  it("从方案重生成被拒", () => {
    const planId = createPlan();
    markSuperseded(planId);

    expect(() => regenerateEditPlanFromPlan({ editPlanId: planId, createdBy: "test" })).toThrow(/链尾版本/);
  });

  it("开始交付被拒：交付计划状态不允许", () => {
    const planId = createPlan();
    markSuperseded(planId);

    expect(() => startDelivery({ editPlanId: planId })).toThrow(/superseded|不可开始交付/);
  });

  it("五次尝试之后，库里仍然只有那张旧计划，也没有多出交付任务", async () => {
    const planId = createPlan();
    markSuperseded(planId);
    const before = planCount();

    const attempts: Array<() => unknown> = [
      () => validateEditPlan({ editPlanId: planId, resolver: explodingResolver }),
      () => lockEditPlan({ editPlanId: planId }),
      () =>
        reviseEditPlan({
          editPlanId: planId,
          segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 30_000 }],
          createdBy: "test",
        }),
      () => regenerateEditPlanFromPlan({ editPlanId: planId, createdBy: "test" }),
      () => startDelivery({ editPlanId: planId }),
    ];
    for (const attempt of attempts) await expect(Promise.resolve().then(attempt)).rejects.toThrow();

    expect(planCount()).toBe(before);
    const jobs = db.prepare("SELECT COUNT(*) AS c FROM delivery_jobs").get() as { c: number };
    expect(jobs.c).toBe(0);
    const listed = listEditPlans({ projectId: PROJECT_ID }).plans;
    expect(listed.map((row) => row.id)).toEqual([planId]);
    expect(listed[0].status).toBe("superseded");
  });
});

describe("取代发生在保存时，不是交付时（§26.88）", () => {
  it("改版一成功，旧版本立刻是 superseded，无需任何交付动作", () => {
    const base = createEditPlan({
      projectId: PROJECT_ID,
      batchId: BATCH_ID,
      createdBy: "tester",
      spec: buildCepSpec(),
    });
    expect(base.status).toBe("validated");
    const next = reviseEditPlan({
      editPlanId: base.id,
      createdBy: "tester",
      segments: [{ assetId: "a1", srcInMs: 0, srcOutMs: 1500 }],
    });
    // 旧版本在「保存」这一步就已经被标成取代：不需要任何交付动作。
    expect(getEditPlan(base.id).status).toBe("superseded");
    // 新版本身是否通过校验取决于时长窗口，与被取代这件事无关。
    expect(["validated", "rejected"]).toContain(next.status);
  });
});
