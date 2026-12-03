import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/main/database/migrations";
import { generateStoryBatchPlan } from "../src/main/services/story-batch-planner";
import { checkContinuousSegments, loadProjectSeries } from "../src/main/services/continuous-range";

let db: InstanceType<typeof DatabaseSync>;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runMigrations(db);
  db.prepare("INSERT INTO projects (id, name, root_path) VALUES ('p1', '故事规划', 'C:\\tmp')").run();
  // SPEC-09：两集各 10 秒，便于构造"集内 9 秒"和"跨集 9.6 秒"两种连续方案。
  db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a1', 'p1', 'C:\\tmp\\ep01.mp4', 10000)").run();
  db.prepare("INSERT INTO assets (id, project_id, source_path, duration_ms) VALUES ('a2', 'p1', 'C:\\tmp\\ep02.mp4', 10000)").run();
  db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold) VALUES ('b1', 'p1', '测试批次', 2, 2, 2, 9, 10, 0, 0.82)").run();
});
afterEach(() => db.close());

function seedStoryLinks() {
  db.prepare("INSERT INTO story_threads (id, project_id, thread_type, title, review_status) VALUES ('t1', 'p1', 'conflict', '信任危机', 'human_confirmed')").run();
  const events = [
    ["e1", "a1", 1, 0, 10000, 1, "侯府开场"],
    ["e2", "a2", 2, 0, 10000, 2, "身份揭晓"],
  ] as const;
  events.forEach(([id, assetId, episodeOrder, start, end, eventOrder, title], index) => {
    db.prepare("INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, title, review_status) VALUES (?, 'p1', ?, ?, ?, ?, ?, ?, 'human_confirmed')")
      .run(id, assetId, episodeOrder, start, end, eventOrder, title);
    db.prepare("INSERT INTO story_thread_events (thread_id, event_id, order_index, event_role) VALUES ('t1', ?, ?, 'develops')").run(id, index);
  });
  const candidates = [
    // 集内方案：h1→x1 = 9.0s，h2→x2 = 9.2s，都是"一段连续区间"。
    ["h1", "a1", 1000, 4000, "e1", "hook"],
    ["h2", "a1", 800, 3000, "e1", "hook"],
    ["x1", "a1", 9000, 10000, "e1", "ending"],
    ["x2", "a1", 9800, 10000, "e1", "ending"],
    // 跨集方案：hc 起于第 1 集尾部、y1 收在第 2 集，中间无空隙。
    ["hc", "a1", 9400, 9600, "e1", "hook"],
    ["y1", "a2", 8800, 9000, "e2", "ending"],
  ] as const;
  for (const [id, assetId, start, end, eventId, role] of candidates) {
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status) VALUES (?, ?, 'p1', ?, ?, ?, 'verified', 'approved')")
      .run(id, assetId, start, end, role);
    db.prepare("INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, thread_id, link_role, confidence, review_status) VALUES (?, 'p1', ?, ?, 't1', ?, 'high', 'human_confirmed')")
      .run("l-" + id, id, eventId, role);
  }
}

function segmentsOf(variantId: string) {
  return db.prepare(
    `SELECT role, candidate_id, asset_id, order_index, start_ms, end_ms
       FROM variant_segments WHERE variant_id = ? ORDER BY order_index`
  ).all(variantId) as unknown as Array<{
    role: string; candidate_id: string | null; asset_id: string; order_index: number; start_ms: number; end_ms: number;
  }>;
}

