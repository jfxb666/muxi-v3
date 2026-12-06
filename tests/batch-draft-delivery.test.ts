import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../src/main/database/migrations";
import { validateMultiTimelineDraft } from "../src/main/workflows/short-drama-batch/multi-timeline-assembler";

const testState = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("electron", () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => os.tmpdir(),
    getVersion: () => "0.2.3-mvp",
  },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!testState.db) throw new Error("test database not initialized");
    return testState.db;
  },
}));

const { createEditPlanFromVariant } = await import("../src/main/services/edit-plan-service");
const { exportBatchJianyingDraft } = await import("../src/main/services/batch-draft-delivery");

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function makeVideo(target: string, color: string, durationSec: number): { sizeBytes: number; sha256: string } {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:size=320x240:rate=25:duration=${durationSec}`,
      "-f",
      "lavfi",
      "-i",
      `anullsrc=channel_layout=stereo:sample_rate=48000`,
      "-t",
      String(durationSec),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-y",
      target,
    ],
    { stdio: "ignore" },
  );
  return { sizeBytes: fs.statSync(target).size, sha256: sha256File(target) };
}

function makeImage(target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:size=320x240:rate=1:duration=1",
      "-frames:v",
      "1",
      "-y",
      target,
    ],
    { stdio: "ignore" },
  );
}

describe("批次级一草稿多时间线剪映交付（真 FFmpeg + 真 capcut-cli）", () => {
  let root: string;
  let db: DatabaseSync;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-batch-draft-"));
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
  });

  afterEach(() => {
    db.close();
    testState.db = null;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("将同批次 2 条变体（含视频片尾与图片模板）装入同一条剪映草稿的两条时间线并通过全部结构自检", async () => {
    const projectId = "11111111-1111-4111-8111-111111111111";
    const batchId = "22222222-2222-4222-8222-222222222222";
    const variant1 = "33333333-3333-4333-8333-333333333331";
    const variant2 = "33333333-3333-4333-8333-333333333332";

    const ep1 = path.join(root, "media", "ep01.mp4");
    const ep2 = path.join(root, "media", "ep02.mp4");
    const outroFile = path.join(root, "media", "outro.mp4");
    const templateImg = path.join(root, "media", "frame.png");
    const v1Meta = makeVideo(ep1, "red", 2);
    const v2Meta = makeVideo(ep2, "green", 2);
    const outroMeta = makeVideo(outroFile, "yellow", 1);
    makeImage(templateImg);

    db.prepare(`INSERT INTO projects (id, name, root_path) VALUES (?, '短剧测试', ?)`).run(projectId, root);
    db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, file_size_bytes, availability_status)
       VALUES (?, ?, ?, ?, ?, 320, 240, 25, 1, ?, 'available')`,
    ).run("a1", projectId, ep1, v1Meta.sha256, 2000, v1Meta.sizeBytes);
    db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, file_size_bytes, availability_status)
       VALUES (?, ?, ?, ?, ?, 320, 240, 25, 1, ?, 'available')`,
    ).run("a2", projectId, ep2, v2Meta.sha256, 2000, v2Meta.sizeBytes);
    db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, file_size_bytes, availability_status)
       VALUES (?, ?, ?, ?, ?, 320, 240, 25, 1, ?, 'available')`,
    ).run("a_outro", projectId, outroFile, outroMeta.sha256, 1000, outroMeta.sizeBytes);

    db.prepare(
      `INSERT INTO batches (id, project_id, name, strategy, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold)
       VALUES (?, ?, '第一批', 'standard', 2, 1, 5, 1, 30, 60, 0.8)`,
    ).run(batchId, projectId);
    db.prepare(
      `INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES (?, ?, 'standard', '方案甲', 'draft', 'draft')`,
    ).run(variant1, batchId);
    db.prepare(
      `INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES (?, ?, 'standard', '方案乙', 'draft', 'draft')`,
    ).run(variant2, batchId);

    db.prepare(
      `INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, NULL, 'a1', 0, 'hook', 0, 1500)`,
    ).run(variant1);
    db.prepare(
      `INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, NULL, 'a2', 1, 'ending', 0, 1500)`,
    ).run(variant1);
    db.prepare(
      `INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, NULL, 'a2', 0, 'hook', 0, 1800)`,
    ).run(variant2);

    // 绑定视频片尾与未登记的图片模板（验证 MVP 新口径 + 独立草稿落轨）
    db.prepare(
      `INSERT INTO outro_library (id, project_id, name, content_text, asset_path, asset_kind) VALUES ('outro-1', ?, '引导关注片尾', '', ?, 'video')`,
    ).run(projectId, outroFile);
    db.prepare(
      `INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json) VALUES ('oa-1', ?, 'outro-1', 'manual', 1, '{}')`,
    ).run(variant1);
    db.prepare(
      `INSERT INTO presentation_templates (id, project_id, name, asset_path, asset_kind) VALUES ('tpl-1', ?, '爆款边框模板', ?, 'image')`,
    ).run(projectId, templateImg);
    db.prepare(
      `INSERT INTO variant_template_assignments (id, variant_id, template_id, assignment_strategy, assignment_order, template_version, snapshot_json) VALUES ('ta-1', ?, 'tpl-1', 'manual', 0, 1, '{}')`,
    ).run(variant1);

    const p1 = createEditPlanFromVariant({ variantId: variant1, createdBy: "test" });
    const p2 = createEditPlanFromVariant({ variantId: variant2, createdBy: "test" });
    expect(p1.plan.status).toBe("validated");
    expect(p2.plan.status).toBe("validated");
    expect(p1.plan.spec.template?.kind).toBe("library");

    const exported = await exportBatchJianyingDraft({
      projectId,
      batchId,
      preferPortableBundle: true,
    });

    expect(exported.deliveryMode).toBe("portable_bundle");
    expect(exported.timelineCount).toBe(2);
    expect(exported.timelines).toHaveLength(2);
    expect(exported.lintExitCode).toBe(0);
    expect(exported.checksPassed).toBe(exported.checksTotal);
    expect(exported.checksTotal).toBeGreaterThan(0);
    expect(fs.existsSync(exported.draftPath)).toBe(true);
    expect(fs.existsSync(path.join(exported.draftPath, ".muxi-workflow.json"))).toBe(true);
    expect(fs.existsSync(path.join(exported.draftPath, "draft_content.json"))).toBe(true);

    // 独立复查磁盘多时间线结构（Timelines/<uuid>/draft_content.json 的 content.id === uuid）
    const diskChecks = await validateMultiTimelineDraft(exported.draftPath);
    expect(diskChecks.every((check) => check.passed)).toBe(true);
  }, 60_000);
});
