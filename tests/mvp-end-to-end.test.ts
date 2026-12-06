import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../src/main/database/migrations";
import { createAssetMaterialResolver } from "../src/main/edit-plan/materials";
import { validateMultiTimelineDraft } from "../src/main/workflows/short-drama-batch/multi-timeline-assembler";

/**
 * MVP 全链路端到端验收测试（2026-12-06）。
 *
 * 从零开始跑通 MUXI 短剧生产主链路（零业务 Mock，仅省略付费云端模型调用）：
 * 1. 新建项目与导入多集真实视频素材（真 FFmpeg 生成 + 真实 SHA-256）
 * 2. 剧情知识图谱落库（人物/关系/事件/因果/线索）与人工校正、候选关联
 * 3. 整组连续策划变体 + 质量报告与门禁校验 + 片尾/模板绑定（含未登记图片模板新口径）
 * 4. 批量派生 CEP + L1-L4 磁盘校验
 * 5. 双交付真出片：
 *    - MP4 一等交付（真 FFmpeg 渲染 + 逐段画面来源像素比对 + 时长/音量 QA + 诊断包）
 *    - 剪映批次一草稿多时间线交付（真 capcut-cli 0.36.0 + lint + 多时间线磁盘结构自查）
 * 6. 项目级一致性审计（0 项不一致）
 */

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null, userData: "" }));

vi.mock("electron", () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => state.userData || os.tmpdir(),
    getVersion: () => "0.2.3-mvp",
  },
}));

vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => {
    if (!state.db) throw new Error("test database not initialized");
    return state.db;
  },
}));

const { createProject } = await import("../src/main/services/project-service");
const {
  linkCandidateToStoryEvent,
  listStoryKnowledge,
  persistModelStoryGraph,
  updateStoryReviewStatus,
} = await import("../src/main/services/story-knowledge-service");
const { buildBatchQualityReport } = await import("../src/main/services/planning-quality-service");
const { createEditPlansFromBatch, validateEditPlan } = await import("../src/main/services/edit-plan-service");
const { preflightDelivery } = await import("../src/main/services/delivery-preflight");
const { claimNextDeliveryJob, executeDeliveryJob, startDelivery } = await import("../src/main/services/delivery-service");
const { createDefaultDeliveryPorts } = await import("../src/main/services/delivery-ports");
const { buildDeliveryDiagnostics } = await import("../src/main/services/delivery-diagnostics");
const { auditDeliveryJobs } = await import("../src/main/services/delivery-consistency");
const { exportBatchJianyingDraft } = await import("../src/main/services/batch-draft-delivery");
const { ffprobeMedia } = await import("../src/main/media/ffmpeg");

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function makeEpisode(target: string, color: string, freqHz: number, durationSec: number): { sizeBytes: number; sha256: string } {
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
      `sine=frequency=${freqHz}:sample_rate=48000:duration=${durationSec}`,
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
      "color=c=navy:size=320x240:rate=1:duration=1",
      "-frames:v",
      "1",
      "-y",
      target,
    ],
    { stdio: "ignore" },
  );
}