describe("story-aware batch planner", () => {
  it("counts hook reuse from earlier batches of the same project", () => {
    seedStoryLinks();
    db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold) VALUES ('b2', 'p1', '第二批次', 2, 2, 2, 9, 10, 0, 0.82)").run();
    for (let index = 0; index < 3; index += 1) {
      db.prepare("INSERT INTO variants (id, batch_id, strategy_type) VALUES (?, 'b1', 'story-aware')").run("v-old-" + String(index));
      db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role) VALUES (?, ?, 'h1', 'a1', 0, 'hook')").run("vs-old-" + String(index), "v-old-" + String(index));
    }
    const result = generateStoryBatchPlan("b2", {}, db);
    expect(result.ok).toBe(true);
    const usedHooks = db.prepare("SELECT vs.candidate_id FROM variants v JOIN variant_segments vs ON vs.variant_id = v.id WHERE v.batch_id = 'b2' AND vs.role = 'hook'").all() as Array<{ candidate_id: string }>;
    expect(usedHooks.length).toBeGreaterThan(0);
    expect(usedHooks.every((row) => row.candidate_id !== "h1")).toBe(true);
  });

  it("creates a whole group of continuous plans (never splices the middle)", () => {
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

    const series = loadProjectSeries(db, "p1");
    expect(series.map((asset) => asset.assetId)).toEqual(["a1", "a2"]);
    for (const variant of variants) {
      const segments = segmentsOf(variant.id);
      expect(segments.map((segment) => segment.order_index)).toEqual(segments.map((_, index) => index));
      // 单段方案＝集内连续；跨集方案＝hook + 整集 body + ending。
      if (segments.length === 1) expect(segments.map((segment) => segment.role)).toEqual(["hook"]);
      else if (segments.length === 2) expect(segments.map((segment) => segment.role)).toEqual(["hook", "ending"]);
      else expect(segments.map((segment) => segment.role)).toEqual(["hook", "body", "ending"]);
      // 中间整集段没有高光候选，只记素材 + 整集区间。
      segments.forEach((segment) => {
        if (segment.role !== "body") return;
        expect(segment.candidate_id).toBeNull();
        expect(segment.start_ms).toBe(0);
        expect(segment.end_ms).toBe(10000);
      });
      const total = segments.reduce((sum, segment) => sum + segment.end_ms - segment.start_ms, 0);
      expect(total).toBeGreaterThanOrEqual(9000);
      expect(total).toBeLessThanOrEqual(10000);
      // SPEC-09 硬约束：没有跳集、没有中途切断。
      expect(checkContinuousSegments(segments.map((segment) => ({
        assetId: segment.asset_id, startMs: segment.start_ms, endMs: segment.end_ms,
      })), series)).toEqual([]);
    }
    expect(Object.values(result.hookReuse ?? {}).every((count) => count <= 3)).toBe(true);
    expect(Object.values(result.endingReuse ?? {}).every((count) => count <= 3)).toBe(true);
  });

  it("refuses a plan whose ending sits on an earlier episode than its start", () => {
    seedStoryLinks();
    // 只保留一组倒序关联：开头在第 2 集、结尾在第 1 集，连续区间不可能成立。
    db.prepare("DELETE FROM candidate_story_links").run();
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status) VALUES ('hz', 'a2', 'p1', 1000, 2000, 'hook', 'verified', 'approved')").run();
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status) VALUES ('xz', 'a1', 'p1', 9000, 10000, 'ending', 'verified', 'approved')").run();
    db.prepare("INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, thread_id, link_role, confidence, review_status) VALUES ('l-hz', 'p1', 'hz', 'e2', 't1', 'hook', 'high', 'human_confirmed')").run();
    db.prepare("INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, thread_id, link_role, confidence, review_status) VALUES ('l-xz', 'p1', 'xz', 'e1', 't1', 'ending', 'high', 'human_confirmed')").run();

    const result = generateStoryBatchPlan("b1", {}, db);
    expect(result.ok).toBe(false);
    expect(result.errorSummary).toMatch(/仅能组成 0 条完整方案/);
    const created = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = 'b1'").get() as { count: number };
    expect(created.count).toBe(0);
  });

  it("reads the hook reuse limit from the batch configuration instead of a hard-coded 3", () => {
    seedStoryLinks();
    for (const suffix of ["a", "b"]) {
      db.prepare("INSERT INTO variants (id, batch_id, strategy_type) VALUES (?, 'b1', 'story-aware')").run("v-prior-" + suffix);
      db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role) VALUES (?, ?, 'h1', 'a1', 0, 'hook')").run("vs-prior-" + suffix, "v-prior-" + suffix);
    }
    db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold, max_hook_reuse) VALUES ('b3', 'p1', '严格复用', 1, 1, 1, 9, 10, 0, 0.82, 2)").run();
    db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold, max_hook_reuse) VALUES ('b4', 'p1', '放宽复用', 1, 1, 1, 9, 10, 0, 0.82, 3)").run();

    // 只留下 h1 作为可用开头：h1 已用 2 次，上限 2 时策划必须无解，上限 3 时可以用一次。
    db.prepare("DELETE FROM candidate_story_links WHERE candidate_id IN ('h2', 'hc')").run();
    const strict = generateStoryBatchPlan("b3", {}, db);
    expect(strict.ok).toBe(false);
    expect(strict.errorSummary).toMatch(/仅能组成 0 条完整方案/);

    const relaxed = generateStoryBatchPlan("b4", {}, db);
    expect(relaxed.ok).toBe(true);
    expect(relaxed.hookLimit).toBe(3);
    const relaxedHooks = db.prepare("SELECT vs.candidate_id, COUNT(*) AS uses FROM variants v JOIN variant_segments vs ON vs.variant_id = v.id WHERE v.batch_id = 'b4' AND vs.role = 'hook' GROUP BY vs.candidate_id").all() as Array<{ candidate_id: string; uses: number }>;
    expect(relaxedHooks.some((row) => row.candidate_id === "h1")).toBe(true);
    expect(relaxedHooks.every((row) => row.uses <= 3)).toBe(true);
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
    db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("existing-seg-1", "existing-v1", "h1", "a1", 0, "hook", 1000, 4000);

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
    db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("existing-seg-2", "existing-v2", "h1", "a1", 0, "hook", 1000, 4000);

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
  it("does not fabricate plans when confirmed hook/ending coverage is missing", () => {
    const result = generateStoryBatchPlan("b1", {}, db);
    expect(result.ok).toBe(false);
    expect(result.variantCount).toBe(0);
    expect(result.errorSummary).toMatch(/没有同时通过人工确认/);
    const count = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = 'b1'").get() as { count: number };
    expect(count.count).toBe(0);
  });
});

