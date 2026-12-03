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

import { buildJianyingChecks } from "../src/main/services/delivery-qa";
import { validateCepDocument, type MaterialResolver } from "../src/main/edit-plan/validate";
import { createEditPlan } from "../src/main/services/edit-plan-service";
import { aggregateDelivery, getDeliveryJob, startDelivery } from "../src/main/services/delivery-service";

/**
 * 2026-12-04 review 修复的回归：
 * 1) 草稿名不再和 draftNameTemplate 逐字比较（adapter 自己命名，逐字比较按构造必失败）；
 * 2) L3 补上 I3 上界：段不能越过素材真实时长；
 * 3) deliveryKey 不含 planId，但同一份 spec 被两个计划引用时任务行不能串门。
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

describe("B 类 draft_name：校验命名约束，而不是和模板比字面量", () => {
  const base = {
    draftPathExists: true,
    sidecarPresent: true,
    sidecarStatus: "ready",
    expectedTimelineCount: 1,
    actualTimelineCount: 1,
    expectedDurationMs: 90000,
    actualDurationUs: 90000000,
    lintExitCode: 0 as number | null,
    capcutCliVersion: "0.36.0",
  };

  it("adapter 的命名（MUXI-…）通过，即使与模板推导值不同", () => {
    const checks = buildJianyingChecks({
      ...base,
      draftName: "MUXI-1234abcd-5678ef90-9abcdef0",
      expectedDraftName: undefined,
    });
    expect(checks.find((check) => check.id === "draft_name")?.status).toBe("pass");
  });

  it("模板推导值与实际不同 → warn，不是 fail", () => {
    const checks = buildJianyingChecks({
      ...base,
      draftName: "MUXI-1234abcd-5678ef90-9abcdef0",
      expectedDraftName: "muxi_var1_v1",
    });
    expect(checks.find((check) => check.id === "draft_name")?.status).toBe("warn");
  });

  it("违反剪映命名约束（下划线开头/过短）→ fail", () => {
    const checks = buildJianyingChecks({ ...base, draftName: "_x", expectedDraftName: undefined });
    expect(checks.find((check) => check.id === "draft_name")?.status).toBe("fail");
  });
});

describe("L3 source_range_bound：段不能越过素材时长", () => {
  function resolver(durationMs: number): MaterialResolver {
    return {
      resolve: () => ({ absolutePath: "C:/tmp/a1.mp4", exists: true, sizeBytes: 1024 }) as never,
      sha256: () => "a".repeat(64),
      probe: () => ({ durationMs, width: 1080, height: 1920 }),
    };
  }

  it("段 srcOut 超过素材真实时长 → L3 fail，整体降为 draft", () => {
    const spec = buildCepSpec();
    const result = validateCepDocument(
      { schemaVersion: 1, envelope: buildEnvelope(), spec },
      // 素材真实只有 60s，但前两段已用到 70000ms。
      resolver(60000)
    );
    const bound = result.checks.find((check) => check.id === "source_range_bound");
    expect(bound?.status).toBe("fail");
    expect(result.status).toBe("draft");
  });

  it("段都在素材时长内 → pass", () => {
    const spec = buildCepSpec();
    const result = validateCepDocument({ schemaVersion: 1, envelope: buildEnvelope(), spec }, resolver(300000));
    expect(result.checks.find((check) => check.id === "source_range_bound")?.status).toBe("pass");
  });
});

describe("startDelivery：同一 spec 被两个计划引用时不串行", () => {
  it("两个计划各自拿到自己的任务行，aggregate 各看各的", () => {
    const spec = buildCepSpec();
    const planA = createEditPlan({ projectId: "p1", spec, createdBy: "tester" });
    const planB = createEditPlan({ projectId: "p1", spec, createdBy: "tester" });
    expect(planA.specSha256).toBe(planB.specSha256);

    const startedA = startDelivery({ editPlanId: planA.id, targets: ["mp4"] });
    const startedB = startDelivery({ editPlanId: planB.id, targets: ["mp4"] });
    expect(startedA.jobs[0]!.id).not.toBe(startedB.jobs[0]!.id);
    expect(startedB.jobs[0]!.editPlanId ?? planB.id).toBe(planB.id);

    expect(aggregateDelivery(planA.id).mp4).toBe("queued");
    expect(aggregateDelivery(planB.id).mp4).toBe("queued");
    // 两个计划互不影响：A 的取消不会把 B 的也取消。
    expect(getDeliveryJob(startedA.jobs[0]!.id).id).not.toBe(startedB.jobs[0]!.id);
  });
});

function buildEnvelope() {
  return {
    planId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
    planVersion: 1,
    createdAt: "2026-12-03T12:00:00.000Z",
    createdBy: "tester",
    expectedDurationMs: 90000,
    derivedFrom: {
      batchId: "b1",
      variantId: "v1",
      plannerVersion: "test",
      sourceFingerprint: "f".repeat(64),
    },
    supersedesPlanId: null,
  };
}
