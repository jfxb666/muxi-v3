import { beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { seedProject } from "./helpers/cep-fixture";

/** SPEC-10 §14：v30 migration 的结构与级联行为。 */

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
});

function columns(table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map((row) => row.name);
}

function indexes(table: string): string[] {
  return (db.prepare(`PRAGMA index_list(${table})`).all() as unknown as Array<{ name: string }>).map((row) => row.name);
}

describe("v30 edit-plan-and-dual-delivery", () => {
  it("四张新表存在，且带齐关键列", () => {
    expect(columns("edit_plans")).toEqual(
      expect.arrayContaining([
        "id",
        "project_id",
        "batch_id",
        "variant_id",
        "schema_version",
        "plan_version",
        "spec_sha256",
        "spec_json",
        "envelope_json",
        "expected_duration_ms",
        "status",
        "validation_json",
        "validated_at",
        "locked_at",
        "supersedes_plan_id",
        "created_by",
      ])
    );
    expect(columns("draft_exports")).toEqual(
      expect.arrayContaining(["id", "edit_plan_id", "draft_path", "main_timeline_id", "sidecar_sha256", "lint_exit_code"])
    );
    expect(columns("delivery_jobs")).toEqual(
      expect.arrayContaining([
        "id",
        "edit_plan_id",
        "target",
        "delivery_key",
        "profile_version",
        "status",
        "mode",
        "attempt",
        "max_attempts",
        "render_job_id",
        "draft_export_id",
      ])
    );
    expect(columns("delivery_events")).toEqual(
      expect.arrayContaining(["id", "delivery_job_id", "kind", "schema_version", "payload_json"])
    );
  });

  it("既有表追加 edit_plan_id，且唯一索引覆盖表达式版本键", () => {
    expect(columns("render_jobs")).toContain("edit_plan_id");
    expect(columns("qa_reports")).toContain("edit_plan_id");
    expect(indexes("edit_plans")).toContain("ux_edit_plans_version");
    expect(indexes("draft_exports")).toContain("ux_draft_exports_path");
    expect(indexes("delivery_jobs")).toContain("idx_delivery_jobs_status");
  });

  it("重复执行 runMigrations 幂等，不重复建表", () => {
    runMigrations(db);
    const versions = (db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get() as { c: number }).c;
    expect(versions).toBe(31);
  });

  it("外键完整：foreign_key_check 为空", () => {
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("删除项目级联清空交付相关行", () => {
    seedProject(db, "C:/tmp/p1");
    db.prepare(
      `INSERT INTO edit_plans (id, project_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json,
                               expected_duration_ms, status, created_by)
       VALUES ('plan_x', 'p1', 1, 1, ?, '{}', '{}', 90000, 'validated', 't')`
    ).run("c".repeat(64));
    db.prepare(
      `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version)
       VALUES ('d1', 'p1', 'plan_x', 'mp4', 'k1', ?, 1)`
    ).run("c".repeat(64));
    db.prepare("DELETE FROM projects WHERE id = 'p1'").run();
    expect((db.prepare("SELECT COUNT(*) AS c FROM edit_plans").get() as { c: number }).c).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS c FROM delivery_jobs").get() as { c: number }).c).toBe(0);
  });

  it("delivery_key 唯一、attempt 不能超过 max_attempts", () => {
    seedProject(db, "C:/tmp/p1");
    db.prepare(
      `INSERT INTO edit_plans (id, project_id, schema_version, plan_version, spec_sha256, spec_json, envelope_json,
                               expected_duration_ms, status, created_by)
       VALUES ('plan_x', 'p1', 1, 1, ?, '{}', '{}', 90000, 'validated', 't')`
    ).run("c".repeat(64));
    const insert = () =>
      db
        .prepare(
          `INSERT INTO delivery_jobs (id, project_id, edit_plan_id, target, delivery_key, spec_sha256, profile_version)
           VALUES (?, 'p1', 'plan_x', 'mp4', 'k1', ?, 1)`
        )
        .run(`job_${Math.random()}`, "c".repeat(64));
    insert();
    expect(insert).toThrow(/UNIQUE/);
    expect(() => db.prepare("UPDATE delivery_jobs SET attempt = 9").run()).toThrow(/CHECK/);
  });
});
