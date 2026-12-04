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
  {
    version: 9,
    name: "project-scan-provider-models-exports",
    sql: `
      CREATE TABLE IF NOT EXISTS project_scan_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        root_path TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        mode TEXT NOT NULL DEFAULT 'incremental',
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        discovered_count INTEGER NOT NULL DEFAULT 0,
        imported_count INTEGER NOT NULL DEFAULT 0,
        updated_count INTEGER NOT NULL DEFAULT 0,
        skipped_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        processed_count INTEGER NOT NULL DEFAULT 0,
        current_path TEXT,
        error_message TEXT,
        started_at TEXT,
        finished_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_scan_project ON project_scan_runs(project_id, created_at DESC);

      ALTER TABLE assets ADD COLUMN source_mtime_ms INTEGER;
      ALTER TABLE assets ADD COLUMN thumbnail_path TEXT;
      ALTER TABLE assets ADD COLUMN last_scanned_at TEXT;
      ALTER TABLE assets ADD COLUMN scan_run_id TEXT;

      CREATE TABLE IF NOT EXISTS provider_models (
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        display_name TEXT,
        source TEXT NOT NULL DEFAULT 'api',
        fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (provider_id, model_id)
      );

      CREATE TABLE IF NOT EXISTS provider_tests (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
        model_id TEXT,
        kind TEXT NOT NULL,
        ok INTEGER NOT NULL,
        latency_ms INTEGER,
        http_status INTEGER,
        error_code TEXT,
        error_summary TEXT,
        response_excerpt TEXT,
        usage_json TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_provider_tests ON provider_tests(provider_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS export_records (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        render_job_id TEXT NOT NULL REFERENCES render_jobs(id) ON DELETE CASCADE,
        variant_id TEXT,
        source_path TEXT NOT NULL,
        target_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        format TEXT NOT NULL DEFAULT 'mp4',
        params_json TEXT,
        status TEXT NOT NULL DEFAULT 'exported',
        file_size_bytes INTEGER,
        content_hash TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_exports_project ON export_records(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_exports_render ON export_records(render_job_id);
    `,
  },
  {
    version: 10,
    name: "batch-api-budget",
    sql: `
      ALTER TABLE batches ADD COLUMN api_budget_usd REAL
        CHECK (api_budget_usd IS NULL OR (api_budget_usd >= 0 AND api_budget_usd <= 10000));
    `,
  },
  {
    version: 11,
    name: "approval-qa-binding",
    sql: `
      ALTER TABLE approvals ADD COLUMN qa_report_id TEXT REFERENCES qa_reports(id) ON DELETE SET NULL;
      ALTER TABLE approvals ADD COLUMN invalidated_at TEXT;
      ALTER TABLE approvals ADD COLUMN invalidated_reason TEXT;
      UPDATE approvals
         SET qa_report_id = (
           SELECT q.id
             FROM qa_reports q
            WHERE q.render_job_id = approvals.render_job_id
              AND q.overall_status <> 'failed'
              AND q.created_at <= approvals.created_at
            ORDER BY q.created_at DESC
            LIMIT 1
         )
       WHERE qa_report_id IS NULL AND decision = 'approved';
      CREATE INDEX IF NOT EXISTS idx_approvals_valid
        ON approvals(render_job_id, invalidated_at, created_at DESC);
    `,
  },
  {
    version: 12,
    name: "agent-workflow-persistence",
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        workflow_id TEXT NOT NULL,
        workflow_version TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        definition_json TEXT NOT NULL,
        current_stage_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_project ON workflow_runs(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_status ON workflow_runs(status, updated_at);
      CREATE TABLE IF NOT EXISTS workflow_stages (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        stage_id TEXT NOT NULL,
        title TEXT NOT NULL,
        stage_order INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        definition_json TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0,
        started_at TEXT,
        finished_at TEXT,
        error TEXT,
        validation_json TEXT,
        UNIQUE(run_id, stage_id),
        UNIQUE(run_id, stage_order)
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_stages_status ON workflow_stages(run_id, status, stage_order);
      CREATE TABLE IF NOT EXISTS workflow_artifacts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        stage_id TEXT NOT NULL,
        artifact_key TEXT NOT NULL,
        uri TEXT NOT NULL,
        media_type TEXT NOT NULL,
        sha256 TEXT,
        source_fingerprint TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY(run_id, stage_id) REFERENCES workflow_stages(run_id, stage_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_artifacts_stage ON workflow_artifacts(run_id, stage_id);
      CREATE TABLE IF NOT EXISTS workflow_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        stage_id TEXT,
        message TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(run_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_events_run_sequence ON workflow_events(run_id, sequence);
    `,
  },
  {
    version: 13,
    name: "agent-run-persistence",
    sql: `
      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        tool TEXT NOT NULL,
        status TEXT NOT NULL,
        progress REAL NOT NULL DEFAULT 0,
        current_step TEXT NOT NULL,
        result_json TEXT,
        error TEXT,
        linked_scan_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_runs(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status, updated_at);
      CREATE TABLE IF NOT EXISTS agent_run_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        message TEXT NOT NULL,
        progress REAL,
        created_at TEXT NOT NULL,
        UNIQUE(run_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_run_events_run_sequence ON agent_run_events(run_id, sequence);
    `,
  },
  {
    version: 14,
    name: "workflow-artifact-integrity-cache",
    sql: `
      ALTER TABLE workflow_artifacts ADD COLUMN stage_config_hash TEXT;
      ALTER TABLE workflow_artifacts ADD COLUMN producer_version TEXT;
      ALTER TABLE workflow_artifacts ADD COLUMN size_bytes INTEGER;
      ALTER TABLE workflow_artifacts ADD COLUMN verified_at TEXT;
      DELETE FROM workflow_artifacts
       WHERE id IN (
         SELECT older.id
           FROM workflow_artifacts older
           JOIN workflow_artifacts newer
             ON newer.run_id = older.run_id
            AND newer.stage_id = older.stage_id
            AND newer.artifact_key = older.artifact_key
            AND (newer.created_at > older.created_at OR (newer.created_at = older.created_at AND newer.id > older.id))
       );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_artifacts_unique_key
        ON workflow_artifacts(run_id, stage_id, artifact_key);
      CREATE INDEX IF NOT EXISTS idx_workflow_artifacts_cache
        ON workflow_artifacts(run_id, stage_id, artifact_key, source_fingerprint, stage_config_hash, producer_version);
    `,
  },

  {
    version: 15,
    name: "workflow-analysis-idempotency",
    sql: `
      ALTER TABLE analysis_runs ADD COLUMN workflow_run_id TEXT REFERENCES workflow_runs(id) ON DELETE SET NULL;
      ALTER TABLE analysis_runs ADD COLUMN workflow_source_fingerprint TEXT;
      ALTER TABLE analysis_runs ADD COLUMN workflow_config_hash TEXT;
      CREATE INDEX IF NOT EXISTS idx_analysis_runs_workflow_reuse
        ON analysis_runs(workflow_run_id, asset_id, workflow_source_fingerprint, workflow_config_hash, status);
    `,
  },

  {
    version: 16,
    name: "workflow-render-job-links",
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_render_jobs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        workflow_run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        workflow_stage_id TEXT NOT NULL REFERENCES workflow_stages(id) ON DELETE CASCADE,
        stage_key TEXT NOT NULL,
        render_job_id TEXT NOT NULL UNIQUE REFERENCES render_jobs(id) ON DELETE CASCADE,
        idempotency_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_render_jobs_stage
        ON workflow_render_jobs(workflow_run_id, workflow_stage_id);
      CREATE INDEX IF NOT EXISTS idx_workflow_render_jobs_project
        ON workflow_render_jobs(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_workflow_render_jobs_job
        ON workflow_render_jobs(render_job_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_render_jobs_idempotency
        ON workflow_render_jobs(workflow_run_id, workflow_stage_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `,
  },
  {
    version: 17,
    name: "batch-duration-tolerance",
    sql: `
      ALTER TABLE batches ADD COLUMN duration_tolerance_sec INTEGER NOT NULL DEFAULT 30
        CHECK (duration_tolerance_sec >= 0 AND duration_tolerance_sec <= 600);
    `,
  },
  {
    version: 18,
    name: "story-knowledge-graph",
    sql: `
      CREATE TABLE IF NOT EXISTS story_entities (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'place', 'organization', 'object', 'unknown')),
        name TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        description TEXT NOT NULL DEFAULT '',
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
        review_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (review_status IN ('inferred', 'needs_review', 'human_confirmed', 'rejected')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_story_entities_project ON story_entities(project_id, entity_type, canonical_name);

      CREATE TABLE IF NOT EXISTS story_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        episode_order INTEGER NOT NULL CHECK (episode_order >= 0),
        source_start_ms INTEGER NOT NULL CHECK (source_start_ms >= 0),
        source_end_ms INTEGER NOT NULL CHECK (source_end_ms > source_start_ms),
        event_order INTEGER NOT NULL CHECK (event_order >= 0),
        event_type TEXT NOT NULL DEFAULT 'plot',
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
        review_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (review_status IN ('inferred', 'needs_review', 'human_confirmed', 'rejected')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_story_events_timeline ON story_events(project_id, episode_order, source_start_ms, event_order);
      CREATE INDEX IF NOT EXISTS idx_story_events_asset ON story_events(source_asset_id, source_start_ms);

      CREATE TABLE IF NOT EXISTS story_relations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        subject_entity_id TEXT NOT NULL REFERENCES story_entities(id) ON DELETE CASCADE,
        object_entity_id TEXT NOT NULL REFERENCES story_entities(id) ON DELETE CASCADE,
        relation_type TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
        review_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (review_status IN ('inferred', 'needs_review', 'human_confirmed', 'rejected')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (subject_entity_id <> object_entity_id)
      );
      CREATE INDEX IF NOT EXISTS idx_story_relations_project ON story_relations(project_id, relation_type);

      CREATE TABLE IF NOT EXISTS story_event_participants (
        event_id TEXT NOT NULL REFERENCES story_events(id) ON DELETE CASCADE,
        entity_id TEXT NOT NULL REFERENCES story_entities(id) ON DELETE CASCADE,
        participant_role TEXT NOT NULL DEFAULT 'participant',
        PRIMARY KEY(event_id, entity_id, participant_role)
      );
      CREATE INDEX IF NOT EXISTS idx_story_event_participants_entity ON story_event_participants(entity_id);

      CREATE TABLE IF NOT EXISTS story_event_links (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        from_event_id TEXT NOT NULL REFERENCES story_events(id) ON DELETE CASCADE,
        to_event_id TEXT NOT NULL REFERENCES story_events(id) ON DELETE CASCADE,
        link_type TEXT NOT NULL CHECK (link_type IN ('causes', 'precedes', 'enables', 'reveals', 'contradicts', 'related')),
        description TEXT NOT NULL DEFAULT '',
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
        review_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (review_status IN ('inferred', 'needs_review', 'human_confirmed', 'rejected')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (from_event_id <> to_event_id),
        UNIQUE(from_event_id, to_event_id, link_type)
      );
      CREATE INDEX IF NOT EXISTS idx_story_event_links_project ON story_event_links(project_id, link_type);

      CREATE TABLE IF NOT EXISTS story_threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        thread_type TEXT NOT NULL CHECK (thread_type IN ('conflict', 'emotion', 'suspense')),
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
        review_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (review_status IN ('inferred', 'needs_review', 'human_confirmed', 'rejected')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_story_threads_project ON story_threads(project_id, thread_type);

      CREATE TABLE IF NOT EXISTS story_thread_events (
        thread_id TEXT NOT NULL REFERENCES story_threads(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL REFERENCES story_events(id) ON DELETE CASCADE,
        order_index INTEGER NOT NULL CHECK (order_index >= 0),
        event_role TEXT NOT NULL DEFAULT 'develops',
        PRIMARY KEY(thread_id, event_id),
        UNIQUE(thread_id, order_index)
      );

      CREATE TABLE IF NOT EXISTS story_evidence_links (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        owner_type TEXT NOT NULL CHECK (owner_type IN ('entity', 'relation', 'event', 'event_link', 'thread')),
        owner_id TEXT NOT NULL,
        evidence_id TEXT NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
        evidence_role TEXT NOT NULL DEFAULT 'supports',
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(owner_type, owner_id, evidence_id, evidence_role)
      );
      CREATE INDEX IF NOT EXISTS idx_story_evidence_owner ON story_evidence_links(owner_type, owner_id);
      CREATE INDEX IF NOT EXISTS idx_story_evidence_project ON story_evidence_links(project_id, evidence_id);
    `,
  },
  {
    version: 19,
    name: "candidate-story-evidence-links",
    sql: `
      CREATE TABLE IF NOT EXISTS candidate_story_links (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL REFERENCES story_events(id) ON DELETE CASCADE,
        thread_id TEXT REFERENCES story_threads(id) ON DELETE SET NULL,
        link_role TEXT NOT NULL CHECK (link_role IN ('hook', 'body', 'ending', 'supporting')),
        confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
        review_status TEXT NOT NULL DEFAULT 'needs_review' CHECK (review_status IN ('inferred', 'needs_review', 'human_confirmed', 'rejected')),
        rationale TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(candidate_id, event_id, link_role)
      );
      CREATE INDEX IF NOT EXISTS idx_candidate_story_project ON candidate_story_links(project_id, link_role, review_status);
      CREATE INDEX IF NOT EXISTS idx_candidate_story_event ON candidate_story_links(event_id, link_role);
    `,
  },
  {
    version: 20,
    name: "template-and-outro-library",
    sql: `
      CREATE TABLE IF NOT EXISTS presentation_templates (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        asset_path TEXT NOT NULL,
        asset_kind TEXT NOT NULL CHECK (asset_kind IN ('image', 'video')),
        content_tags_json TEXT NOT NULL DEFAULT '[]',
        definition_json TEXT NOT NULL DEFAULT '{}',
        variables_json TEXT NOT NULL DEFAULT '[{"key":"project_name","source":"project.name"}]',
        display_mode TEXT NOT NULL DEFAULT 'persistent' CHECK (display_mode = 'persistent'),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_presentation_templates_scope ON presentation_templates(project_id, enabled, name);

      CREATE TABLE IF NOT EXISTS outro_library (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        content_text TEXT NOT NULL DEFAULT '',
        asset_path TEXT,
        asset_kind TEXT NOT NULL DEFAULT 'text' CHECK (asset_kind IN ('text', 'image', 'video')),
        content_tags_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (length(trim(content_text)) > 0 OR asset_path IS NOT NULL)
      );
      CREATE INDEX IF NOT EXISTS idx_outro_library_scope ON outro_library(project_id, enabled, name);

      CREATE TABLE IF NOT EXISTS batch_template_selections (
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        template_id TEXT NOT NULL REFERENCES presentation_templates(id) ON DELETE RESTRICT,
        assignment_strategy TEXT NOT NULL DEFAULT 'balanced_rotation',
        selection_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(batch_id, template_id)
      );
      CREATE TABLE IF NOT EXISTS batch_outro_selections (
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        outro_id TEXT NOT NULL REFERENCES outro_library(id) ON DELETE RESTRICT,
        assignment_strategy TEXT NOT NULL DEFAULT 'balanced_rotation',
        selection_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(batch_id, outro_id)
      );

      CREATE TABLE IF NOT EXISTS variant_template_assignments (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        template_id TEXT NOT NULL REFERENCES presentation_templates(id) ON DELETE RESTRICT,
        assignment_strategy TEXT NOT NULL,
        assignment_order INTEGER NOT NULL DEFAULT 0,
        template_version INTEGER NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(variant_id, template_id)
      );
      CREATE INDEX IF NOT EXISTS idx_variant_template_assignments_variant ON variant_template_assignments(variant_id, assignment_order);

      CREATE TABLE IF NOT EXISTS variant_outro_assignments (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL UNIQUE REFERENCES variants(id) ON DELETE CASCADE,
        outro_id TEXT NOT NULL REFERENCES outro_library(id) ON DELETE RESTRICT,
        assignment_strategy TEXT NOT NULL,
        outro_version INTEGER NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_variant_outro_assignments_outro ON variant_outro_assignments(outro_id);
    `,
  },
  {
    version: 21,
    name: "variant-planning-runs",
    sql: `
      CREATE TABLE IF NOT EXISTS variant_plan_runs (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
        planner_type TEXT NOT NULL CHECK (planner_type IN ('standard', 'story-aware')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_variant_plan_runs_batch ON variant_plan_runs(batch_id, created_at);
      ALTER TABLE variants ADD COLUMN plan_run_id TEXT REFERENCES variant_plan_runs(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_variants_plan_run ON variants(plan_run_id);
    `,
  },
  {
    version: 22,
    name: "developer-agent-audit",
    sql: `
      CREATE TABLE IF NOT EXISTS agent_developer_audit (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL CHECK (action IN ('workspace_selected', 'file_read', 'patch_staged', 'patch_applied', 'patch_apply_partial_failure', 'check_run')),
        workspace_path TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_agent_developer_audit_workspace ON agent_developer_audit(workspace_path, created_at);
      CREATE TABLE IF NOT EXISTS agent_developer_workspace (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        workspace_path TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },

  {
    version: 23,
    name: "agent-conversation-history",
    sql: `
      CREATE TABLE IF NOT EXISTS agent_conversations (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('production_portfolio', 'production_project', 'developer')),
        context_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(scope, context_hash)
      );
      CREATE TABLE IF NOT EXISTS agent_conversation_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(conversation_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS idx_agent_conversation_messages_recent
        ON agent_conversation_messages(conversation_id, sequence DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_conversations_updated
        ON agent_conversations(scope, updated_at DESC);
    `,
  },

  {
    version: 24,
    name: "agent-model-usage",
    sql: `
      CREATE TABLE IF NOT EXISTS agent_usage_events (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('production_portfolio', 'production_project', 'developer')),
        context_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        prompt_tokens INTEGER CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
        completion_tokens INTEGER CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
        input_price_per_million REAL CHECK (input_price_per_million IS NULL OR input_price_per_million >= 0),
        output_price_per_million REAL CHECK (output_price_per_million IS NULL OR output_price_per_million >= 0),
        estimated_cost_usd REAL CHECK (estimated_cost_usd IS NULL OR estimated_cost_usd >= 0),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_usage_created ON agent_usage_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_usage_scope_role ON agent_usage_events(scope, role, created_at DESC);
    `,
  },
  {
    version: 25,
    name: "batches_reuse_limits",
    sql: `
      -- 复用上限是产品规则（同一开头/结尾通常不超过 3 次），必须是批次配置而不是散落的硬编码。
      ALTER TABLE batches ADD COLUMN max_hook_reuse INTEGER NOT NULL DEFAULT 3 CHECK (max_hook_reuse >= 1);
      ALTER TABLE batches ADD COLUMN max_ending_reuse INTEGER NOT NULL DEFAULT 3 CHECK (max_ending_reuse >= 1);
    `,
  },
  {
    version: 26,
    name: "variant_segment_assets",
    sql: `
      -- 连续成片模型（SPEC-09）：一条方案是"从 A 点连续播到 B 点"，跨集时中间各集是整集原片，
      -- 它们不属于任何"高光候选"。因此片段必须以素材为主键（asset_id），candidate_id 只对首尾
      -- 两段（钩子/结尾）有意义，中间整集段允许为空。
      CREATE TABLE variant_segments_v26 (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        candidate_id TEXT REFERENCES candidates(id) ON DELETE SET NULL,
        asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
        order_index INTEGER NOT NULL,
        role TEXT NOT NULL DEFAULT 'body',
        start_ms INTEGER,
        end_ms INTEGER
      );
      INSERT INTO variant_segments_v26 (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms)
      SELECT vs.id, vs.variant_id, vs.candidate_id,
             (SELECT c.asset_id FROM candidates c WHERE c.id = vs.candidate_id),
             vs.order_index, vs.role, vs.start_ms, vs.end_ms
      FROM variant_segments vs;
      DROP TABLE variant_segments;
      ALTER TABLE variant_segments_v26 RENAME TO variant_segments;
      CREATE INDEX IF NOT EXISTS idx_variant_segments_variant ON variant_segments(variant_id);
    `,
  },
  {
    version: 27,
    name: "agent-tool-metrics-and-action-journal",
    sql: `
      -- 指标埋点：记录生产 Agent 每次只读工具调用的结果与耗时，
      -- 便于回答"这个智能体到底有没有在干活"。只存哈希后的上下文，不存项目路径。
      CREATE TABLE IF NOT EXISTS agent_tool_metrics (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('production_project', 'production_portfolio', 'developer')),
        context_hash TEXT NOT NULL,
        tool TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'rejected', 'error')),
        error_code TEXT,
        duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
        round INTEGER NOT NULL DEFAULT 0 CHECK (round >= 0),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tool_metrics_tool ON agent_tool_metrics(tool, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_tool_metrics_created ON agent_tool_metrics(created_at DESC);

      -- 写入台账：每次由 Agent 真实写入本机数据的任务记一条，撤销时以此为准。
      -- summary 保存可核对的计数与写入水位，audit 保存撤销规则所需的定位信息。
      CREATE TABLE IF NOT EXISTS agent_action_journal (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        tool TEXT NOT NULL CHECK (tool IN ('scan_project', 'prepare_local_evidence')),
        status TEXT NOT NULL CHECK (status IN ('applied', 'undone')),
        summary_json TEXT NOT NULL DEFAULT '{}',
        audit_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        undone_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_action_journal_project
        ON agent_action_journal(project_id, created_at DESC);
    `,
  },
  {
    version: 28,
    name: "batch-quality-report",
    sql: `
      -- SPEC-05 质量闭环：策划落地时把当次的基线快照与门槛判定一起写进批次，
      -- 之后素材/剧情线改动也不会改写"当时到底过没过"这条历史结论。
      ALTER TABLE batches ADD COLUMN quality_report TEXT NOT NULL DEFAULT '{}';

      -- 单集方案（首尾落在同一集）在 variant_segments 里只有一段、按 hook 记一条，
      -- 结尾候选的身份因此丢失：endingSuspense 恒为 0、结尾复用上限也数不到它。
      -- 连续校验又不允许把同一集拆成两段，所以结尾身份只能单独记一列。
      ALTER TABLE variants ADD COLUMN ending_candidate_id TEXT REFERENCES candidates(id) ON DELETE SET NULL;

      -- 回填多段方案（末段 role='ending'）的结尾身份；单段方案无从推断，留空由读取方回退到末段候选。
      UPDATE variants SET ending_candidate_id = (
        SELECT vs.candidate_id FROM variant_segments vs
         WHERE vs.variant_id = variants.id AND vs.candidate_id IS NOT NULL
         ORDER BY vs.order_index DESC LIMIT 1
      )
      WHERE (SELECT COUNT(*) FROM variant_segments vs WHERE vs.variant_id = variants.id) > 1;
    `,
  },
  {
    version: 29,
    name: "app-settings",
    sql: `
      -- 应用级键值配置（非项目级）。目前只有两处使用：自动调度开关、引导进度。
      -- 单独建表而不是加布尔列，是因为后续每加一个开关都要改表结构；
      -- 键名在写入方集中定义（settings-service 的 SETTING_KEYS），不做任意键开放。
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    version: 30,
    name: "edit-plan-and-dual-delivery",
    sql: `
      -- v30：CEP（Canonical Edit Plan）+ MP4/剪映双交付（SPEC-10）。
      -- 语义列只 INSERT；status 类列允许 UPDATE。唯一版本号靠表达式索引（variant_id 可空）。
      CREATE TABLE IF NOT EXISTS edit_plans (
        id                   TEXT PRIMARY KEY,
        project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        batch_id             TEXT REFERENCES batches(id) ON DELETE SET NULL,
        variant_id           TEXT REFERENCES variants(id) ON DELETE CASCADE,
        schema_version       INTEGER NOT NULL,
        plan_version         INTEGER NOT NULL,
        spec_sha256          TEXT NOT NULL,
        spec_json            TEXT NOT NULL,
        envelope_json        TEXT NOT NULL,
        expected_duration_ms INTEGER NOT NULL,
        status               TEXT NOT NULL CHECK (status IN ('draft','validated','rejected','locked','superseded')),
        validation_json      TEXT,
        validated_at         TEXT,
        locked_at            TEXT,
        supersedes_plan_id   TEXT REFERENCES edit_plans(id) ON DELETE SET NULL,
        created_by           TEXT NOT NULL,
        created_at           TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_edit_plans_project ON edit_plans(project_id, status);
      CREATE INDEX IF NOT EXISTS idx_edit_plans_spec ON edit_plans(spec_sha256);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_edit_plans_version
        ON edit_plans(project_id, ifnull(variant_id, ''), plan_version);

      -- 草稿目录是文件系统对象：一个路径只能属于一个 plan，跨 plan 复用会让 quarantine 判断串味。
      CREATE TABLE IF NOT EXISTS draft_exports (
        id                 TEXT PRIMARY KEY,
        project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        edit_plan_id       TEXT NOT NULL REFERENCES edit_plans(id) ON DELETE CASCADE,
        draft_name         TEXT NOT NULL,
        draft_path         TEXT NOT NULL,
        main_timeline_id   TEXT NOT NULL,
        timeline_count     INTEGER NOT NULL,
        sidecar_sha256     TEXT,
        capcut_cli_version TEXT NOT NULL,
        jianying_support   TEXT,
        lint_exit_code     INTEGER,
        checks_json        TEXT,
        quarantined_path   TEXT,
        generated_at       TEXT NOT NULL,
        created_at         TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_draft_exports_path ON draft_exports(draft_path);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_draft_exports_plan_path ON draft_exports(edit_plan_id, draft_path);
      CREATE INDEX IF NOT EXISTS idx_draft_exports_plan ON draft_exports(edit_plan_id);

      CREATE TABLE IF NOT EXISTS delivery_jobs (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        edit_plan_id    TEXT NOT NULL REFERENCES edit_plans(id) ON DELETE CASCADE,
        target          TEXT NOT NULL CHECK (target IN ('mp4','jianying')),
        delivery_key    TEXT NOT NULL UNIQUE,
        spec_sha256     TEXT NOT NULL,
        profile_version INTEGER NOT NULL,
        status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','verifying','succeeded','failed','cancelled')),
        mode            TEXT NOT NULL DEFAULT 'ensure' CHECK (mode IN ('ensure','recreate')),
        attempt         INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
        max_attempts    INTEGER NOT NULL DEFAULT 3,
        render_job_id   TEXT REFERENCES render_jobs(id) ON DELETE SET NULL,
        draft_export_id TEXT REFERENCES draft_exports(id) ON DELETE SET NULL,
        checks_json     TEXT,
        error_code      TEXT,
        error_message   TEXT,
        started_at      TEXT,
        finished_at     TEXT,
        heartbeat_at    TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
        -- 表级约束必须放在列定义之后：SQLite 只在这个位置解析 table constraint。
        -- 子行在任务创建时还不存在（mp4 的 render_job_id 是执行完才回填的），
        -- 所以这里只约束"不能串类型"，至于"终态必须挂上子行"由服务层在 settle 里保证。
        CHECK (attempt <= max_attempts),
        CHECK (NOT (target = 'mp4' AND draft_export_id IS NOT NULL)),
        CHECK (NOT (target = 'jianying' AND render_job_id IS NOT NULL))
      );
      CREATE INDEX IF NOT EXISTS idx_delivery_jobs_plan ON delivery_jobs(edit_plan_id, target);
      CREATE INDEX IF NOT EXISTS idx_delivery_jobs_status ON delivery_jobs(status, updated_at);

      CREATE TABLE IF NOT EXISTS delivery_events (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        delivery_job_id TEXT NOT NULL REFERENCES delivery_jobs(id) ON DELETE CASCADE,
        kind            TEXT NOT NULL,
        schema_version  INTEGER NOT NULL DEFAULT 1,
        payload_json    TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_delivery_events_job ON delivery_events(delivery_job_id, created_at);

      -- MP4 交付引用 CEP（可空：历史 render_jobs 不回填，QA 走既有 14 项规则）。
      ALTER TABLE render_jobs ADD COLUMN edit_plan_id TEXT REFERENCES edit_plans(id) ON DELETE SET NULL;
      ALTER TABLE qa_reports ADD COLUMN edit_plan_id TEXT REFERENCES edit_plans(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_qa_reports_edit_plan ON qa_reports(edit_plan_id);
      CREATE INDEX IF NOT EXISTS idx_render_jobs_edit_plan ON render_jobs(edit_plan_id);
    `,
  },
  {
    version: 31,
    name: "reclaim-audit-trail",
    sql: `
      -- v31：清理审计（SPEC-10 §25.118）。
      -- 清理是唯一不可回滚的操作，所以「谁在什么时候删了哪几项」必须留痕；
      -- 只记结论不记文件内容，路径按原样存（归一化留给查询方）。
      CREATE TABLE IF NOT EXISTS reclaim_records (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        -- 被确认的那份清单指纹；事后可据此核对「删的是不是他看过的那批」。
        list_token TEXT NOT NULL,
        removed_count INTEGER NOT NULL,
        removed_bytes INTEGER NOT NULL,
        removed_json TEXT NOT NULL,
        refused_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reclaim_records_project
        ON reclaim_records(project_id, created_at DESC);
    `,
  },
  {
    version: 32,
    name: "reclaim-attribution",
    sql: `
      -- v32：清理的归因（SPEC-10 §25.136）。
      -- v31 只记「删了什么」，两台机器/两个账户共用一台机器时，
      -- 事后没人能说清那次删除是按谁的判断执行的。
      ALTER TABLE reclaim_records ADD COLUMN requested_by TEXT NOT NULL DEFAULT 'unknown';
      -- 同一份清单指纹只允许执行一次删除：重放同一 token 等于把已删的路径再删一遍。
      CREATE INDEX IF NOT EXISTS idx_reclaim_records_token
        ON reclaim_records(project_id, list_token);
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
    // C-06：单个 migration 的 SQL 执行与 schema_migrations 版本登记在同一事务中
    // 原子完成——失败时 DDL 与版本记录一起回滚，不会出现"半应用"状态。
    db.exec("BEGIN IMMEDIATE");
    try {
      // 事务内重读版本登记，避免 stale 集合在并发场景下重复应用。
      const alreadyApplied = db.prepare(
        "SELECT count(*) AS c FROM schema_migrations WHERE version = ?"
      ).get(migration.version) as { c: number };
      if (alreadyApplied.c > 0) {
        db.exec("ROLLBACK");
        continue;
      }
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)").run(
        migration.version,
        migration.name
      );
      db.exec("COMMIT");
      applied.add(migration.version);
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // 事务已不存在（例如 SQL 内部发生隐式提交），忽略回滚失败。
      }
      throw err;
    }
  }
}

