import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

// 失败路径的即时扫描用的是默认草稿库目录；测试里必须把它指到临时目录，
// 否则会去扫本机真实的剪映草稿库（只认 delivery: 侧车，但也不该在本机库上跑用例）。
vi.mock("../src/main/workflows/short-drama-batch/jianying-adapter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/workflows/short-drama-batch/jianying-adapter")>();
  return { ...actual, resolveJianyingDraftsDir: () => draftsRoot };
});

import { createEditPlan } from "../src/main/services/edit-plan-service";
import { executeDeliveryJob, reconcileOrphanDrafts, startDelivery } from "../src/main/services/delivery-service";
import { DeliveryError } from "../src/main/edit-plan/errors";

/**
 * SPEC-10 §12.1 / §25.2 #3：上次进程死在「草稿已写盘、draft_exports 行还没插」之间，
 * 磁盘上会留一个没登记的草稿目录。启动时必须能识别并隔离它，否则下一次同名交付
 * 会一直撞「目录已存在」，用户看到的是「每次都失败但目录一直在」。
 */

let db: DatabaseSync;
let draftsRoot = "";

function writeSidecar(draftName: string, workflowRunId: string): string {
  const dir = join(draftsRoot, draftName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, ".muxi-workflow.json"),
    JSON.stringify({ schemaVersion: 2, workflowRunId, projectId: "p1" }, null, 2),
    "utf8"
  );
  return dir;
}

beforeEach(() => {
  draftsRoot = mkdtempSync(join(tmpdir(), "muxi-scan-"));
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  seedProject(db, "C:/tmp/p1");
  testState.db = db;
});

afterEach(() => {
  db.close();
  testState.db = null;
  rmSync(draftsRoot, { recursive: true, force: true });
});

describe("reconcileOrphanDrafts（崩溃恢复的草稿目录扫描）", () => {
  it("没有 draft_exports 行的 delivery 草稿 → 改名隔离并留事件", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id }).jobs.find((item) => item.target === "jianying")!;
    const dir = writeSidecar("muxi_orphan_v1", `delivery:${job.id}`);

    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });

    expect(result.quarantined).toHaveLength(1);
    expect(existsSync(dir)).toBe(false);
    expect(result.quarantined[0]).toContain("-dup-2026-12-04T00-10-00-000Z");
    expect(existsSync(result.quarantined[0])).toBe(true);

    const event = db
      .prepare("SELECT kind, payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'orphan_draft_quarantined'")
      .get(job.id) as { kind: string; payload_json: string } | undefined;
    expect(event).toBeDefined();
    expect(JSON.parse(event!.payload_json).from).toBe(dir);
  });

  it("不是交付任务写的草稿（workflowRunId 不是 delivery:）→ 不碰", () => {
    const dir = writeSidecar("muxi_batch_v3", "workflow-run-abc");
    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });
    expect(result.quarantined).toHaveLength(0);
    expect(result.skipped).toContain(dir);
    expect(existsSync(dir)).toBe(true);
  });

  it("没有侧车的目录（用户自己的草稿）→ 不碰", () => {
    const dir = join(draftsRoot, "my_own_draft");
    mkdirSync(dir, { recursive: true });
    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });
    expect(result.quarantined).toHaveLength(0);
    expect(result.skipped).toContain(dir);
    expect(existsSync(dir)).toBe(true);
  });

  it("目录不存在时安全返回空", () => {
    const result = reconcileOrphanDrafts({ draftsDir: join(draftsRoot, "nope"), now: () => "2026-12-04T00:10:00.000Z" });
    expect(result).toEqual({ quarantined: [], skipped: [] });
  });

  it("交付失败时立刻扫本 job 的遗留目录（不等下次启动）", async () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const queued = startDelivery({ editPlanId: plan.id }).jobs.find((item) => item.target === "jianying")!;
    // 认领：把队首拨成 running 并自增 attempt（等价于 driver 的认领事务）。
    db.prepare("UPDATE delivery_jobs SET status = 'running', attempt = attempt + 1 WHERE id = ?").run(queued.id);
    const stamp = "2026-12-04T00:20:00.000Z";

    const ports = {
      mp4: async () => { throw new Error("unused"); },
      jianying: async () => {
        // 真实端口的顺序是「先写盘再回报」：这里模拟写盘成功、回报失败。
        writeSidecar("MUXI-failed-1", "delivery:" + queued.id);
        throw new DeliveryError("capcut_spawn_failed", "capcut-cli 启动失败");
      },
    };
    const done = await executeDeliveryJob({ jobId: queued.id, ports, now: stamp });
    expect(done.status).toBe("failed");

    const survivor = readdirSync(draftsRoot);
    expect(survivor).toHaveLength(1);
    expect(survivor[0]).toMatch(/-dup-/);

    const event = db
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'orphan_draft_quarantined'")
      .get(queued.id) as { payload_json: string } | undefined;
    expect(event).toBeTruthy();
    expect(JSON.parse(event!.payload_json).from).toContain("MUXI-failed-1");
  });
  it("草稿目录已被 draft_exports 登记 → 不隔离（那是正常产出）", () => {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id }).jobs.find((item) => item.target === "jianying")!;
    const dir = writeSidecar("muxi_known_v1", `delivery:${job.id}`);
    db.prepare(
      `INSERT INTO draft_exports (
         id, project_id, edit_plan_id, draft_name, draft_path, main_timeline_id, timeline_count,
         sidecar_sha256, capcut_cli_version, jianying_support, lint_exit_code, generated_at
       ) VALUES ('d1', 'p1', ?, 'muxi_known_v1', ?, 'tl', 1, 'b', '0.36.0', 'supported', 0, '2026-12-04T00:00:00.000Z')`
    ).run(plan.id, dir);

    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => "2026-12-04T00:10:00.000Z" });
    expect(result.quarantined).toHaveLength(0);
    expect(existsSync(dir)).toBe(true);
  });
});

