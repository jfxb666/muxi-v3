import { describe, it, expect, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

describe("migrations", () => {
  let db: InstanceType<typeof DatabaseSync>;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
  });

  it("creates core tables", () => {
    runMigrations(db);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain("projects");
    expect(names).toContain("assets");
    expect(names).toContain("clips");
    expect(names).toContain("render_jobs");
    expect(names).toContain("task_events");
    expect(names).toContain("qa_reports");
    expect(names).toContain("schema_migrations");
  });

  it("is idempotent on re-run", () => {
    runMigrations(db);
    expect(() => runMigrations(db)).not.toThrow();
    const count = db.prepare("SELECT count(*) as c FROM schema_migrations").get() as { c: number };
    expect(count.c).toBe(11);
  });

  it("adds scan, provider model and export records schema", () => {
    runMigrations(db);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain("project_scan_runs");
    expect(names).toContain("provider_models");
    expect(names).toContain("provider_tests");
    expect(names).toContain("export_records");
    const assetColumns = db.prepare("PRAGMA table_info(assets)").all() as { name: string }[];
    expect(assetColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      "source_mtime_ms", "thumbnail_path", "last_scanned_at", "scan_run_id",
    ]));
  });

  it("adds nullable, bounded API budget to batches", () => {
    runMigrations(db);
    const batchColumns = db.prepare("PRAGMA table_info(batches)").all() as { name: string }[];
    expect(batchColumns.map((column) => column.name)).toContain("api_budget_usd");
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', 'test', 'C:\\tmp')").run();
    expect(() =>
      db.prepare(
        "INSERT INTO batches (id, project_id, name, target_count, api_budget_usd) VALUES ('b1', 'p1', 'ok', 1, NULL)"
      ).run()
    ).not.toThrow();
    expect(() =>
      db.prepare(
        "INSERT INTO batches (id, project_id, name, target_count, api_budget_usd) VALUES ('b2', 'p1', 'too-high', 1, 10001)"
      ).run()
    ).toThrow();
  });

  it("binds approvals to the reviewed QA report and keeps invalidation audit fields", () => {
    runMigrations(db);
    const approvalColumns = db.prepare("PRAGMA table_info(approvals)").all() as { name: string }[];
    expect(approvalColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      "qa_report_id", "invalidated_at", "invalidated_reason",
    ]));
  });

  it("enforces clip time constraints", () => {
    runMigrations(db);
    db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', 'test', 'C:\\tmp')").run();
    db.prepare("INSERT INTO assets (id, project_id, source_path) VALUES ('a1', 'p1', 'C:\\tmp\\video.mp4')").run();

    expect(() =>
      db.prepare("INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES ('c1', 'a1', 'p1', 5000, 3000)").run()
    ).toThrow();

    expect(() =>
      db.prepare("INSERT INTO clips (id, asset_id, project_id, start_ms, end_ms) VALUES ('c2', 'a1', 'p1', -1, 3000)").run()
    ).toThrow();
  });
});



