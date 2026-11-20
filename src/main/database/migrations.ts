import type { DatabaseSync, StatementSync } from "node:sqlite";

export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "initial-schema",
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        settings_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_path TEXT NOT NULL,
        content_hash TEXT,
        duration_ms INTEGER,
        width INTEGER,
        height INTEGER,
        fps REAL,
        video_codec TEXT,
        audio_codec TEXT,
        has_audio INTEGER NOT NULL DEFAULT 0,
        file_size_bytes INTEGER,
        availability_status TEXT NOT NULL DEFAULT 'available',
        rights_note TEXT,
        probe_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(project_id, source_path)
      );

      CREATE TABLE IF NOT EXISTS clips (
        id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (end_ms > start_ms),
        CHECK (start_ms >= 0)
      );

      CREATE TABLE IF NOT EXISTS render_jobs (
        id TEXT PRIMARY KEY,
        clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        output_path TEXT NOT NULL,
        preset TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'queued',
        progress_stage TEXT NOT NULL DEFAULT 'queued',
        progress_percent REAL NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT,
        ffmpeg_command TEXT,
        checkpoint_ref TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        stage TEXT,
        progress REAL,
        message TEXT,
        payload_safe TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(task_id, sequence)
      );

      CREATE TABLE IF NOT EXISTS qa_reports (
        id TEXT PRIMARY KEY,
        render_job_id TEXT NOT NULL REFERENCES render_jobs(id) ON DELETE CASCADE,
        overall_status TEXT NOT NULL,
        checks TEXT NOT NULL DEFAULT '[]',
        ruleset_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id);
      CREATE INDEX IF NOT EXISTS idx_clips_project ON clips(project_id);
      CREATE INDEX IF NOT EXISTS idx_clips_asset ON clips(asset_id);
      CREATE INDEX IF NOT EXISTS idx_render_jobs_project ON render_jobs(project_id);
      CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_qa_reports_job ON qa_reports(render_job_id);
    `,
  },
  {
    version: 2,
    name: "analysis-batch-schema",
    sql: `
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        adapter_type TEXT NOT NULL DEFAULT 'openai-compatible',
        base_url TEXT NOT NULL,
        default_model TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        timeout_ms INTEGER NOT NULL DEFAULT 60000,
        max_retries INTEGER NOT NULL DEFAULT 2,
        last_test_at TEXT,
        last_test_ok INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS provider_roles (
        role TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
        model TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS candidates (
        id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        evidence_ids TEXT NOT NULL DEFAULT '[]',
        risk_flags TEXT NOT NULL DEFAULT '[]',
        confidence TEXT NOT NULL DEFAULT 'medium',
        source TEXT NOT NULL DEFAULT 'ai',
        review_status TEXT NOT NULL DEFAULT 'pending',
        reviewer_note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (end_ms > start_ms),
        CHECK (start_ms >= 0)
      );
      CREATE INDEX IF NOT EXISTS idx_candidates_project ON candidates(project_id);

      CREATE TABLE IF NOT EXISTS batches (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        target_count INTEGER NOT NULL,
        min_count INTEGER NOT NULL DEFAULT 1,
        max_count INTEGER NOT NULL DEFAULT 20,
        duration_min_sec INTEGER NOT NULL DEFAULT 30,
        duration_max_sec INTEGER NOT NULL DEFAULT 60,
        quality_threshold TEXT NOT NULL DEFAULT 'medium',
        dedupe_threshold REAL NOT NULL DEFAULT 0.65,
        strategy TEXT NOT NULL DEFAULT 'auto',
        status TEXT NOT NULL DEFAULT 'planning',
        estimated_capacity_min INTEGER,
        estimated_capacity_max INTEGER,
        estimated_reason TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_batches_project ON batches(project_id);

      CREATE TABLE IF NOT EXISTS variants (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        strategy_type TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        hook TEXT NOT NULL DEFAULT '',
        synopsis TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        plan_status TEXT NOT NULL DEFAULT 'pending_validation',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_variants_batch ON variants(batch_id);

      CREATE TABLE IF NOT EXISTS variant_segments (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        order_index INTEGER NOT NULL,
        role TEXT NOT NULL DEFAULT 'body'
      );
      CREATE INDEX IF NOT EXISTS idx_variant_segments_variant ON variant_segments(variant_id);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        render_job_id TEXT NOT NULL REFERENCES render_jobs(id) ON DELETE CASCADE,
        decision TEXT NOT NULL,
        reason TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_job ON approvals(render_job_id);

      ALTER TABLE render_jobs ADD COLUMN variant_id TEXT REFERENCES variants(id) ON DELETE CASCADE;
      ALTER TABLE render_jobs ADD COLUMN batch_id TEXT REFERENCES batches(id) ON DELETE CASCADE;
    `,
  },
  {
    version: 3,
    name: "evidence-traceability",
    sql: `
      CREATE TABLE IF NOT EXISTS analysis_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        provider_id TEXT,
        model TEXT NOT NULL DEFAULT '',
        prompt_version TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        summary TEXT,
        raw_response_excerpt TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_analysis_runs_asset ON analysis_runs(asset_id, created_at);

      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        frame_path TEXT,
        confidence TEXT NOT NULL DEFAULT 'medium',
        source TEXT NOT NULL DEFAULT 'local',
        payload_safe TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (end_ms > start_ms),
        CHECK (start_ms >= 0)
      );
      CREATE INDEX IF NOT EXISTS idx_evidence_asset ON evidence(asset_id, start_ms);
      CREATE INDEX IF NOT EXISTS idx_evidence_project ON evidence(project_id);

      ALTER TABLE candidates ADD COLUMN evidence_status TEXT NOT NULL DEFAULT 'inferred';
      ALTER TABLE candidates ADD COLUMN analysis_run_id TEXT REFERENCES analysis_runs(id) ON DELETE SET NULL;
      UPDATE candidates SET evidence_status = 'manual' WHERE source = 'manual';
      CREATE INDEX IF NOT EXISTS idx_candidates_evidence ON candidates(project_id, evidence_status);
    `,
  },
  {
    version: 4,
    name: "variant-composition",
    sql: `
      ALTER TABLE variant_segments ADD COLUMN start_ms INTEGER;
      ALTER TABLE variant_segments ADD COLUMN end_ms INTEGER;

      CREATE TABLE IF NOT EXISTS variant_plan_versions (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        segments TEXT NOT NULL DEFAULT '[]',
        label TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(variant_id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_variant_versions_variant ON variant_plan_versions(variant_id, version);

      ALTER TABLE batches ADD COLUMN platform TEXT NOT NULL DEFAULT 'generic';
      ALTER TABLE batches ADD COLUMN aspect_ratio TEXT NOT NULL DEFAULT 'original';
      ALTER TABLE batches ADD COLUMN render_preset TEXT NOT NULL DEFAULT '{}';
    `,
  },
  {
    version: 5,
    name: "render-pause-resume",
    sql: `
      ALTER TABLE render_jobs ADD COLUMN pause_requested INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_render_jobs_status ON render_jobs(project_id, status);
    `,
  },
  {
    version: 6,
    name: "project-rights-confirmation",
    sql: `
      ALTER TABLE projects ADD COLUMN rights_confirmed_at TEXT;
      ALTER TABLE projects ADD COLUMN rights_scope TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 7,
    name: "approval-audit-fields",
    sql: `
      ALTER TABLE approvals ADD COLUMN reviewer_label TEXT;
    `,
  },
  {
    version: 8,
    name: "api-cost-tracking",
    sql: `
      ALTER TABLE providers ADD COLUMN input_price_per_million REAL;
      ALTER TABLE providers ADD COLUMN output_price_per_million REAL;
      ALTER TABLE analysis_runs ADD COLUMN input_tokens INTEGER;
      ALTER TABLE analysis_runs ADD COLUMN output_tokens INTEGER;
      ALTER TABLE analysis_runs ADD COLUMN estimated_cost_usd REAL;
    `,
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`);

  db.exec(`CREATE TABLE IF NOT EXISTS _migration_lock (id INTEGER PRIMARY KEY CHECK (id = 1))`);
  const lockRow = db.prepare("SELECT count(*) as c FROM _migration_lock").get() as { c: number };
  if (lockRow.c === 0) {
    db.prepare("INSERT INTO _migration_lock (id) VALUES (1)").run();
  }

  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version)
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const apply = () => {
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)").run(
        migration.version,
        migration.name
      );
    };
    apply();
  }
}