/** 两条剧情线：conflict 结尾在 10.0s、suspense 结尾在 9.8s，用来看"质量"能否压过"时长更居中"。 */
function seedQualityStoryLinks() {
  db.prepare("INSERT INTO story_events (id, project_id, source_asset_id, episode_order, source_start_ms, source_end_ms, event_order, title, review_status) VALUES ('e1', 'p1', 'a1', 1, 0, 10000, 1, '侯府开场', 'human_confirmed')").run();
  const threads = [
    ["t-conflict", "conflict", "信任危机"],
    ["t-suspense", "suspense", "身世悬念"],
  ] as const;
  threads.forEach(([id, type, title]) => {
    db.prepare("INSERT INTO story_threads (id, project_id, thread_type, title, review_status) VALUES (?, 'p1', ?, ?, 'human_confirmed')").run(id, type, title);
    db.prepare("INSERT INTO story_thread_events (thread_id, event_id, order_index, event_role) VALUES (?, 'e1', 0, 'develops')").run(id);
  });
  const candidates = [
    // h1→x1 正好 9.5s（离目标时长中点 0ms），但结尾不留悬念。
    ["h1", 500, 4000, "x1", 9000, 10000, "t-conflict"],
    // h2→xs 只有 9.1s（离中点 400ms），但结尾落在悬念剧情线上。
    ["h2", 900, 3000, "xs", 9800, 10000, "t-suspense"],
  ] as const;
  for (const [hook, hookStart, hookEnd, ending, endingStart, endingEnd, threadId] of candidates) {
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status) VALUES (?, 'a1', 'p1', ?, ?, ?, 'verified', 'approved')").run(hook, hookStart, hookEnd, "hook");
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status) VALUES (?, 'a1', 'p1', ?, ?, ?, 'verified', 'approved')").run(ending, endingStart, endingEnd, "ending");
    for (const [candidateId, role] of [[hook, "hook"], [ending, "ending"]] as const) {
      db.prepare("INSERT INTO candidate_story_links (id, project_id, candidate_id, event_id, thread_id, link_role, confidence, review_status) VALUES (?, 'p1', ?, 'e1', ?, ?, 'high', 'human_confirmed')")
        .run(`l-${candidateId}`, candidateId, threadId, role);
    }
  }
}