describe("MVP 全链路端到端实测（短剧素材 → 剧情图谱 → 批次策划 → CEP → MP4 + 剪映多时间线草稿）", () => {
  let root: string;
  let db: DatabaseSync;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-mvp-e2e-"));
    state.userData = path.join(root, "user-data");
    fs.mkdirSync(state.userData, { recursive: true });
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    state.db = db;
  });

  afterEach(() => {
    db.close();
    state.db = null;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("完整跑通短剧 MVP 生产与双交付闭环并产出可解码 MP4 与合规多时间线剪映草稿", async () => {
    // 1) 新建项目 + 真实分集素材导入与 FFprobe 探测
    const project = createProject({
      name: "MVP 短剧全链路验收",
      rootPath: root,
      rightsConfirmed: true,
      rightsScope: "internal-mvp-test",
    });
    expect(project).toBeDefined();
    const projectId = project!.id;

    const ep1Path = path.join(root, "media", "ep01.mp4");
    const ep2Path = path.join(root, "media", "ep02.mp4");
    const ep3Path = path.join(root, "media", "ep03.mp4");
    const outroPath = path.join(root, "media", "outro.mp4");
    const tplPath = path.join(root, "media", "brand-frame.png");

    const ep1 = makeEpisode(ep1Path, "red", 440, 2);
    const ep2 = makeEpisode(ep2Path, "green", 554, 2);
    const ep3 = makeEpisode(ep3Path, "blue", 659, 2);
    const outro = makeEpisode(outroPath, "yellow", 330, 1);
    makeImage(tplPath);

    const probedEp1 = await ffprobeMedia(ep1Path);
    expect(probedEp1.durationMs).toBeGreaterThanOrEqual(1900);
    expect(probedEp1.hasAudio).toBe(true);

    const insertAsset = db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height, fps, has_audio, file_size_bytes, availability_status)
       VALUES (?, ?, ?, ?, ?, 320, 240, 25, 1, ?, 'available')`,
    );
    insertAsset.run("ep1", projectId, ep1Path, ep1.sha256, 2000, ep1.sizeBytes);
    insertAsset.run("ep2", projectId, ep2Path, ep2.sha256, 2000, ep2.sizeBytes);
    insertAsset.run("ep3", projectId, ep3Path, ep3.sha256, 2000, ep3.sizeBytes);
    insertAsset.run("outro_vid", projectId, outroPath, outro.sha256, 1000, outro.sizeBytes);

    // 2) 场景证据 + 剧情知识图谱落库 + 人工校正 + 候选证据关联
    db.prepare(
      `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text)
       VALUES ('ev-scene-1', ?, 'ep1', 'scene', 0, 1800, '大厅对峙关键场景')`,
    ).run(projectId);
    const graphResult = persistModelStoryGraph({
      projectId,
      sourceAssetId: "ep1",
      entities: [
        { key: "lead", entityType: "person", name: "林晚", confidence: "high", description: "女主", sceneIds: [1] },
        { key: "rival", entityType: "person", name: "沈修", confidence: "medium", description: "对手", sceneIds: [1] },
      ],
      relations: [
        { subjectKey: "lead", objectKey: "rival", relationType: "冲突对峙", confidence: "high", sceneIds: [1] },
      ],
      events: [
        { key: "ev1", title: "当众揭穿身份", startMs: 0, endMs: 1800, confidence: "high", participantKeys: [{ entityKey: "lead", role: "主角" }], sceneIds: [1] },
      ],
      eventLinks: [],
      threads: [
        { threadType: "conflict", title: "身份反转主线", confidence: "high", eventKeys: [{ eventKey: "ev1", role: "hook" }], sceneIds: [1] },
      ],
      scenes: [{ index: 1, id: "ev-scene-1", startMs: 0, endMs: 1800 }],
      transcripts: [],
    });
    expect(graphResult.entitiesCreated).toBe(2);
    expect(graphResult.eventsCreated).toBe(1);

    const knowledge = listStoryKnowledge(projectId);
    expect(knowledge.entities).toHaveLength(2);
    const firstEventId = (knowledge.events[0] as { id: string }).id;
    const firstThreadId = (knowledge.threads[0] as { id: string }).id;
    const reviewed = updateStoryReviewStatus({
      projectId,
      itemType: "event",
      itemId: firstEventId,
      reviewStatus: "human_confirmed",
    });
    expect(reviewed.reviewStatus).toBe("human_confirmed");

    db.prepare(
      `INSERT INTO candidates (id, project_id, asset_id, start_ms, end_ms, reason, evidence_ids, confidence, review_status, evidence_status)
       VALUES ('cand-1', ?, 'ep1', 0, 1500, '强冲突黄金开场', '["ev-scene-1"]', 'high', 'approved', 'continuous')`,
    ).run(projectId);
    const linkId = linkCandidateToStoryEvent({
      projectId,
      candidateId: "cand-1",
      eventId: firstEventId,
      threadId: firstThreadId,
      role: "hook",
      confidence: "high",
      reviewStatus: "human_confirmed",
    });
    expect(linkId).toBeTruthy();

    // 3) 整组连续策划变体 + 质量门禁 + 片尾/模板绑定
    const batchId = "22222222-2222-4222-8222-222222222222";
    const v1Id = "33333333-3333-4333-8333-333333333331";
    const v2Id = "33333333-3333-4333-8333-333333333332";

    db.prepare(
      `INSERT INTO batches (id, project_id, name, strategy, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold)
       VALUES (?, ?, 'MVP 首播批次', 'standard', 2, 1, 5, 1, 30, 60, 0.85)`,
    ).run(batchId, projectId);
    db.prepare(
      `INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES (?, ?, 'standard', '钩子反转版', 'approved', 'approved')`,
    ).run(v1Id, batchId);
    db.prepare(
      `INSERT INTO variants (id, batch_id, strategy_type, title, status, plan_status) VALUES (?, ?, 'standard', '悬念收尾版', 'approved', 'approved')`,
    ).run(v2Id, batchId);

    // 变体 1：ep1 → ep2（含已关联高光候选 + 连续段）；变体 2：ep2 → ep3
    db.prepare(
      `INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, 'cand-1', 'ep1', 0, 'hook', 0, 1500)`,
    ).run(v1Id);
    db.prepare(
      `INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, NULL, 'ep2', 1, 'ending', 0, 1500)`,
    ).run(v1Id);
    db.prepare(
      `INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, NULL, 'ep2', 0, 'hook', 0, 1200)`,
    ).run(v2Id);
    db.prepare(
      `INSERT INTO variant_segments (variant_id, candidate_id, asset_id, order_index, role, start_ms, end_ms) VALUES (?, NULL, 'ep3', 1, 'ending', 0, 1500)`,
    ).run(v2Id);

    // 绑定视频片尾与未登记的图片模板（验证 MVP 口径落地）
    db.prepare(
      `INSERT INTO outro_library (id, project_id, name, content_text, asset_path, asset_kind) VALUES ('outro-mvp', ?, '引导追更片尾', '', ?, 'video')`,
    ).run(projectId, outroPath);
    db.prepare(
      `INSERT INTO variant_outro_assignments (id, variant_id, outro_id, assignment_strategy, outro_version, snapshot_json) VALUES ('oa-mvp', ?, 'outro-mvp', 'manual', 1, '{}')`,
    ).run(v1Id);
    db.prepare(
      `INSERT INTO presentation_templates (id, project_id, name, asset_path, asset_kind) VALUES ('tpl-mvp', ?, '品牌竖屏框', ?, 'image')`,
    ).run(projectId, tplPath);
    db.prepare(
      `INSERT INTO variant_template_assignments (id, variant_id, template_id, assignment_strategy, assignment_order, template_version, snapshot_json) VALUES ('ta-mvp', ?, 'tpl-mvp', 'manual', 0, 1, '{}')`,
    ).run(v1Id);

    const qualityReport = buildBatchQualityReport(batchId);
    expect(qualityReport.baseline.variantCount).toBe(2);
    expect(qualityReport.gate).toBeDefined();

    // 4) 批量派生 CEP + L1-L4 校验
    const derived = createEditPlansFromBatch({ batchId, createdBy: "mvp-e2e" });
    expect(derived.created).toHaveLength(2);
    expect(derived.failed).toHaveLength(0);

    const plan1 = derived.created.find((item) => item.variantId === v1Id)!;
    expect(plan1.spec.outro?.relPath).toBe("media/outro.mp4");
    expect(plan1.spec.template).toMatchObject({ kind: "library", loop: true, relPath: "media/brand-frame.png" });

    const validatedPlan1 = await validateEditPlan({
      editPlanId: plan1.id,
      resolver: createAssetMaterialResolver(projectId),
    });
    expect(validatedPlan1.status).toBe("validated");

    // 5a) MP4 一等交付（真 FFmpeg 渲染 + 帧级画面来源 QA + 诊断包）
    const preflight = await preflightDelivery({ editPlanId: plan1.id, targets: ["mp4"] });
    expect(preflight.ready).toBe(true);

    const started = startDelivery({ editPlanId: plan1.id, targets: ["mp4"], preflight });
    expect(started.jobs).toHaveLength(1);
    const claimed = claimNextDeliveryJob();
    expect(claimed?.id).toBe(started.jobs[0].id);

    const mp4Done = await executeDeliveryJob({
      jobId: claimed!.id,
      ports: createDefaultDeliveryPorts(),
    });
    expect(mp4Done.status).toBe("succeeded");
    const renderedPath = typeof mp4Done.facts?.outputPath === "string" ? mp4Done.facts.outputPath : null;
    expect(renderedPath && fs.existsSync(renderedPath)).toBe(true);

    const renderedMeta = await ffprobeMedia(renderedPath!);
    expect(renderedMeta.durationMs).toBeGreaterThanOrEqual(3800); // 主轨 3000ms + 视频片尾 1000ms
    expect(renderedMeta.hasAudio).toBe(true);

    const diag = buildDeliveryDiagnostics(mp4Done.id);
    expect(diag.audit.issues).toHaveLength(0);

    // 5b) 剪映批次一草稿多时间线交付（真 capcut-cli + lint + 多时间线结构自查）
    const draftExport = await exportBatchJianyingDraft({
      projectId,
      batchId,
      preferPortableBundle: true,
    });
    expect(draftExport.timelineCount).toBe(2);
    expect(draftExport.lintExitCode).toBe(0);
    expect(draftExport.checksPassed).toBe(draftExport.checksTotal);
    const multiChecks = await validateMultiTimelineDraft(draftExport.draftPath);
    expect(multiChecks.every((check) => check.passed)).toBe(true);

    // 6) 项目级一致性自检 0 项异常
    const audit = auditDeliveryJobs({ projectId });
    expect(audit.issues).toEqual([]);
  }, 90_000);
});
