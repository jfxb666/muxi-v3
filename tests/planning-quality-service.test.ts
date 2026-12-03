import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

import { buildQualityBaseline, computeQualityMetrics } from "../src/main/services/planning-quality-service";

const BATCH_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("SPEC-05 planning quality metrics", () => {
  beforeEach(() => {
    state.db = new DatabaseSync(":memory:");
    runMigrations(state.db);
    state.db.prepare(
      "INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)"
    ).run(PROJECT_ID, "质量基线项目", "/tmp/quality-project");
    state.db.prepare(
      `INSERT INTO batches (id, project_id, name, target_count, min_count, max_count,
        duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(BATCH_ID, PROJECT_ID, "基线批次", 2, 1, 3, 30, 300, "medium", 0.65);
  });

  afterEach(() => {
    state.db?.close();
    state.db = null;
  });

  it("scores hook evidence, suspense ending and density from segment data", () => {
    const rows = [
      { variant_id: "v1", start_ms: 0, end_ms: 60_000, role: "hook", candidate_id: "c1", evidence_status: "verified", thread_type: "suspense", ending_thread_type: null, asset_id: "a1" },
      { variant_id: "v1", start_ms: 60_000, end_ms: 180_000, role: "body", candidate_id: "", evidence_status: "continuous", thread_type: null, ending_thread_type: null, asset_id: "a2" },
    ];
    const metrics = computeQualityMetrics("v1", rows, [{ id: "v1", rows }]);
    expect(metrics.hookEvidence).toBe(1);
    expect(metrics.endingSuspense).toBe(0);
    expect(metrics.maxSimilarity).toBe(0);
    expect(metrics.densityPerMinute).toBeGreaterThan(0);
    expect(metrics.durationMs).toBe(180_000);
  });

  it("marks missing hook evidence as zero", () => {
    const rows = [
      { variant_id: "v1", start_ms: 0, end_ms: 60_000, role: "hook", candidate_id: "c1", evidence_status: "", thread_type: null, ending_thread_type: null, asset_id: "a1" },
    ];
    const metrics = computeQualityMetrics("v1", rows, [{ id: "v1", rows }]);
    expect(metrics.hookEvidence).toBe(0);
  });

  it("builds a baseline from the real variants and variant_segments tables", () => {
    for (const id of ["v1", "v2"]) {
      state.db!.prepare(
        "INSERT INTO assets (id, project_id, source_path) VALUES (?, ?, ?)"
      ).run(`asset-${id}`, PROJECT_ID, `/tmp/quality-project/${id}.mp4`);
      state.db!.prepare(
        "INSERT INTO variants (id, batch_id, strategy_type, title) VALUES (?, ?, ?, ?)"
      ).run(id, BATCH_ID, "story", `方案 ${id}`);
      state.db!.prepare(
        `INSERT INTO variant_segments (id, variant_id, asset_id, order_index, role, start_ms, end_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(`seg-${id}`, id, `asset-${id}`, 0, "hook", 0, 90_000);
    }

    const baseline = buildQualityBaseline(BATCH_ID);
    expect(baseline.variantCount).toBe(2);
    expect(baseline.metrics).toHaveLength(2);
    expect(baseline.averages.hookEvidence).toBe(1);
    expect(baseline.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("does not double-count duration when a candidate has multiple story threads", () => {
    const variantId = "v-multi";
    state.db!.prepare("INSERT INTO assets (id, project_id, source_path) VALUES (?, ?, ?)")
      .run("asset-multi", PROJECT_ID, "/tmp/quality-project/multi.mp4");
    state.db!.prepare("INSERT INTO variants (id, batch_id, strategy_type) VALUES (?, ?, ?)")
      .run(variantId, BATCH_ID, "story");
    state.db!.prepare("INSERT INTO candidates (id, project_id, asset_id, start_ms, end_ms) VALUES (?, ?, ?, ?, ?)")
      .run("cand-multi", PROJECT_ID, "asset-multi", 0, 60_000);
    state.db!.prepare(
      `INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, start_ms, end_ms)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run("seg-multi", variantId, "cand-multi", 0, 0, 60_000);
    state.db!.prepare(
      `INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, title)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run("event-multi", PROJECT_ID, "asset-multi", 1, 0, 60_000, 0, "多线事件");
    const roleByThread: Record<string, string> = { suspense: "ending", conflict: "supporting" };
    for (const thread of ["suspense", "conflict"]) {
      state.db!.prepare("INSERT INTO story_threads (id, project_id, thread_type, title) VALUES (?, ?, ?, ?)")
        .run(`thread-${thread}`, PROJECT_ID, thread, thread);
      state.db!.prepare(
        `INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, thread_id, link_role)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(`link-${thread}`, PROJECT_ID, "cand-multi", "event-multi", `thread-${thread}`, roleByThread[thread]);
    }

    const baseline = buildQualityBaseline(BATCH_ID);
    const metric = baseline.metrics.find((row) => row.variantId === variantId);
    expect(metric?.durationMs).toBe(60_000);
    expect(metric?.endingSuspense).toBe(1);
  });

  it("returns an empty baseline without dividing by zero", () => {
    const baseline = buildQualityBaseline(BATCH_ID);
    expect(baseline.variantCount).toBe(0);
    expect(Number.isFinite(baseline.averages.densityPerMinute)).toBe(true);
  });
});
