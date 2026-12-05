import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { buildCepSpec, seedProject } from "./helpers/cep-fixture";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null, userData: "" }));

vi.mock("electron", () => ({
  app: {
    getVersion: () => "0.1.0",
    getPath: () => testState.userData,
  },
}));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeliveryError } from "../src/main/edit-plan/errors";
import { createEditPlan } from "../src/main/services/edit-plan-service";
import { startDelivery } from "../src/main/services/delivery-service";
import { buildDeliveryDiagnostics, writeDeliveryDiagnostics } from "../src/main/services/delivery-diagnostics";
import { forgetEnvironmentHealth, rememberProjectPreflight } from "../src/main/services/delivery-health";

let db: DatabaseSync;
let userData = "";

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
  userData = mkdtempSync(join(tmpdir(), "muxi-userdata-"));
  testState.userData = userData;
});

afterEach(() => {
  db.close();
  testState.db = null;
  if (userData) rmSync(userData, { recursive: true, force: true });
});

function failedJob(): string {
  const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
  const created = startDelivery({ editPlanId: plan.id, targets: ["mp4"] });
  const jobId = created.jobs[0].id;
  db.prepare(
    `UPDATE delivery_jobs
        SET status = 'failed', attempt = 2, error_code = 'ffmpeg_exit',
            error_message = 'ffmpeg 退出码 1', started_at = '2026-12-04T00:00:00.000Z',
            finished_at = '2026-12-04T00:01:00.000Z',
            checks_json = '{"checks":[{"id":"mp4_file_exists","status":"fail","message":"没有产物"}],"facts":{"outputPath":"C:/out.mp4"}}'
      WHERE id = ?`
  ).run(jobId);
  db.prepare(
    "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("e1", "p1", jobId, "progress", JSON.stringify({ stage: "rendering", percent: 42 }), "2026-12-04T00:00:30.000Z");
  return jobId;
}

describe("事件序列号", () => {
  it("同毫秒的多条事件靠 seq 分出先后", () => {
    const jobId = failedJob();
    const stamp = "2026-12-04T00:05:00.000Z";
    for (const [index, kind] of ["created", "claimed", "progress", "succeeded"].entries()) {
      db.prepare(
        "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run("seq" + index, "p1", jobId, kind, JSON.stringify({ index }), stamp);
    }
    const inserted = buildDeliveryDiagnostics(jobId).events.filter(
      (event) => typeof event.payload === "object" && event.payload !== null && "index" in (event.payload as object),
    );
    expect(inserted).toHaveLength(4);
    expect(new Set(inserted.map((event) => event.at)).size).toBe(1); // 时间戳完全分不出来
    const seqs = inserted.map((event) => event.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs); // 但 seq 严格递增
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("seq 反映写入顺序，而不是上一条窗口截断后的重新编号", () => {
    const jobId = failedJob();
    for (let i = 0; i < 5; i++) {
      db.prepare(
        "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run("g" + i, "p1", jobId, "progress", JSON.stringify({ i }), "2026-12-04T00:06:00.000Z");
    }
    const seqs = buildDeliveryDiagnostics(jobId).events.map((event) => event.seq);
    expect(seqs[seqs.length - 1]! - seqs[0]!).toBe(seqs.length - 1);
  });
});

describe("交付诊断包（SPEC-10 §25.19）", () => {
  it("聚合任务、计划、检查与事件时间线", () => {
    const jobId = failedJob();
    const diag = buildDeliveryDiagnostics(jobId);
    expect(diag.schemaVersion).toBe(1);
    expect(diag.job.errorCode).toBe("ffmpeg_exit");
    expect(diag.job.attempt).toBe(2);
    expect(diag.job.lastStage).toBe("rendering");
    expect(diag.plan.expectedDurationMs).toBe(90000);
    expect(diag.plan.specSha256).toHaveLength(64);
    expect(diag.checks).toHaveLength(1);
    expect((diag.job.facts as { outputPath: string }).outputPath).toBe("C:/out.mp4");
    // created 事件带预检摘要字段（这里没传快照，应为 null）
    const created = diag.events.find((event) => event.kind === "created");
    expect(created).toBeTruthy();
    expect((created?.payload as { preflight: unknown }).preflight).toBeNull();
  });

  it("事件按时间升序，且限制在 200 条以内", () => {
    const jobId = failedJob();
    for (let i = 0; i < 260; i++) {
      db.prepare(
        "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(`x${i}`, "p1", jobId, "progress", JSON.stringify({ stage: "rendering", percent: i }), `2026-12-04T00:02:${String(i % 60).padStart(2, "0")}.000Z`);
    }
    const diag = buildDeliveryDiagnostics(jobId);
    expect(diag.events.length).toBe(200);
    // 保留的是**最后** 200 条：i=60..259。若按时间升序取前 200 条，会丢掉最新事件。
    const percents = diag.events
      .filter((event) => event.kind === "progress")
      .map((event) => (event.payload as { percent?: number }).percent);
    expect(percents).toEqual(Array.from({ length: 200 }, (_, index) => index + 60));
    // 顺序 = 写入顺序；这里故意让时间戳回绕，断言的是「不按时间戳重排」。
    expect(diag.events[diag.events.length - 1]!.kind).toBe("progress");
  });

  it("写入 <userData>/diagnostics 并留下可读 JSON", () => {
    const jobId = failedJob();
    const written = writeDeliveryDiagnostics(jobId, new Date("2026-12-04T05:00:00.000Z"));
    expect(written.path).toContain(join("diagnostics"));
    expect(written.path.endsWith(".json")).toBe(true);
    const parsed = JSON.parse(readFileSync(written.path, "utf8")) as { job: { id: string }; generatedAt: string };
    expect(parsed.job.id).toBe(jobId);
    expect(parsed.generatedAt).toBe("2026-12-04T05:00:00.000Z");
  });

  it("任务不存在时报 delivery_not_found，而不是空对象", () => {
    try {
      buildDeliveryDiagnostics("nope");
      throw new Error("should have thrown");
    } catch (err) {
      expect((err as DeliveryError).code).toBe("delivery_not_found");
    }
  });

  it("诊断包里带着同一项目的自洽审计，报障时不必另跑一次", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
    db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
    const job = startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs[0]!;

    const diagnostics = buildDeliveryDiagnostics(job.id, new Date("2026-12-04T10:00:00.000Z"));

    expect(diagnostics.audit.checked).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(diagnostics.audit.issues)).toBe(true);
  });

  it("任务自身状态矛盾时，审计会把它列进诊断包", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
    db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
    const job = startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs[0]!;
    // 造一条「已取消却挂着产物」的历史数据。外键会挡住悬空 id，
    // 而审计要防的正是「外键被关掉/手工改库」之后的数据，所以这里也关掉。
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE delivery_jobs SET status = 'cancelled', render_job_id = 'rj-missing' WHERE id = ?").run(job.id);
    db.exec("PRAGMA foreign_keys = ON");

    const diagnostics = buildDeliveryDiagnostics(job.id, new Date("2026-12-04T10:00:00.000Z"));

    const kinds = diagnostics.audit.issues.map((issue) => issue.kind);
    expect(kinds).toContain("cancelled_with_artifact");
  });
});

describe("诊断包里的历史基准", () => {
  it("样本不足时明确标出 sufficient=false", () => {
    const jobId = failedJob();
    const diag = buildDeliveryDiagnostics(jobId);
    expect(diag.baseline).toMatchObject({ sufficient: false, medianPortMs: null });
  });

  it("同项目三次成功之后才有基准，且不把当前任务算进去", () => {
    const jobId = failedJob();
    for (const portMs of [4000, 6000, 8000]) {
      const id = "seed_" + portMs;
      const planRow = db.prepare("SELECT edit_plan_id FROM delivery_jobs WHERE id = ?").get(jobId) as { edit_plan_id: string };
      db.prepare(
        `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version, status, attempt, max_attempts, created_at, updated_at)
         VALUES (?, 'p1', ?, 'mp4', ?, ?, 1, 'succeeded', 1, 3, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')`,
      ).run(id, planRow.edit_plan_id, "k_" + id, "b".repeat(64));
      db.prepare(
        "INSERT INTO delivery_events (id, project_id, delivery_job_id, kind, schema_version, payload_json, created_at) VALUES (?, 'p1', ?, 'succeeded', 1, ?, '2026-12-04T00:00:01.000Z')",
      ).run("e_" + id, id, JSON.stringify({ timings: { portMs, qaMs: 100 } }));
    }
    const diag = buildDeliveryDiagnostics(jobId);
    expect(diag.baseline).toMatchObject({ sufficient: true, samples: 3, medianPortMs: 6000 });
  });
});

describe("环境归因", () => {
  it("ffmpeg_exit 不是环境类：environment 为 null，不硬凑原因", () => {
    const diag = buildDeliveryDiagnostics(failedJob());
    expect(diag.environment).toBeNull();
  });

  it("草稿库被拒时归到 draft_library，并带出本项目最近一次预检", () => {
    const jobId = failedJob();
    db.prepare("UPDATE delivery_jobs SET error_code = 'capcut_unsupported_library' WHERE id = ?").run(jobId);
    rememberProjectPreflight("p1", {
      editPlanId: "plan_q7fk3m2pa4xb6t5rczwd8nj3yh",
      targets: ["mp4", "jianying"],
      specSha256: "a".repeat(64),
      ready: false,
      estimatedBytes: 1024,
      checks: [{ id: "draft_library", label: "草稿库", status: "fail", message: "没有 5.9.x 种子" }],
      checkedAt: "2026-12-04T00:00:00.000Z",
    } as unknown as Parameters<typeof rememberProjectPreflight>[1]);

    const diag = buildDeliveryDiagnostics(jobId, new Date("2026-12-04T00:10:00.000Z"));
    expect(diag.environment).toEqual({ id: "draft_library", label: "草稿库" });
    expect(diag.lastPreflight?.state).toBe("blocked");
    expect(diag.lastPreflight?.ageMinutes).toBe(10);
  });

  it("没查过预检时 lastPreflight 是 unknown，不假装正常", () => {
    forgetEnvironmentHealth();
    const diag = buildDeliveryDiagnostics(failedJob());
    expect(diag.lastPreflight?.state).toBe("unknown");
    expect(diag.lastPreflight?.ready).toBeNull();
  });
});

describe("诊断包里的清理记录（§25.137）", () => {
  it("带上最近的清理审计，让「产物不见了」有第一嫌疑人", () => {
    const jobId = failedJob();
    db.prepare(
      `INSERT INTO reclaim_records (id, project_id, requested_by, list_token, removed_count, removed_bytes,
        removed_json, refused_json, created_at) VALUES (?, 'p1', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "rec-1",
      "alice@design-box",
      "t".repeat(64),
      2,
      2048,
      JSON.stringify([{ path: "C:/drafts/MUXI-a", bytes: 2048 }]),
      "[]",
      "2026-12-05T09:00:00.000Z",
    );

    const diag = buildDeliveryDiagnostics(jobId, new Date("2026-12-05T10:00:00.000Z"));

    expect(diag.reclaim.records).toHaveLength(1);
    expect(diag.reclaim.records[0]).toMatchObject({
      requestedBy: "alice@design-box",
      removedCount: 2,
      removedBytes: 2048,
    });
    expect(diag.reclaim.lastAt).toBe("2026-12-05T09:00:00.000Z");
  });

  it("没清理过就是空数组 + null，不编一条空记录", () => {
    const diag = buildDeliveryDiagnostics(failedJob());
    expect(diag.reclaim.records).toEqual([]);
    expect(diag.reclaim.lastAt).toBeNull();
  });

  it("失败详情里有草稿现场时，诊断包正文直接给出差集", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
    db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
    const job = startDelivery({ editPlanId: plan.id, targets: ["jianying"] }).jobs[0]!;
    const facts = {
      errorDetails: {
        draftPath: "/d/MUXI-7",
        stage: "structure",
        tracks: [{ id: "main", entries: 2 }],
        expected: [{ id: "main" }, { id: "outro" }],
      },
    };
    db.prepare("UPDATE delivery_jobs SET status = 'failed', error_code = 'capcut_structure_failed', checks_json = ? WHERE id = ?")
      .run(JSON.stringify({ checks: [], facts }), job.id);

    const diagnostics = buildDeliveryDiagnostics(job.id, new Date("2026-12-04T10:00:00.000Z"));

    expect(diagnostics.failureDraft?.draftPath).toBe("/d/MUXI-7");
    expect(diagnostics.failureDraft?.gap).toBe("少了 outro 轨");
    expect(diagnostics.summary.headline).toBe("交付失败：草稿结构与我们算的不一致");
    expect(diagnostics.summary.facts.join("\n")).toContain("少了 outro 轨");
  });

  it("没有草稿现场时这一节是 null，不是空对象", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "test" });
    db.prepare("UPDATE edit_plans SET status = 'validated' WHERE id = ?").run(plan.id);
    const job = startDelivery({ editPlanId: plan.id, targets: ["mp4"] }).jobs[0]!;

    const diagnostics = buildDeliveryDiagnostics(job.id, new Date("2026-12-04T10:00:00.000Z"));

    expect(diagnostics.failureDraft).toBeNull();
  });
});
