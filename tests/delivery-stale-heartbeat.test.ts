import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({ app: { getPath: () => tmpdir(), getAppPath: () => process.cwd() } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => testState.db }));

const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { claimNextDeliveryJob, requeueStaleDeliveries, startDelivery, getDeliveryJob, STALE_HEARTBEAT_MS } = await import(
  "../src/main/services/delivery-service"
);
const { buildCepSpec, seedProject } = await import("./helpers/cep-fixture");

let draftsDir = "";

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  testState.db = db;
  draftsDir = mkdtempSync(join(tmpdir(), "muxi-stale-"));
});

afterEach(() => {
  testState.db?.close();
  testState.db = null;
  rmSync(draftsDir, { recursive: true, force: true });
});

const NOW = "2026-12-05T02:00:00.000Z";

function seedJob(target: "mp4" | "jianying" = "mp4") {
  const db = testState.db!;
  // 这组用例只推进到「认领」，不跑端口，所以项目根指向临时目录即可。
  // seedProject 不返回值，默认 id 是 "p1"。
  seedProject(db, draftsDir);
  const projectId = "p1";
  const plan = createEditPlan({ projectId, spec: buildCepSpec(), createdBy: "test", now: NOW });
  startDelivery({ editPlanId: plan.id, targets: [target], now: NOW });
  const job = claimNextDeliveryJob(NOW)!;
  return { db, projectId, plan, job };
}

/** 把心跳往前拨，模拟执行它的子进程已经卡死或被系统杀掉。 */
function backdateHeartbeat(db: DatabaseSync, jobId: string, minutesAgo: number): void {
  const at = new Date(Date.parse(NOW) - minutesAgo * 60_000).toISOString();
  db.prepare("UPDATE delivery_jobs SET heartbeat_at = ?, updated_at = ? WHERE id = ?").run(at, at, jobId);
}

describe("心跳过期的交付任务（SPEC-10 §25.104）", () => {
  it("心跳比阈值旧，任务退回队列并留下原因", () => {
    const { db, job } = seedJob();
    expect(getDeliveryJob(job.id)?.status).toBe("running");

    backdateHeartbeat(db, job.id, 30);
    const result = requeueStaleDeliveries({ now: NOW });

    expect(result.requeued).toEqual([job.id]);
    expect(result.exhausted).toEqual([]);
    const row = db.prepare("SELECT status, attempt, heartbeat_at FROM delivery_jobs WHERE id = ?").get(job.id) as {
      status: string;
      attempt: number;
      heartbeat_at: string | null;
    };
    expect(row.status).toBe("queued");
    expect(row.heartbeat_at).toBeNull();
    // 退回不再加一次 attempt：次数只由认领时消耗。
    expect(row.attempt).toBe(1);

    const events = db
      .prepare("SELECT kind, payload_json AS payload FROM delivery_events WHERE delivery_job_id = ? ORDER BY rowid")
      .all(job.id) as Array<{ kind: string; payload: string }>;
    const recovered = events.filter((event) => event.kind === "recovered_interrupted");
    expect(recovered).toHaveLength(1);
    expect(JSON.parse(recovered[0].payload)).toMatchObject({ reason: "stale_heartbeat", from: "running" });
  });

  it("心跳还新鲜的任务不动——差一分钟也不行", () => {
    const { db, job } = seedJob();
    backdateHeartbeat(db, job.id, 14);

    const result = requeueStaleDeliveries({ now: NOW });

    expect(result.requeued).toEqual([]);
    expect(getDeliveryJob(job.id)?.status).toBe("running");
  });

  it("阈值可注入，用于把窗口压到秒级", () => {
    const { db, job } = seedJob();
    backdateHeartbeat(db, job.id, 1);

    expect(requeueStaleDeliveries({ now: NOW }).requeued).toEqual([]);
    // 1 分钟 > 30 秒
    expect(requeueStaleDeliveries({ now: NOW, staleAfterMs: 30_000 }).requeued).toEqual([job.id]);
    expect(STALE_HEARTBEAT_MS).toBe(15 * 60_000);
  });

  it("次数用尽的心跳过期任务收敛成 failed，而不是无限退回", () => {
    const { db, job } = seedJob();
    db.prepare("UPDATE delivery_jobs SET attempt = max_attempts WHERE id = ?").run(job.id);
    backdateHeartbeat(db, job.id, 60);

    const result = requeueStaleDeliveries({ now: NOW });

    expect(result.exhausted).toEqual([job.id]);
    const row = db.prepare("SELECT status, error_code FROM delivery_jobs WHERE id = ?").get(job.id) as {
      status: string;
      error_code: string;
    };
    expect(row.status).toBe("failed");
    expect(row.error_code).toBe("attempts_exhausted");
  });

  it("心跳缺失时退到 updated_at 判断，不会因为「没心跳」被永久忽略", () => {
    const { db, job } = seedJob();
    db.prepare("UPDATE delivery_jobs SET heartbeat_at = NULL WHERE id = ?").run(job.id);
    backdateHeartbeat(db, job.id, 45);
    db.prepare("UPDATE delivery_jobs SET heartbeat_at = NULL WHERE id = ?").run(job.id);

    expect(requeueStaleDeliveries({ now: NOW }).requeued).toEqual([job.id]);
  });

  it("时间戳全是坏值时跳过——判断不了过期就不要乱退", () => {
    const { db, job } = seedJob();
    // updated_at 是 NOT NULL，所以用「不可解析」而不是 NULL 构造坏值。
    db.prepare(
      "UPDATE delivery_jobs SET heartbeat_at = NULL, updated_at = 'not-a-timestamp', started_at = NULL WHERE id = ?",
    ).run(job.id);

    expect(requeueStaleDeliveries({ now: NOW }).requeued).toEqual([]);
    expect(getDeliveryJob(job.id)?.status).toBe("running");
  });
});
