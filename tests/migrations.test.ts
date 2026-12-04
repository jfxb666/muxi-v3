import { describe, it, expect, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, runMigrations } from "../src/main/database/migrations";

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
    expect(names).toEqual(expect.arrayContaining(["workflow_runs", "workflow_stages", "workflow_artifacts", "workflow_events", "agent_runs", "agent_run_events", "story_entities", "story_relations", "story_events", "story_event_links", "story_threads", "story_evidence_links", "candidate_story_links", "presentation_templates", "outro_library", "batch_template_selections", "batch_outro_selections", "variant_template_assignments", "variant_outro_assignments"]));
    expect(names).toEqual(expect.arrayContaining(["agent_developer_audit", "agent_developer_workspace", "agent_conversations", "agent_conversation_messages", "agent_usage_events"]));
    const analysisColumns = db.prepare("PRAGMA table_info(analysis_runs)").all() as { name: string }[];
    expect(analysisColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      "workflow_run_id", "workflow_source_fingerprint", "workflow_config_hash",
    ]));
    const artifactColumns = db.prepare("PRAGMA table_info(workflow_artifacts)").all() as { name: string }[];
    expect(artifactColumns.map((column) => column.name)).toEqual(expect.arrayContaining(["stage_config_hash", "producer_version", "size_bytes", "verified_at"]));
    const artifactIndexes = db.prepare("PRAGMA index_list(workflow_artifacts)").all() as { name: string; unique: number }[];
    expect(artifactIndexes.some((index) => index.name === "idx_workflow_artifacts_unique_key" && index.unique === 1)).toBe(true);
    db.prepare("INSERT INTO projects (id,name,root_path) VALUES ('artifact-project','test','C:\\\\tmp')").run();
    db.prepare("INSERT INTO workflow_runs (id,project_id,workflow_id,workflow_version,title,definition_json) VALUES ('artifact-run','artifact-project','test.workflow','1','test','{}')").run();
    db.prepare("INSERT INTO workflow_stages (id,run_id,stage_id,title,stage_order,definition_json) VALUES ('artifact-stage-row','artifact-run','stage-a','A',0,'{}')").run();
    db.prepare("INSERT INTO workflow_artifacts (id,run_id,stage_id,artifact_key,uri,media_type) VALUES ('artifact-one','artifact-run','stage-a','output','muxi-artifact://sha256/test','application/json')").run();
    expect(() => db.prepare("INSERT INTO workflow_artifacts (id,run_id,stage_id,artifact_key,uri,media_type) VALUES ('artifact-two','artifact-run','stage-a','output','muxi-artifact://sha256/test','application/json')").run()).toThrow();
    const agentRunColumns = db.prepare("PRAGMA table_info(agent_runs)").all() as { name: string }[];
    expect(agentRunColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      "project_id", "tool", "status", "progress", "result_json", "linked_scan_id",
    ]));
    const agentEventColumns = db.prepare("PRAGMA table_info(agent_run_events)").all() as { name: string }[];
    expect(agentEventColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      "run_id", "sequence", "event_type", "message", "progress",
    ]));
  });

  it("is idempotent on re-run", () => {
    runMigrations(db);
    expect(() => runMigrations(db)).not.toThrow();
    const count = db.prepare("SELECT count(*) as c FROM schema_migrations").get() as { c: number };
    expect(count.c).toBe(32);
  });

  it("adds scan, provider model and export records schema", () => {
    runMigrations(db);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain("project_scan_runs");
    expect(names).toContain("provider_models");
    expect(names).toContain("provider_tests");
    expect(names).toContain("export_records");
    const batchColumns = db.prepare("PRAGMA table_info(batches)").all() as { name: string }[];
    expect(batchColumns.map((column) => column.name)).toContain("duration_tolerance_sec");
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

  it("applies v11-v22 when upgrading from a v10 database (C-06)", () => {
    // 手动应用 1..10（模拟 v10 旧库），再 runMigrations 应用后续所有迁移。
    for (const migration of MIGRATIONS.filter((m) => m.version <= 10)) {
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)").run(migration.version, migration.name);
    }
    runMigrations(db);
    const versions = (db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as { version: number }[])
      .map((v) => v.version);
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
    const columns = db.prepare("PRAGMA table_info(approvals)").all() as { name: string }[];
    expect(columns.some((c) => c.name === "qa_report_id")).toBe(true);
    expect(columns.some((c) => c.name === "invalidated_at")).toBe(true);
    const variantColumns = db.prepare("PRAGMA table_info(variants)").all() as { name: string }[];
    expect(variantColumns.some((column) => column.name === "plan_run_id")).toBe(true);
    const runTable = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'variant_plan_runs'").get() as { name: string } | undefined;
    expect(runTable?.name).toBe("variant_plan_runs");
  });

  it("deduplicates legacy artifact keys before applying the v14 unique index", () => {
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    for (const migration of MIGRATIONS.filter((item) => item.version <= 13)) {
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (version,name) VALUES (?,?)").run(migration.version,migration.name);
    }
    db.prepare("INSERT INTO projects (id,name,root_path) VALUES ('legacy-artifact-project','legacy','C:\\\\tmp')").run();
    db.prepare("INSERT INTO workflow_runs (id,project_id,workflow_id,workflow_version,title,definition_json) VALUES ('legacy-artifact-run','legacy-artifact-project','test.workflow','1','test','{}')").run();
    db.prepare("INSERT INTO workflow_stages (id,run_id,stage_id,title,stage_order,definition_json) VALUES ('legacy-artifact-stage','legacy-artifact-run','stage-a','A',0,'{}')").run();
    db.prepare("INSERT INTO workflow_artifacts (id,run_id,stage_id,artifact_key,uri,media_type,created_at) VALUES ('legacy-old','legacy-artifact-run','stage-a','out','old','application/json','2026-01-01')").run();
    db.prepare("INSERT INTO workflow_artifacts (id,run_id,stage_id,artifact_key,uri,media_type,created_at) VALUES ('legacy-new','legacy-artifact-run','stage-a','out','new','application/json','2026-01-02')").run();
    runMigrations(db);
    const rows = db.prepare("SELECT id,uri FROM workflow_artifacts WHERE run_id='legacy-artifact-run'").all() as {id:string;uri:string}[];
    expect(rows).toEqual([{id:"legacy-new",uri:"new"}]);
  });

  it("rolls back a failing migration atomically and can retry (C-06)", () => {
    // 预置 v1..v10，再对版本 11 的登记注入失败。
    for (const migration of MIGRATIONS.filter((m) => m.version <= 10)) {
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)").run(migration.version, migration.name);
    }
    db.prepare(
      "CREATE TRIGGER c06_fail_v11 BEFORE INSERT ON schema_migrations WHEN NEW.version = 11 BEGIN SELECT RAISE(ABORT, 'C-06 injected failure'); END;"
    ).run();
    expect(() => runMigrations(db)).toThrow(/C-06 injected failure/);

    // 失败回滚后：v11 的 DDL 与版本登记都不存在（无半应用状态）。
    const columns = db.prepare("PRAGMA table_info(approvals)").all() as { name: string }[];
    expect(columns.some((c) => c.name === "qa_report_id")).toBe(false);
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as { name: string }[];
    expect(indexes.some((i) => i.name === "idx_approvals_valid")).toBe(false);
    const versions = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as { version: number }[];
    expect(versions.map((v) => v.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // 解除注入后重试：DDL 与版本登记一起落库。
    db.prepare("DROP TRIGGER c06_fail_v11").run();
    expect(() => runMigrations(db)).not.toThrow();
    const columnsAfter = db.prepare("PRAGMA table_info(approvals)").all() as { name: string }[];
    expect(columnsAfter.some((c) => c.name === "qa_report_id")).toBe(true);
    const versionsAfter = (db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as { version: number }[])
      .map((v) => v.version);
    expect(versionsAfter).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
  });
});



