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

import { describeReviewImpact } from "../src/main/services/story-review-impact-service";

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("SPEC-04 review impact", () => {
  beforeEach(() => {
    state.db = new DatabaseSync(":memory:");
    runMigrations(state.db);
    state.db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)")
      .run(PROJECT_ID, "校正项目", "/tmp/review-impact");
    state.db.prepare("INSERT INTO assets (id, project_id, source_path) VALUES (?, ?, ?)")
      .run("asset-1", PROJECT_ID, "/tmp/review-impact/1.mp4");
    state.db.prepare("INSERT INTO candidates (id, project_id, asset_id, start_ms, end_ms) VALUES (?, ?, ?, ?, ?)")
      .run("cand-1", PROJECT_ID, "asset-1", 0, 30_000);
    state.db.prepare(
      `INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, title)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run("event-1", PROJECT_ID, "asset-1", 1, 0, 30_000, 0, "反转");
  });

  afterEach(() => {
    state.db?.close();
    state.db = null;
  });

  it("reports candidates linked to a confirmed event", () => {
    state.db!.prepare(
      `INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, link_role)
       VALUES (?, ?, ?, ?, ?)`
    ).run("link-1", PROJECT_ID, "cand-1", "event-1", "hook");

    const impact = describeReviewImpact(PROJECT_ID, "event", "event-1");
    expect(impact.affectedCandidates).toBe(1);
    expect(impact.affectedVariants).toBe(0);
    expect(impact.suggestion).toContain("高光候选");
  });

  it("counts variants that actually use the affected candidate", () => {
    state.db!.prepare(
      `INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, link_role)
       VALUES (?, ?, ?, ?, ?)`
    ).run("link-1", PROJECT_ID, "cand-1", "event-1", "hook");
    state.db!.prepare(
      "INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run("batch-1", PROJECT_ID, "批次", 1, 1, 1, 30, 60, "medium", 0.65);
    state.db!.prepare("INSERT INTO variants (id, batch_id, strategy_type) VALUES (?, ?, ?)")
      .run("variant-1", "batch-1", "story");
    state.db!.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, order_index) VALUES (?, ?, ?, ?)")
      .run("seg-1", "variant-1", "cand-1", 0);

    const impact = describeReviewImpact(PROJECT_ID, "candidate_link", "link-1");
    expect(impact.affectedCandidates).toBe(1);
    expect(impact.affectedVariants).toBe(1);
    expect(impact.suggestion).toContain("不会被覆盖");
  });

  it("honestly reports zero impact for indirect entity relations", () => {
    state.db!.prepare("INSERT INTO story_entities (id, project_id, entity_type, name, canonical_name) VALUES (?, ?, ?, ?, ?)")
      .run("entity-1", PROJECT_ID, "person", "主角", "主角");
    const impact = describeReviewImpact(PROJECT_ID, "entity", "entity-1");
    expect(impact.affectedCandidates).toBe(0);
    expect(impact.suggestion).toContain("间接关联");
  });

  it("rejects records from another project", () => {
    expect(() => describeReviewImpact(PROJECT_ID, "event", "missing")).toThrow(/不属于当前项目/);
  });
});
