import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { generateStoryBatchPlan } from "../src/main/services/story-batch-planner";

let db: InstanceType<typeof DatabaseSync>;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '故事规划', 'C:\\tmp')").run();
  db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a1', 'p1', 'C:\\tmp\\ep01.mp4', 60000)").run();
  db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold) VALUES ('b1', 'p1', '测试批次', 2, 2, 2, 9, 10, 0, 0.82)").run();
});
afterEach(() => db.close());

function seedStoryLinks() {
  db.prepare("INSERT INTO story_threads (id, project_id, thread_type, title, review_status) VALUES ('t1', 'p1', 'conflict', '信任危机', 'human_confirmed')").run();
  const events = [
    ["e1", 0, 0, 10000, 1, "冲突爆发"],
    ["e2", 1, 10000, 20000, 2, "对质过程"],
    ["e3", 2, 20000, 30000, 3, "真相揭露"],
  ] as const;
  for (const [id, order, start, end, eventOrder, title] of events) {
    db.prepare("INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, title, review_status) VALUES (?, 'p1', 'a1', 1, ?, ?, ?, ?, 'human_confirmed')")
      .run(id, start, end, eventOrder, title);
    db.prepare("INSERT INTO story_thread_events (thread_id, event_id, order_index, event_role) VALUES ('t1', ?, ?, 'develops')").run(id, order);
  }
  const candidates = [
    ["h1", 1000, 4000, "e1", "hook"],
    ["h2", 5000, 8000, "e1", "hook"],
    ["b1c", 11000, 14000, "e2", "body"],
    ["b2c", 15000, 18000, "e2", "body"],
    ["x1", 21000, 24000, "e3", "ending"],
    ["x2", 25000, 28000, "e3", "ending"],
  ] as const;
  for (const [id, start, end, eventId, role] of candidates) {
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status) VALUES (?, 'a1', 'p1', ?, ?, ?, 'verified', 'approved')")
      .run(id, start, end, role);
    db.prepare("INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, thread_id, link_role, confidence, review_status) VALUES (?, 'p1', ?, ?, 't1', ?, 'high', 'human_confirmed')")
      .run("l-" + id, id, eventId, role);
  }
}

