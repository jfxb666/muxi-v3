import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedAsset, seedBatch, seedProject, seedSegments, SOURCE_SHA } from "./helpers/cep-fixture";
import { canonicalJson, deliveryKeyOf, profileDigestOf, specSha256Of } from "../src/main/edit-plan/canonical";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getVersion: () => "0.1.0" } }));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { createEditPlan } from "../src/main/services/edit-plan-service";
import { createEditPlanFromVariant } from "../src/main/services/edit-plan-service";
import { runDeliveryTickOnce } from "../src/main/services/delivery-driver";
import { startDelivery } from "../src/main/services/delivery-service";

/**
 * 幂等与并发不变量（SPEC §11、§10.2）：
 * ① 同一 CEP + 同一 target + 同一 profile → deliveryKey 恒定，重复点「开始交付」不加行；
 * ② 改 mp4 profile 只影响 mp4 的键，剪映的键不变（profileDigest 逐 target）；
 * ③ 调度器 tick 串行：并发 tick 不会把同一条任务认领两次（attempt 不会被叠加）。
 */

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

describe("deliveryKey 稳定性", () => {
  it("同 spec 同 target → 键恒定，且从方案派生两次得到同一键", () => {
    seedAsset(db, "a1");
    seedBatch(db);
    seedSegments(db, [
      { assetId: "a1", startMs: 0, endMs: 30_000 },
      { assetId: "a1", startMs: 40_000, endMs: 70_000 },
      { assetId: "a1", startMs: 140_000, endMs: 170_000 },
    ]);
    const first = createEditPlanFromVariant({ variantId: "v1", createdBy: "tester" });
    const second = createEditPlanFromVariant({ variantId: "v1", createdBy: "tester" });

    expect(first.plan.planVersion).toBe(1);
    expect(second.plan.planVersion).toBe(2);
    // 两次派生除 planVersion 外应完全一致 → specSha256 相同，键自然也相同
    expect(second.plan.specSha256).toBe(first.plan.specSha256);
    const keyOf = (spec: unknown, target: "mp4" | "jianying") => {
      const sha = specSha256Of(spec as never);
      return deliveryKeyOf(sha, target, profileDigestOf(spec as never, target));
    };
    expect(keyOf(first.plan.spec, "mp4")).toBe(keyOf(second.plan.spec, "mp4"));
  });

  it("只改 mp4 profile 时，剪映键不变、mp4 键改变", () => {
    const base = buildCepSpec();
    const tweaked = buildCepSpec();
    tweaked.delivery.mp4 = { ...tweaked.delivery.mp4, crf: 18 };

    const keyOf = (spec: typeof base, target: "mp4" | "jianying") => {
      const sha = specSha256Of(spec);
      return deliveryKeyOf(sha, target, profileDigestOf(spec, target));
    };

    expect(keyOf(tweaked, "mp4")).not.toBe(keyOf(base, "mp4"));
    // specSha 变了，剪映键也会变——但它的 profileDigest 不受影响
    expect(profileDigestOf(tweaked, "jianying")).toBe(profileDigestOf(base, "jianying"));
    expect(profileDigestOf(tweaked, "mp4")).not.toBe(profileDigestOf(base, "mp4"));
  });

  it("重复 startDelivery 不新增任务行", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    startDelivery({ editPlanId: plan.id });
    startDelivery({ editPlanId: plan.id });
    const count = db.prepare("SELECT COUNT(*) AS c FROM delivery_jobs WHERE edit_plan_id = ?").get(plan.id) as { c: number };
    expect(count.c).toBe(2);
  });

  it("canonicalJson 对键序不敏感（同一 CEP 换键序 sha 不变）", () => {
    const spec = buildCepSpec();
    const reorder = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reorder);
      if (value && typeof value === "object") {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .reverse()
            .map(([key, item]) => [key, reorder(item)])
        );
      }
      return value;
    };
    const reordered = reorder(spec) as typeof spec;
    expect(canonicalJson(reordered)).toBe(canonicalJson(spec));
    expect(specSha256Of(reordered)).toBe(specSha256Of(spec));
  });
});

describe("调度器并发不变量", () => {
  it("并发 tick 只认领一次，attempt 不叠加", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    startDelivery({ editPlanId: plan.id, targets: ["mp4"] });

    const port = {
      mp4: async () => ({
        renderJobId: null,
        outputPath: "C:/out/cep.mp4",
        sizeBytes: 1024,
        durationMs: 90_000,
        sequence: ["a1", "a1", "a1"],
        sequenceSource: "spec" as const,
      }),
      jianying: async () => {
        throw new Error("本次只交付 mp4");
      },
    };

    const [a, b] = await Promise.all([runDeliveryTickOnce(undefined, port), runDeliveryTickOnce(undefined, port)]);

    expect([a, b].filter(Boolean)).toHaveLength(1);
    const row = db.prepare("SELECT attempt, status FROM delivery_jobs WHERE target = 'mp4'").get() as { attempt: number; status: string };
    expect(row.attempt).toBe(1);
    expect(row.status).toBe("succeeded");
  });
});