/**
 * 真实文件系统上的坏情形。这一组的前提是：扫描发生在**启动时**，它出错会连带
 * 恢复流程一起失败——所以单条坏目录只能被跳过，不能中断整轮。
 */
describe("reconcileOrphanDrafts 在真实坏目录下的行为", () => {
  const STAMP = "2026-12-04T00:30:00.000Z";

  function failingJob(): string {
    const plan = createEditPlan({ projectId: "p1", spec: buildCepSpec(), createdBy: "tester" });
    const job = startDelivery({ editPlanId: plan.id }).jobs.find((item) => item.target === "jianying")!;
    db.prepare("UPDATE delivery_jobs SET status = 'failed' WHERE id = ?").run(job.id);
    return job.id;
  }

  it("侧车读不出来（被改成目录）时跳过这一条，后面的孤儿照常隔离", () => {
    const jobId = failingJob();
    const broken = join(draftsRoot, "muxi_broken");
    mkdirSync(join(broken, ".muxi-workflow.json"), { recursive: true });
    const good = writeSidecar("muxi_good", `delivery:${jobId}`);

    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => STAMP });

    expect(result.skipped).toContain(broken);
    expect(existsSync(broken)).toBe(true);
    expect(result.quarantined).toHaveLength(1);
    expect(existsSync(good)).toBe(false);
  });

  it("侧车 JSON 损坏时按「不是交付草稿」处理，目录原样保留", () => {
    const dir = join(draftsRoot, "muxi_corrupt");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".muxi-workflow.json"), "{not json", "utf8");

    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => STAMP });

    expect(result.quarantined).toHaveLength(0);
    expect(result.skipped).toContain(dir);
    expect(existsSync(dir)).toBe(true);
  });

  it("改名目标已存在导致改名失败时，如实记「没隔离」，不写一条假事件", () => {
    const jobId = failingJob();
    const dir = writeSidecar("muxi_blocked", `delivery:${jobId}`);
    // 预先占住隔离目标名，让 renameSync 失败。
    mkdirSync(`${dir}-dup-2026-12-04T00-30-00-000Z`, { recursive: true });

    const result = reconcileOrphanDrafts({ draftsDir: draftsRoot, now: () => STAMP });

    expect(result.quarantined).toHaveLength(0);
    expect(result.skipped).toContain(dir);
    expect(existsSync(dir)).toBe(true);
    const quarantinedEvent = db
      .prepare("SELECT COUNT(*) AS c FROM delivery_events WHERE delivery_job_id = ? AND kind = 'orphan_draft_quarantined'")
      .get(jobId) as { c: number };
    const failedEvent = db
      .prepare("SELECT COUNT(*) AS c FROM delivery_events WHERE delivery_job_id = ? AND kind = 'orphan_quarantine_failed'")
      .get(jobId) as { c: number };
    expect(quarantinedEvent.c).toBe(0);
    expect(failedEvent.c).toBe(1);
  });

  it("草稿库路径其实是个文件时不抛错，返回该路径让人去查", () => {
    const notADir = join(draftsRoot, "not-a-dir");
    writeFileSync(notADir, "x", "utf8");

    const result = reconcileOrphanDrafts({ draftsDir: notADir, now: () => STAMP });

    expect(result.quarantined).toHaveLength(0);
    expect(result.skipped).toContain(notADir);
  });
});