describe("SPEC-05 quality closed loop inside the planner", () => {
  it("prefers a suspense ending even when it is farther from the target duration", () => {
    seedQualityStoryLinks();
    db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold, quality_threshold) VALUES ('bq', 'p1', '质量优先', 1, 1, 1, 9, 10, 0, 0.82, 'medium')").run();

    const result = generateStoryBatchPlan("bq", {}, db);

    expect(result.ok).toBe(true);
    const variants = db.prepare("SELECT id, ending_candidate_id FROM variants WHERE batch_id = 'bq' ORDER BY rowid").all() as Array<{ id: string; ending_candidate_id: string | null }>;
    expect(variants).toHaveLength(1);
    // 单集方案在 variant_segments 里只有一段（按 hook 记），结尾身份落在 variants.ending_candidate_id。
    expect(segmentsOf(variants[0].id)).toHaveLength(1);
    expect(variants[0].ending_candidate_id).toBe("xs");
    // 只有"结尾留悬念"能解释这个选择：另一组的时长偏差是 0ms，这一组是 400ms。
    expect(result.quality?.threshold).toBe("medium");
    expect(result.quality?.passed).toBe(true);
    expect(result.quality?.averages.endingSuspense).toBe(1);
  });

  it("marks the batch below threshold and stores the snapshot when planned quality misses the bar", () => {
    seedQualityStoryLinks();
    db.prepare("INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, duration_tolerance_sec, dedupe_threshold, quality_threshold) VALUES ('bq2', 'p1', '含旧方案', 1, 1, 1, 9, 10, 0, 0.82, 'medium')").run();
    // 批次里已有一条开场无证据的旧方案：质量基线算的是整批，所以这一批不可能达标。
    db.prepare("INSERT INTO candidates (id, asset_id, project_id, start_ms, end_ms, reason, evidence_status, review_status) VALUES ('c-inferred', 'a1', 'p1', 0, 9500, '模型推断', 'inferred', 'approved')").run();
    db.prepare("INSERT INTO variants (id, batch_id, strategy_type) VALUES ('v-inferred', 'bq2', 'story-aware')").run();
    db.prepare("INSERT INTO variant_segments (id, variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES ('vs-inferred', 'v-inferred', 'c-inferred', 'a1', 0, 'hook', 0, 9500)").run();

    const result = generateStoryBatchPlan("bq2", {}, db);

    expect(result.ok).toBe(true);
    expect(result.quality?.passed).toBe(false);
    expect(result.quality?.failures.map((failure) => failure.metric)).toContain("hookEvidence");
    expect(result.quality?.summary).toMatch(/质量门槛 medium 未达标/);
    // 方案本身保留（方案不等于作废），但批次不能自称可渲染。
    const batch = db.prepare("SELECT status, quality_report FROM batches WHERE id = 'bq2'").get() as { status: string; quality_report: string };
    expect(batch.status).toBe("quality_below_threshold");
    const report = JSON.parse(batch.quality_report) as { passed: boolean; threshold: string; averages: { hookEvidence: number } };
    expect(report.passed).toBe(false);
    expect(report.threshold).toBe("medium");
    expect(report.averages.hookEvidence).toBe(0.5);
    const created = db.prepare("SELECT COUNT(*) AS count FROM variants WHERE batch_id = 'bq2'").get() as { count: number };
    expect(created.count).toBe(2);
  });
});
