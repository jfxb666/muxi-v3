import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp/muxi-test" } }));
vi.mock("../src/main/database/connection", () => ({ getDatabase: () => state.db as DatabaseSync }));

const { runMigrations } = await import("../src/main/database/migrations");
const { auditDeliveryJobs, orphanDrafts } = await import("../src/main/services/delivery-consistency");

const ROOT = mkdtempSync(join(tmpdir(), "muxi-orphan-"));
const DRAFT_LIVE = join(ROOT, "draft-live");
const DRAFT_OLD = join(ROOT, "draft-old");

function seed(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '项目', ?)").run(ROOT);
  writeFileSync(join(ROOT, "source.mp4"), "x");
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, has_audio, availability_status, file_size_bytes)
     VALUES ('a1', 'p1', ?, ?, 60000, 1080, 1920, 1, 'available', 1)`,
  ).run(join(ROOT, "source.mp4"), "a".repeat(64));
  // 两个版本：v1 已被 v2 取代
  for (const [id, version, status] of [
    ["plan_v1", 1, "superseded"],
    ["plan_v2", 2, "locked"],
  ] as const) {
    db.prepare(
      `INSERT INTO edit_plans (id, project_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json,
        expected_duration_ms, status, created_by)
       VALUES (?, 'p1', 1, ?, ?, '{}', '{}', 60000, ?, 'test')`,
    ).run(id, version, "b".repeat(64), status);
  }
  return db;
}

function addDraft(db: DatabaseSync, id: string, planId: string, dir: string, timelineCount = 2): void {
  db.prepare(
    `INSERT INTO draft_exports (id, project_id, edit_plan_id, draft_name, draft_path, main_timeline_id,
      timeline_count, capcut_cli_version, jianying_support, generated_at)
     VALUES (?, 'p1', ?, ?, ?, 't1', ?, '0.36.0', '5.9.x', '2026-12-05T00:00:00.000Z')`,
  ).run(id, planId, id.replace("draft_", "MUXI-"), dir, timelineCount);
}

beforeEach(() => {
  state.db = seed();
  mkdirSync(DRAFT_LIVE, { recursive: true });
  mkdirSync(DRAFT_OLD, { recursive: true });
});

afterAll(() => {
  state.db?.close();
  rmSync(ROOT, { recursive: true, force: true });
});

describe("孤儿草稿自检（§26.49）", () => {
  it("已取代计划 + 目录还在 → 报一条，指明版本与时间线数", () => {
    addDraft(state.db!, "draft_old", "plan_v1", DRAFT_OLD, 3);
    const issues = auditDeliveryJobs({ projectId: "p1" }).issues.filter((i) => i.kind === "plan_draft_orphan");
    expect(issues).toHaveLength(1);
    expect(issues[0]!.detail).toContain("计划 v1 已被取代");
    expect(issues[0]!.detail).toContain("3 条时间线");
    expect(issues[0]!.editPlanId).toBe("plan_v1");
  });

  it("目录已经不在了就不报——那不是孤儿，是清理过", () => {
    addDraft(state.db!, "draft_old", "plan_v1", DRAFT_OLD);
    rmSync(DRAFT_OLD, { recursive: true, force: true });
    expect(orphanDrafts("p1")).toEqual([]);
  });

  it("当前版本（locked/validated）的草稿不算孤儿", () => {
    addDraft(state.db!, "draft_live", "plan_v2", DRAFT_LIVE);
    expect(orphanDrafts("p1")).toEqual([]);
  });

  it("按项目过滤：别的项目的旧草稿不该出现在这份清单里", () => {
    addDraft(state.db!, "draft_old", "plan_v1", DRAFT_OLD);
    expect(orphanDrafts("p1")).toHaveLength(1);
    expect(orphanDrafts("other")).toEqual([]);
  });
});