describe("story-aware batch planner", () => {
  it("counts hook reuse from earlier batches of the same project", () => {
    seedStoryLinks();
    db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold) VALUES ('b2', 'p1', '第二批次', 2, 2, 2, 9, 10, 0, 0.82)").run();
    for (let index = 0; index < 3; index += 1) {
      db.prepare("INSERT INTO variants (id, batch_id, strategy_type) VALUES (?, 'b1', 'story-aware')").run("v-old-" + String(index));
      db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role) VALUES (?, ?, 'h1', 0, 'hook')").run("vs-old-" + String(index), "v-old-" + String(index));
    }
    const result = generateStoryBatchPlan("b2", {}, db);
    expect(result.ok).toBe(true);
    const usedHooks = db.prepare("SELECT vs.candidate_id FROM variants v JOIN variant_segments vs ON vs.variant_id = v.id WHERE v.batch_id = 'b2' AND vs.role = 'hook'").all() as Array<{ candidate_id: string }>;
    expect(usedHooks.length).toBeGreaterThan(0);
    expect(usedHooks.every((row) => row.candidate_id !== "h1")).toBe(true);
  });

  it("creates a whole group with hook, chronological body, and suspense ending", () => {
    seedStoryLinks();
    const result = generateStoryBatchPlan("b1", {}, db);
    expect(result.ok).toBe(true);
    expect(result.variantCount).toBe(2);
    const variants = db.prepare("SELECT id, plan_run_id FROM variants WHERE batch_id = 'b1' ORDER BY rowid").all() as Array<{ id: string; plan_run_id: string | null }>;
    expect(variants).toHaveLength(2);
    expect(variants.every((variant) => !!variant.plan_run_id)).toBe(true);
    expect(new Set(variants.map((variant) => variant.plan_run_id)).size).toBe(1);
    const run = db.prepare("SELECT planner_type FROM variant_plan_runs WHERE id = ?").get(variants[0].plan_run_id) as { planner_type: string };
    expect(run.planner_type).toBe("story-aware");
    for (const variant of variants) {
      const segments = db.prepare("SELECT role, candidate_id, order_index FROM variant_segments WHERE variant_id = ? ORDER BY order_index").all(variant.id) as Array<{ role: string; candidate_id: string; order_index: number }>;
      expect(segments.map((segment) => segment.role)).toEqual(["hook", "body", "ending"]);
      expect(segments.map((segment) => segment.order_index)).toEqual([0, 1, 2]);
    }
    expect(Object.values(result.hookReuse ?? {}).every((count) => count <= 3)).toBe(true);
    expect(Object.values(result.endingReuse ?? {}).every((count) => count <= 3)).toBe(true);
  });

  it("refuses to place an ending before the body in story order", () => {
    seedStoryLinks();
    // Shift every position out of the way first: (thread_id, order_index) is unique.
    db.prepare("UPDATE story_thread_events SET order_index = order_index + 10").run();
    db.prepare("UPDATE story_thread_events SET order_index = 0 WHERE event_id = 'e3'").run();
    const result = generateStoryBatchPlan("b1", {}, db);
    expect(result.ok).toBe(false);
    expect(result.errorSummary).toMatch(/仅能组成 0 条完整方案/);
    const created = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = 'b1'").get() as { count: number };
    expect(created.count).toBe(0);
  });

  it("reads the hook reuse limit from the batch configuration instead of a hard-coded 3", () => {
    seedStoryLinks();
    db.prepare("INSERT INTO variants (id, batch_id, strategy_type) VALUES ('v-prior', 'b1', 'story-aware')").run();
    db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role) VALUES ('vs-prior', 'v-prior', 'h1', 0, 'hook')").run();
    db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold, max_hook_reuse) VALUES ('b3', 'p1', '严格复用', 2, 2, 2, 9, 10, 0, 0.82, 1)").run();

    const strict = generateStoryBatchPlan("b3", {}, db);
    expect(strict.ok).toBe(false);
    expect(strict.errorSummary).toMatch(/仅能组成 1 条完整方案/);

    db.prepare("UPDATE batches SET max_hook_reuse = 2 WHERE id = 'b3'").run();
    const relaxed = generateStoryBatchPlan("b3", {}, db);
    expect(relaxed.ok).toBe(true);
    const hookUses = db.prepare("SELECT vs.candidate_id, COUNT(*) AS uses FROM variants v JOIN variant_segments vs ON vs.variant_id = v.id WHERE v.batch_id = 'b3' AND vs.role = 'hook' GROUP BY vs.candidate_id").all() as Array<{ candidate_id: string; uses: number }>;
    expect(hookUses.every((row) => row.uses <= 2)).toBe(true);
  });

  it("does not append exact story compositions again in a later planning round", () => {
    seedStoryLinks();
    const first = generateStoryBatchPlan("b1", {}, db);
    expect(first.ok).toBe(true);
    let secondError: unknown = null;
    try {
      generateStoryBatchPlan("b1", {}, db);
    } catch (error) {
      secondError = error;
    }
    expect(secondError).toBeInstanceOf(Error);
    expect((secondError as Error).message).toMatch(/排除与历史策划重复/);
    const variants = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get("b1") as { count: number };
    expect(variants.count).toBe(2);
    const rounds = db.prepare("SELECT COUNT(*) AS count FROM variant_plan_runs WHERE batch_id = ?").get("b1") as { count: number };
    expect(rounds.count).toBe(1);
  });
  it("preserves existing variants and refuses to overwrite a user plan", () => {
    seedStoryLinks();
    db.prepare("INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("existing-v1", "b1", "manual", "用户已调整方案", "保留的开头", "保留的剧情顺序", "ready", "locked");
    db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)").run("existing-seg-1", "existing-v1", "h1", 0, "hook", 1000, 4000);

    const result = generateStoryBatchPlan("b1", { onlyIfEmpty: true }, db);

    expect(result.ok).toBe(false);
    expect(result.errorSummary).toMatch(/已有 1 条方案/);
    const preserved = db.prepare("SELECT title, plan_status FROM variants WHERE id = ?").get("existing-v1") as { title: string; plan_status: string };
    expect(preserved).toEqual({ title: "用户已调整方案", plan_status: "locked" });
    const segments = db.prepare("SELECT candidate_id FROM variant_segments WHERE variant_id = ?").all("existing-v1") as Array<{ candidate_id: string }>;
    expect(segments).toEqual([{ candidate_id: "h1" }]);
    const count = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get("b1") as { count: number };
    expect(count.count).toBe(1);
  });
  it("appends a new story plan set without deleting existing variants by default", () => {
    seedStoryLinks();
    db.prepare("INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("existing-v2", "b1", "manual", "历史策划", "历史开头", "历史顺序", "ready", "locked");
    db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)").run("existing-seg-2", "existing-v2", "h1", 0, "hook", 1000, 4000);

    const result = generateStoryBatchPlan("b1", {}, db);

    expect(result.ok).toBe(true);
    const preserved = db.prepare("SELECT title, plan_status FROM variants WHERE id = ?").get("existing-v2") as { title: string; plan_status: string };
    expect(preserved).toEqual({ title: "历史策划", plan_status: "locked" });
    const oldSegment = db.prepare("SELECT candidate_id FROM variant_segments WHERE id = ?").get("existing-seg-2") as { candidate_id: string };
    expect(oldSegment).toEqual({ candidate_id: "h1" });
    const count = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = ?").get("b1") as { count: number };
    expect(count.count).toBe(3);
    const rounds = db.prepare("SELECT COUNT(*) AS count FROM variant_plan_runs WHERE batch_id = ?").get("b1") as { count: number };
    expect(rounds.count).toBe(1);
    const batch = db.prepare("SELECT estimated_capacity_max FROM batches WHERE id = ?").get("b1") as { estimated_capacity_max: number };
    expect(batch.estimated_capacity_max).toBe(3);
  });
  it("does not fabricate plans when confirmed hook/body/ending coverage is missing", () => {
    const result = generateStoryBatchPlan("b1", {}, db);
    expect(result.ok).toBe(false);
    expect(result.variantCount).toBe(0);
    expect(result.errorSummary).toMatch(/没有同时通过人工确认/);
    const count = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = 'b1'").get() as { count: number };
    expect(count.count).toBe(0);
  });
});
