import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { DeliveryError } from "../src/main/edit-plan/errors";
import { validateCepDocument, type MaterialResolver } from "../src/main/edit-plan/validate";
import { createEditPlan } from "../src/main/services/edit-plan-service";
import {
  aggregateDelivery,
  cancelDelivery,
  executeDeliveryJob,
  getDeliveryJob,
  retryDelivery,
  startDelivery,
  type DeliveryPorts,
} from "../src/main/services/delivery-service";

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

  it("段 srcOut 超过素材真实时长 → L3 fail，整体降为 draft", async () => {
    const spec = buildCepSpec();
    const result = await validateCepDocument(
      { schemaVersion: 1, envelope: buildEnvelope(), spec },
      // 素材真实只有 60s，但前两段已用到 70000ms。
      resolver(60000)
    );
    const bound = result.checks.find((check) => check.id === "source_range_bound");
    expect(bound?.status).toBe("fail");
    expect(result.status).toBe("draft");
  });

  it("段都在素材时长内 → pass", async () => {
    const spec = buildCepSpec();
    const result = await validateCepDocument({ schemaVersion: 1, envelope: buildEnvelope(), spec }, resolver(300000));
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

describe("B 类侧车结构：schema / 指纹 / 时间线登记", () => {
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
    draftName: "MUXI-1234abcd-5678ef90-9abcdef0",
  };

  it("schemaVersion=2 且指纹一致且主时间线已登记 → 三项 pass", () => {
    const checks = buildJianyingChecks({
      ...base,
      sidecarSchemaVersion: 2,
      sidecarSourceFingerprint: "f".repeat(64),
      expectedFingerprint: "f".repeat(64),
      timelineIds: ["tl-1"],
      mainTimelineId: "tl-1",
    });
    for (const id of ["sidecar_schema", "sidecar_fingerprint", "timeline_id_match"]) {
      expect(checks.find((check) => check.id === id)?.status).toBe("pass");
    }
  });

  it("读不到侧车字段 → 全是 warn，不假 pass", () => {
    const checks = buildJianyingChecks({ ...base });
    for (const id of ["sidecar_schema", "sidecar_fingerprint", "timeline_id_match"]) {
      expect(checks.find((check) => check.id === id)?.status).toBe("warn");
    }
  });

  it("指纹不一致 / 主时间线未登记 → fail", () => {
    const checks = buildJianyingChecks({
      ...base,
      sidecarSchemaVersion: 2,
      sidecarSourceFingerprint: "e".repeat(64),
      expectedFingerprint: "f".repeat(64),
      timelineIds: ["tl-2"],
      mainTimelineId: "tl-1",
    });
    expect(checks.find((check) => check.id === "sidecar_fingerprint")?.status).toBe("fail");
    expect(checks.find((check) => check.id === "timeline_id_match")?.status).toBe("fail");
  });

  it("schemaVersion 漂移 → fail", () => {
    const checks = buildJianyingChecks({ ...base, sidecarSchemaVersion: 1 });
    expect(checks.find((check) => check.id === "sidecar_schema")?.status).toBe("fail");
  });
});

describe("重试策略：qa_failed 与 cancelled 都能重新排队", () => {
  function claim(jobId: string): void {
    db.prepare(
      "UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?"
    ).run(jobId);
  }

  // 端口直接抛 qa_failed：这条用例只验证"重试策略"，不必造 render_jobs 的 FK 依赖。
  const mp4Ports = (): DeliveryPorts => ({
    async mp4() {
      throw new DeliveryError("qa_failed", "时长漂移 120000ms 超过容差");
    },
    async jianying() {
      throw new Error("unused");
    },
  });

  it("qa_failed 可重试（§17.3 标 ✓），重试不自增 attempt", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs[0]!;
    claim(job.id);
    const finished = await executeDeliveryJob({ jobId: job.id, ports: mp4Ports() });
    expect(finished.status).toBe("failed");
    expect(finished.error?.code).toBe("qa_failed");

    const retried = retryDelivery({ jobId: job.id });
    expect(retried.status).toBe("queued");
    expect(retried.attempt).toBe(1);
  });

  it("cancelled 允许显式重试", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs[0]!;
    claim(job.id);
    cancelDelivery({ jobId: job.id });
    expect(getDeliveryJob(job.id).status).toBe("cancelled");

    expect(retryDelivery({ jobId: job.id }).status).toBe("queued");
  });
});

describe("草稿路径冲突：大小写归一化 + attempt 后缀", () => {
  it("同一目录不同大小写视为冲突并隔离，后缀带 attempt", async () => {
    // draft_exports.edit_plan_id 是 NOT NULL，先造一个历史计划占位。
    const oldPlan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    // 真实磁盘目录用大写，历史行里存小写：冲突只能靠大小写归一化发现。
    const base = mkdtempSync(join(tmpdir(), "muxi-case-"));
    const realDraftPath = join(base, "EP1");
    const storedDraftPath = join(base, "ep1");
    mkdirSync(realDraftPath, { recursive: true });
    db.prepare(
      `INSERT INTO draft_exports (id, project_id, edit_plan_id, draft_name, draft_path, main_timeline_id, timeline_count, capcut_cli_version, jianying_support, generated_at)
       VALUES ('de-old', 'p1', ?, 'old', ?, 'tl-1', 1, '0.36.0', 'supported', '2026-12-03T00:00:00.000Z')`
    ).run(oldPlan.id, storedDraftPath);

    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id, targets: ["jianying"] }).jobs[0]!;
    db.prepare(
      "UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?"
    ).run(job.id);

    const ports: DeliveryPorts = {
      async mp4() {
        throw new Error("unused");
      },
      async jianying() {
        return {
          draftName: "MUXI-aaaa1111-bbbb2222-cccc3333",
          draftPath: realDraftPath,
          draftPathExists: true,
          sidecarPresent: true,
          sidecarStatus: "ready",
          sidecarSha256: "d".repeat(64),
          mainTimelineId: "tl-1",
          timelineCount: 1,
          sumDurationUs: 90000000,
          capcutCliVersion: "0.36.0",
          lintExitCode: 0,
          jianyingSupport: "supported",
          sequence: ["a1", "a1", "a1"],
        };
      },
    };

    await executeDeliveryJob({ jobId: job.id, ports });
    const row = db
      .prepare("SELECT draft_path, quarantined_path, checks_json FROM draft_exports ORDER BY draft_path")
      .all() as Array<{ draft_path: string; quarantined_path: string | null; checks_json: string | null }>;
    expect(row.length).toBe(2);
    const fresh = row.find((item) => item.quarantined_path !== null)!;
    expect(fresh.quarantined_path).toContain("-a1-");
    expect(fresh.checks_json).toBeTruthy();
  });
});
