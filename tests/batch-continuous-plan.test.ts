import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";

// SPEC-09：标准生成器也必须走连续模型——只挑"从哪一秒开始"，中间原样播下去。
const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

import { generateBatchPlan, listVariantSegments } from "../src/main/services/batch-service";
import { checkContinuousSegments, loadProjectSeries } from "../src/main/services/continuous-range";
import { validateVariant } from "../src/main/services/variant-validator";

const PROJECT_ID = "b1000000-1111-4111-8111-111111111111";
const BATCH_ID = "b1000000-2222-4222-8222-222222222222";
const EP1 = "b1000000-3333-4333-8333-333333333333";
const EP2 = "b1000000-4444-4444-8444-444444444444";
const HOOK = "b1000000-5555-4555-8555-555555555555";

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  state.db = db;

  db.prepare("INSERT INTO projects (id, name, root_path) VALUES (?, ?, ?)").run(PROJECT_ID, "连续成片", "C:\\tmp\\continuous");
  const insertAsset = db.prepare(
    "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 40000, 1080, 1920, 25, 1, 'available')"
  );
  insertAsset.run(EP1, PROJECT_ID, "C:\\tmp\\continuous\\ep01.mp4");
  insertAsset.run(EP2, PROJECT_ID, "C:\\tmp\\continuous\\ep02.mp4");
  db.prepare(
    "INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, review_status, evidence_status) VALUES (?, ?, ?, 5000, 20000, 'approved', 'verified')"
  ).run(HOOK, EP1, PROJECT_ID);
  db.prepare(
    "INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, strategy) VALUES (?, ?, '连续批次', 1, 1, 1, 60, 60, 0, '强钩子开场')"
  ).run(BATCH_ID, PROJECT_ID);
});

describe("series order", () => {
  it("keeps filename order when only a few episodes carry story events", () => {
    // 第 2 集没有剧情事件：若按 episode_order 排序，它会掉到末尾，于是 1→3 被误判成相邻。
    const EP3 = "b1000000-6666-4666-8666-666666666666";
    db.prepare(
      "INSERT INTO assets (id, project_id, source_path, duration_ms, width, height, fps, has_audio, availability_status) VALUES (?, ?, ?, 40000, 1080, 1920, 25, 1, 'available')"
    ).run(EP3, PROJECT_ID, "C:\\tmp\\continuous\\ep03.mp4");
    for (const [assetId, order] of [
      [EP1, 1],
      [EP3, 3],
    ] as const) {
      db.prepare(
        "INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, event_type, title, review_status) VALUES (?, ?, ?, ?, 0, 5000, 0, 'plot', '片段', 'human_confirmed')"
      ).run(`ev-${order}`, PROJECT_ID, assetId, order);
    }

    const series = loadProjectSeries(db, PROJECT_ID);
    expect(series.map((asset) => asset.path.split("\\").pop())).toEqual(["ep01.mp4", "ep02.mp4", "ep03.mp4"]);
  });

  it("uses episode_order only when every asset carries one", () => {
    for (const [assetId, order] of [
      [EP2, 1],
      [EP1, 2],
    ] as const) {
      db.prepare(
        "INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, event_type, title, review_status) VALUES (?, ?, ?, ?, 0, 5000, 0, 'plot', '片段', 'human_confirmed')"
      ).run(`ev2-${order}`, PROJECT_ID, assetId, order);
    }

    const series = loadProjectSeries(db, PROJECT_ID);
    expect(series.map((asset) => asset.path.split("\\").pop())).toEqual(["ep02.mp4", "ep01.mp4"]);
  });
});

describe("standard plan generation under the continuous model", () => {
  it("plays from the hook to the end of the episode, then continues into the next one", () => {
    const result = generateBatchPlan(BATCH_ID);
    expect(result.ok, result.errorSummary).toBe(true);
    expect(result.variantCount).toBe(1);

    const variantRow = db.prepare("SELECT id FROM variants WHERE batch_id = ?").get(BATCH_ID) as { id: string };
    const segments = listVariantSegments(variantRow.id).map((segment) => ({
      assetId: segment.asset_id,
      startMs: segment.start_ms,
      endMs: segment.end_ms,
      candidateId: segment.candidate_id,
    }));

    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ assetId: EP1, startMs: 5000, endMs: 40000, candidateId: HOOK });
    expect(segments[1]).toMatchObject({ assetId: EP2, startMs: 0, endMs: 25000, candidateId: "" });

    const series = loadProjectSeries(db, PROJECT_ID);
    expect(checkContinuousSegments(segments, series)).toEqual([]);
    const validation = validateVariant(variantRow.id);
    expect(validation.ok, validation.errors.join("；")).toBe(true);
    expect(validation.totalDurationMs).toBe(60000);
  });
});
