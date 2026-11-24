import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveScreenshotDir } from "./e2e-artifacts-dir";

const root = path.resolve(__dirname, "..");
const require = createRequire(__filename);
const screenshotDir = resolveScreenshotDir("p0b-visual", path.join(root, "docs", "p0b-screenshots"));
const acceptanceDir = resolveScreenshotDir("p0b-visual-acceptance", path.join(root, "docs", "ui-acceptance-2026-11-21"));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_PROJECT_ID = "11111111-2222-4222-8222-222222222222";
const PROVIDER_ID = "a1111111-1111-4111-8111-111111111111";

const ASSETS = [
  {
    id: "21111111-1111-4111-8111-111111111111",
    fileName: "雨夜告白-01-相遇.mp4",
    hue: 285,
    frequency: 196,
    startScale: "2.1",
    title: "雨夜告白 · 相遇",
    createdAt: "2026-11-20 10:00:00",
  },
  {
    id: "21111111-2222-4222-8222-222222222222",
    fileName: "雨夜告白-02-告白.mp4",
    hue: 205,
    frequency: 246.94,
    startScale: "1.7",
    title: "雨夜告白 · 告白",
    createdAt: "2026-11-20 10:01:00",
  },
  {
    id: "21111111-3333-4333-8333-333333333333",
    fileName: "雨夜告白-03-回头.mp4",
    hue: 35,
    frequency: 293.66,
    startScale: "2.6",
    title: "雨夜告白 · 回头",
    createdAt: "2026-11-20 10:02:00",
  },
  {
    id: "21111111-4444-4444-8444-444444444444",
    fileName: "天台追光-01-独白.mp4",
    hue: 330,
    frequency: 329.63,
    startScale: "1.35",
    title: "天台追光 · 独白",
    createdAt: "2026-11-20 10:03:00",
  },
] as const;

const CANDIDATE_IDS = {
  hook: "31111111-1111-4111-8111-111111111111",
  turn: "31111111-2222-4222-8222-222222222222",
  payoff: "31111111-3333-4333-8333-333333333333",
  rooftop: "31111111-4444-4444-8444-444444444444",
  inferred: "31111111-5555-4555-8555-555555555555",
  transcript: "31111111-6666-4666-8666-666666666666",
};

const EVIDENCE_IDS = {
  sceneOne: "41111111-1111-4111-8111-111111111111",
  sceneTwo: "41111111-2222-4222-8222-222222222222",
  sceneThree: "41111111-3333-4333-8333-333333333333",
  sceneFour: "41111111-4444-4444-8444-444444444444",
  sceneFive: "41111111-5555-4555-8555-555555555555",
  transcript: "41111111-6666-4666-8666-666666666666",
  a1TranscriptOne: "41111111-7777-4777-8777-777777777777",
  a1TranscriptTwo: "41111111-8888-4888-8888-888888888888",
};

let app: ElectronApplication;
let page: Page;
let tempRoot = "";
let userData = "";
let projectRoot = "";
let secondProjectRoot = "";
let exportDir = "";
let dbPath = "";

function runFfmpeg(args: string[]): void {
  const result = spawnSync("ffmpeg", args, { windowsHide: true, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`FFmpeg 生成样片失败: ${result.stderr}`);
}

function generateClip(outputPath: string, clip: (typeof ASSETS)[number]): void {
  runFfmpeg([
    "-y", "-v", "error",
    "-f", "lavfi", "-i",
    `mandelbrot=s=960x540:r=25:start_scale=${clip.startScale}:end_scale=0.08:maxiter=160`,
    "-f", "lavfi", "-i", `sine=frequency=${clip.frequency}:duration=8:sample_rate=48000`,
    "-t", "8",
    "-vf",
    `hue=h=${clip.hue}:s=1.12,eq=brightness=-0.08:contrast=1.12,vignette=PI/5,` +
      `drawtext=fontfile='C\\:/Windows/Fonts/msyhbd.ttc':text='${clip.title}':` +
      "fontcolor=white:fontsize=48:x=(w-text_w)/2:y=h*0.71:box=1:boxcolor=black@0.38:boxborderw=22",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "25", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest", outputPath,
  ]);
}

function generateImage(sourcePath: string, outputPath: string, seconds: number): void {
  runFfmpeg([
    "-y", "-v", "error",
    "-ss", seconds.toFixed(2),
    "-i", sourcePath,
    "-frames:v", "1",
    "-vf", "scale=480:-2",
    "-q:v", "4",
    outputPath,
  ]);
}

function fileSize(filePath: string): number {
  return fs.statSync(filePath).size;
}

function fileHash(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function seedDatabase(input: {
  mediaPaths: string[];
  thumbnailPaths: string[];
  evidencePaths: string[];
  variantRenderPath: string;
  singleRenderPath: string;
  exportedPath: string;
}): void {
  const { runMigrations } = require(path.join(root, "dist", "main", "database", "migrations.js"));
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db);

    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), ?, ?, ?)"
    ).run(PROJECT_ID, "雨夜告白 · 第 01 集", projectRoot, "自制短剧样片 · 仅本地演示", "2026-11-20 09:50:00", "2026-11-20 12:10:00");
    db.prepare(
      "INSERT INTO projects (id, name, root_path, rights_confirmed_at, rights_scope, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), ?, ?, ?)"
    ).run(SECOND_PROJECT_ID, "天台追光 · 第 02 集", secondProjectRoot, "自制短剧样片 · 仅本地演示", "2026-11-20 09:51:00", "2026-11-20 11:10:00");

    db.prepare(
      "INSERT INTO project_scan_runs (id, project_id, root_path, status, mode, discovered_count, imported_count, updated_count, skipped_count, failed_count, processed_count, started_at, finished_at, created_at, updated_at) VALUES (?, ?, ?, 'completed', 'incremental', 4, 4, 0, 0, 0, 4, ?, ?, ?, ?)"
    ).run("b1111111-1111-4111-8111-111111111111", PROJECT_ID, projectRoot, "2026-11-20 10:04:00", "2026-11-20 10:06:00", "2026-11-20 10:04:00", "2026-11-20 10:06:00");
    db.prepare(
      "INSERT INTO project_scan_runs (id, project_id, root_path, status, mode, discovered_count, imported_count, updated_count, skipped_count, failed_count, processed_count, started_at, finished_at, created_at, updated_at) VALUES (?, ?, ?, 'completed', 'incremental', 1, 1, 0, 0, 0, 1, ?, ?, ?, ?)"
    ).run("b1111111-2222-4222-8222-222222222222", SECOND_PROJECT_ID, secondProjectRoot, "2026-11-20 10:05:00", "2026-11-20 10:07:00", "2026-11-20 10:05:00", "2026-11-20 10:07:00");

    const insertAsset = db.prepare(
      `INSERT INTO assets (
         id, project_id, source_path, content_hash, duration_ms, width, height, fps,
         video_codec, audio_codec, has_audio, file_size_bytes, availability_status,
         thumbnail_path, last_scanned_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 8000, 960, 540, 25, 'h264', 'aac', 1, ?, 'available', ?, ?, ?, ?)`
    );
    ASSETS.forEach((asset, index) => {
      insertAsset.run(
        asset.id,
        PROJECT_ID,
        input.mediaPaths[index],
        fileHash(input.mediaPaths[index]),
        fileSize(input.mediaPaths[index]),
        input.thumbnailPaths[index],
        "2026-11-20 10:06:00",
        asset.createdAt,
        asset.createdAt,
      );
    });

    const secondProjectMedia = path.join(secondProjectRoot, "天台追光-02-余温.mp4");
    fs.copyFileSync(input.mediaPaths[3], secondProjectMedia);
    insertAsset.run(
      "21111111-5555-4555-8555-555555555555",
      SECOND_PROJECT_ID,
      secondProjectMedia,
      fileHash(secondProjectMedia),
      fileSize(secondProjectMedia),
      input.thumbnailPaths[3],
      "2026-11-20 10:07:00",
      "2026-11-20 10:07:00",
      "2026-11-20 10:07:00",
    );

    db.prepare(
      "INSERT INTO providers (id, display_name, adapter_type, base_url, default_model, enabled, timeout_ms, max_retries, input_price_per_million, output_price_per_million) VALUES (?, '本机剧情分析', 'openai-compatible', 'https://api.example.invalid/v1', 'muxi-story-pro', 1, 60000, 2, 3, 15)"
    ).run(PROVIDER_ID);
    db.prepare(
      "INSERT INTO provider_roles (role, provider_id, model) VALUES ('story_analysis', ?, 'muxi-story-pro')"
    ).run(PROVIDER_ID);

    const insertAnalysis = db.prepare(
      `INSERT INTO analysis_runs (id, project_id, asset_id, provider_id, model, prompt_version, status, summary, input_tokens, output_tokens, estimated_cost_usd, created_at)
       VALUES (?, ?, ?, ?, 'muxi-story-pro', 'analysis-v2-scene-evidence', 'completed', ?, 1840, 620, 0.0148, ?)`
    );
    ASSETS.forEach((asset, index) => {
      insertAnalysis.run(
        `51111111-1111-4111-8111-11111111111${index + 1}`,
        PROJECT_ID,
        asset.id,
        PROVIDER_ID,
        index === 0 ? "雨夜重逢，试探与迟到的告白构成主要情绪线。" : "人物关系推进，保留停顿与回头作为高光落点。",
        `2026-11-20 10:1${index + 1}:00`,
      );
    });
    insertAnalysis.run(
      "51111111-2222-4222-8222-222222222222",
      SECOND_PROJECT_ID,
      "21111111-5555-4555-8555-555555555555",
      PROVIDER_ID,
      "天台独白，作为下一集的开场悬念。",
      "2026-11-20 10:20:00",
    );

    const insertEvidence = db.prepare(
      `INSERT INTO evidence (id, project_id, asset_id, kind, start_ms, end_ms, text, frame_path, confidence, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'high', ?, ?)`
    );
    const evidenceRows = [
      [EVIDENCE_IDS.sceneOne, PROJECT_ID, ASSETS[0].id, "scene", 0, 2600, "镜头 1 · 雨夜街道，人物撑伞靠近", input.evidencePaths[0], "ffmpeg-scene", "2026-11-20 10:10:00"],
      [EVIDENCE_IDS.sceneTwo, PROJECT_ID, ASSETS[0].id, "scene", 2600, 8000, "镜头 2 · 伞下停顿，视线避开", input.evidencePaths[1], "ffmpeg-scene", "2026-11-20 10:10:01"],
      [EVIDENCE_IDS.sceneThree, PROJECT_ID, ASSETS[1].id, "scene", 500, 4700, "镜头 1 · 告白前的沉默，雨声压低环境音", input.evidencePaths[2], "ffmpeg-scene", "2026-11-20 10:10:02"],
      [EVIDENCE_IDS.sceneFour, PROJECT_ID, ASSETS[2].id, "scene", 900, 5400, "镜头 1 · 回头，伞沿遮住半张脸", input.evidencePaths[3], "ffmpeg-scene", "2026-11-20 10:10:03"],
      [EVIDENCE_IDS.sceneFive, PROJECT_ID, ASSETS[3].id, "scene", 0, 3900, "镜头 1 · 天台逆光独白", input.evidencePaths[4], "ffmpeg-scene", "2026-11-20 10:10:04"],
      [EVIDENCE_IDS.transcript, PROJECT_ID, ASSETS[1].id, "transcript", 4300, 7200, "如果我早一点说出口，是不是就不一样了？", null, "whisper.cpp", "2026-11-20 10:11:00"],
      [EVIDENCE_IDS.a1TranscriptOne, PROJECT_ID, ASSETS[0].id, "transcript", 400, 2000, "你终于来了。", null, "whisper.cpp", "2026-11-20 10:11:01"],
      [EVIDENCE_IDS.a1TranscriptTwo, PROJECT_ID, ASSETS[0].id, "transcript", 2400, 4500, "我以为，你不会再回头。", null, "whisper.cpp", "2026-11-20 10:11:02"],
    ] as const;
    for (const row of evidenceRows) {
      insertEvidence.run(...row);
    }

    const insertCandidate = db.prepare(
      `INSERT INTO candidates (
         id, asset_id, project_id, start_ms, end_ms, reason, evidence_ids, risk_flags,
         confidence, source, review_status, evidence_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?)`
    );
    const candidateRows = [
      [CANDIDATE_IDS.hook, ASSETS[0].id, 200, 3200, "雨夜递伞后的停顿与眼神变化，适合做开场钩子。", JSON.stringify([EVIDENCE_IDS.sceneOne, EVIDENCE_IDS.sceneTwo]), "[]", "high", "approved", "verified", "2026-11-20 10:20:00"],
      [CANDIDATE_IDS.turn, ASSETS[1].id, 800, 4200, "告白前长达 3 秒的沉默，适合作为反转前留白。", JSON.stringify([EVIDENCE_IDS.sceneThree]), JSON.stringify(["对白音量偏低"]), "medium", "approved", "verified", "2026-11-20 10:21:00"],
      [CANDIDATE_IDS.payoff, ASSETS[2].id, 1000, 5000, "伞下回头形成情绪钩子，可与前一段对白直接咬合。", JSON.stringify([EVIDENCE_IDS.sceneFour]), "[]", "high", "approved", "human_verified", "2026-11-20 10:22:00"],
      [CANDIDATE_IDS.rooftop, ASSETS[3].id, 100, 3600, "天台逆光独白，画面留白充足，适合做预告开场。", JSON.stringify([EVIDENCE_IDS.sceneFive]), "[]", "medium", "pending", "verified", "2026-11-20 10:23:00"],
      [CANDIDATE_IDS.inferred, ASSETS[0].id, 3400, 6000, "模型推测的沉默镜头，但没有引用有效场景证据。", "[]", JSON.stringify(["模型推断 · 未引用场景证据"]), "low", "rejected", "inferred", "2026-11-20 10:24:00"],
      [CANDIDATE_IDS.transcript, ASSETS[1].id, 4300, 7200, "对白点题，适合放在结尾字幕前。", JSON.stringify([EVIDENCE_IDS.transcript]), "[]", "high", "pending", "transcript_supported", "2026-11-20 10:25:00"],
    ] as const;
    for (const row of candidateRows) {
      insertCandidate.run(
        row[0], row[1], PROJECT_ID, row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9], row[10], row[10],
      );
    }

    db.prepare(
      `INSERT INTO batches (id, project_id, name, target_count, min_count, max_count, duration_min_sec, duration_max_sec, quality_threshold, dedupe_threshold, strategy, status, estimated_capacity_min, estimated_capacity_max, estimated_reason, platform, aspect_ratio, created_at, updated_at)
       VALUES (?, ?, '雨夜告白 · 首轮', 3, 1, 8, 8, 30, 'medium', 0.65, 'auto', 'ready_to_render', 2, 3, '3 条带证据候选可用于组合', 'douyin', 'original', ?, ?)`
    ).run("61111111-1111-4111-8111-111111111111", PROJECT_ID, "2026-11-20 10:30:00", "2026-11-20 11:00:00");

    db.prepare(
      `INSERT INTO variants (id, batch_id, strategy_type, title, hook, synopsis, status, plan_status, created_at, updated_at)
       VALUES (?, ?, 'hook_reversal', '雨夜反转版', '她在雨里回头，却认错了人。', '开场相遇，中段告白，结尾回头形成反转钩子。', 'ready', 'valid', ?, ?)`
    ).run(
      "71111111-1111-4111-8111-111111111111",
      "61111111-1111-4111-8111-111111111111",
      "2026-11-20 10:31:00",
      "2026-11-20 11:00:00",
    );

    const insertSegment = db.prepare(
      "INSERT INTO variant_segments (id, variant_id, candidate_id, order_index, role, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    insertSegment.run("81111111-1111-4111-8111-111111111111", "71111111-1111-4111-8111-111111111111", CANDIDATE_IDS.hook, 0, "hook", 300, 2800);
    insertSegment.run("81111111-2222-4222-8222-222222222222", "71111111-1111-4111-8111-111111111111", CANDIDATE_IDS.turn, 1, "body", 1000, 4200);
    insertSegment.run("81111111-3333-4333-8333-333333333333", "71111111-1111-4111-8111-111111111111", CANDIDATE_IDS.payoff, 2, "payoff", 1200, 5000);

    db.prepare(
      "INSERT INTO variant_plan_versions (id, variant_id, version, segments, label, created_at) VALUES (?, ?, 1, ?, '初版：钩子 / 推进 / 反转', ?)"
    ).run(
      "91111111-1111-4111-8111-111111111111",
      "71111111-1111-4111-8111-111111111111",
      JSON.stringify([
        { candidateId: CANDIDATE_IDS.hook, startMs: 300, endMs: 2800, role: "hook" },
        { candidateId: CANDIDATE_IDS.turn, startMs: 1000, endMs: 4200, role: "body" },
        { candidateId: CANDIDATE_IDS.payoff, startMs: 1200, endMs: 5000, role: "payoff" },
      ]),
      "2026-11-20 10:32:00",
    );

    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status, created_at) VALUES (?, ?, ?, '雨夜反转版 · 成片', 300, 2800, 'derived', ?)"
    ).run("c1111111-1111-4111-8111-111111111111", ASSETS[0].id, PROJECT_ID, "2026-11-20 11:00:00");
    db.prepare(
      "INSERT INTO clips (id, asset_id, project_id, name, start_ms, end_ms, status, created_at) VALUES (?, ?, ?, '雨夜告白 · 单片段', 800, 4200, 'derived', ?)"
    ).run("c1111111-2222-4222-8222-222222222222", ASSETS[1].id, PROJECT_ID, "2026-11-20 10:50:00");

    const insertJob = db.prepare(
      `INSERT INTO render_jobs (id, clip_id, project_id, output_path, status, progress_stage, progress_percent, variant_id, batch_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'completed', 'done', 100, ?, ?, ?, ?)`
    );
    insertJob.run(
      "d1111111-1111-4111-8111-111111111111",
      "c1111111-1111-4111-8111-111111111111",
      PROJECT_ID,
      input.variantRenderPath,
      "71111111-1111-4111-8111-111111111111",
      "61111111-1111-4111-8111-111111111111",
      "2026-11-20 11:20:00",
      "2026-11-20 11:22:00",
    );
    insertJob.run(
      "d1111111-2222-4222-8222-222222222222",
      "c1111111-2222-4222-8222-222222222222",
      PROJECT_ID,
      input.singleRenderPath,
      null,
      null,
      "2026-11-20 11:10:00",
      "2026-11-20 11:12:00",
    );

    const checks = JSON.stringify([
      { checkId: "decode", category: "format", severity: "blocker", status: "passed", message: "FFprobe 可解码" },
      { checkId: "duration", category: "timing", severity: "blocker", status: "passed", message: "时长符合预期" },
    ]);
    db.prepare(
      "INSERT INTO qa_reports (id, render_job_id, overall_status, checks, created_at) VALUES (?, ?, 'passed', ?, ?)"
    ).run("e1111111-1111-4111-8111-111111111111", "d1111111-1111-4111-8111-111111111111", checks, "2026-11-20 11:22:30");
    db.prepare(
      "INSERT INTO qa_reports (id, render_job_id, overall_status, checks, created_at) VALUES (?, ?, 'warning', ?, ?)"
    ).run("e1111111-2222-4222-8222-222222222222", "d1111111-2222-4222-8222-222222222222", checks, "2026-11-20 11:12:30");

    db.prepare(
      "INSERT INTO approvals (id, render_job_id, decision, reason, reviewer_label, qa_report_id, created_at) VALUES (?, ?, 'approved', '节奏与证据核对完成，可交付。', '林剪辑', ?, ?)"
    ).run("f1111111-1111-4111-8111-111111111111", "d1111111-1111-4111-8111-111111111111", "e1111111-1111-4111-8111-111111111111", "2026-11-20 11:25:00");

    db.prepare(
      `INSERT INTO export_records (id, project_id, render_job_id, variant_id, source_path, target_path, file_name, format, params_json, status, file_size_bytes, content_hash, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'mp4', '{"mode":"stream_copy"}', 'exported', ?, ?, ?, ?)`
    ).run(
      "f1111111-2222-4222-8222-222222222222",
      PROJECT_ID,
      "d1111111-1111-4111-8111-111111111111",
      "71111111-1111-4111-8111-111111111111",
      input.variantRenderPath,
      input.exportedPath,
      "雨夜反转版-已交付.mp4",
      fileSize(input.exportedPath),
      fileHash(input.exportedPath),
      "2026-11-20 11:30:00",
      "2026-11-20 11:30:02",
    );

    db.prepare(
      "INSERT INTO task_events (task_id, sequence, event_type, stage, progress, message, created_at) VALUES (?, 1, 'completed', 'done', 100, '渲染完成并通过 QA', ?)"
    ).run("d1111111-1111-4111-8111-111111111111", "2026-11-20 11:22:00");
    db.prepare(
      "INSERT INTO task_events (task_id, sequence, event_type, stage, progress, message, created_at) VALUES (?, 2, 'export_completed', 'exported', 100, '导出完成并写入 SHA-256', ?)"
    ).run("d1111111-1111-4111-8111-111111111111", "2026-11-20 11:30:02");
  } finally {
    db.close();
  }
}

async function waitForImages(): Promise<void> {
  await page.waitForFunction(() => Array.from(document.images).every((image) => image.complete));
  await page.waitForTimeout(300);
}

async function capture(name: string): Promise<void> {
  await waitForImages();
  await page.screenshot({ path: path.join(screenshotDir, name), animations: "disabled" });
}

async function stubDirectory(target: string): Promise<void> {
  await app.evaluate(({ dialog }, selectedPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedPath] });
  }, target);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-p0b-visual-"));
  userData = path.join(tempRoot, "userData");
  projectRoot = path.join(tempRoot, "project");
  secondProjectRoot = path.join(tempRoot, "project-2");
  exportDir = path.join(tempRoot, "export");
  const mediaDir = path.join(tempRoot, "media");
  const renderDir = path.join(tempRoot, "renders");
  const thumbnailDir = path.join(userData, "thumbnails", PROJECT_ID);
  const evidenceDir = path.join(tempRoot, "evidence");
  const dataDir = path.join(userData, "data");
  for (const directory of [projectRoot, secondProjectRoot, exportDir, mediaDir, renderDir, thumbnailDir, evidenceDir, dataDir]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  fs.mkdirSync(screenshotDir, { recursive: true });
  fs.mkdirSync(acceptanceDir, { recursive: true });

  const mediaPaths = ASSETS.map((asset) => path.join(mediaDir, asset.fileName));
  ASSETS.forEach((asset, index) => generateClip(mediaPaths[index], asset));
  fs.copyFileSync(mediaPaths[0], path.join(projectRoot, ASSETS[0].fileName));
  fs.copyFileSync(mediaPaths[1], path.join(projectRoot, ASSETS[1].fileName));
  fs.copyFileSync(mediaPaths[2], path.join(projectRoot, ASSETS[2].fileName));
  fs.copyFileSync(mediaPaths[3], path.join(projectRoot, ASSETS[3].fileName));
  const projectMediaPaths = ASSETS.map((asset) => path.join(projectRoot, asset.fileName));

  const thumbnailPaths = ASSETS.map((asset) => path.join(thumbnailDir, `${asset.id}.jpg`));
  ASSETS.forEach((asset, index) => generateImage(projectMediaPaths[index], thumbnailPaths[index], 1.2));
  const evidencePaths = [
    path.join(evidenceDir, "scene-one.jpg"),
    path.join(evidenceDir, "scene-two.jpg"),
    path.join(evidenceDir, "scene-three.jpg"),
    path.join(evidenceDir, "scene-four.jpg"),
    path.join(evidenceDir, "scene-five.jpg"),
  ];
  evidencePaths.forEach((outputPath, index) => {
    generateImage(projectMediaPaths[Math.min(index, projectMediaPaths.length - 1)], outputPath, 0.7 + index * 0.6);
  });

  const variantRenderPath = path.join(renderDir, "雨夜反转版-成片.mp4");
  const singleRenderPath = path.join(renderDir, "雨夜告白-单片段.mp4");
  const exportedPath = path.join(exportDir, "雨夜反转版-已交付.mp4");
  fs.copyFileSync(projectMediaPaths[0], variantRenderPath);
  fs.copyFileSync(projectMediaPaths[1], singleRenderPath);
  fs.copyFileSync(variantRenderPath, exportedPath);

  dbPath = path.join(dataDir, "muxi.db");
  seedDatabase({ mediaPaths: projectMediaPaths, thumbnailPaths, evidencePaths, variantRenderPath, singleRenderPath, exportedPath });

  app = await electron.launch({
    args: [
      "--disable-gpu",
      "--disable-crashpad-reporter",
      "--force-device-scale-factor=1",
      path.join(root, "dist", "main", "index.js"),
    ],
    cwd: root,
    env: { ...process.env, MUXI_USER_DATA_DIR: userData },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => console.error("[renderer pageerror]", error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error("[renderer console]", message.text());
  });
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: "项目管理", exact: true }).click();
  const keySeeded = await page.evaluate(async ({ providerId }) =>
    (window as any).muxi.providers.update({
      providerId,
      apiKey: "sk-p0b-visual-placeholder",
    }), { providerId: PROVIDER_ID });
  expect(keySeeded.ok).toBe(true);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900]);
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await expect(page.getByTestId("project-card")).toHaveCount(2);
});

test.afterAll(async () => {
  try { await app?.close(); } catch { /* already closed */ }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("captures the six P0-B pages with real media and seeded workflow state", async () => {
  await capture("01-projects.png");

  await page.getByTestId("project-card").first().click();
  await page.getByTestId("mode-pro").click();
  await expect(page).toHaveURL(/\/project\/[^/]+\/assets$/);
  await expect(page.getByRole("heading", { name: "素材管理" })).toBeVisible();
  await expect(page.getByText("扫描完成")).toBeVisible();
  await capture("02-assets.png");

  await page.getByRole("link", { name: "内容理解" }).click();
  await expect(page.getByRole("heading", { name: "AI 识别" })).toBeVisible();
  await expect(page.getByText("你终于来了。")).toBeVisible();
  await page.getByRole("button", { name: "请求预览" }).click();
  await expect(page.getByText("云端请求预览", { exact: true })).toBeVisible();
  await expect(page.getByText("本机剧情分析").first()).toBeVisible();
  await capture("03-analysis.png");

  await page.getByRole("link", { name: "高光审核" }).click();
  await expect(page.getByRole("heading", { name: "高光审核" })).toBeVisible();
  await expect(page.getByText("雨夜递伞后的停顿与眼神变化，适合做开场钩子。").first()).toBeVisible();
  await capture("04-candidates.png");

  await page.getByRole("link", { name: "组合编排" }).click();
  await expect(page.getByRole("heading", { name: "组合编排" })).toBeVisible();
  await expect(page.getByText("可用片段池")).toBeVisible();
  await expect(page.getByText("天台逆光独白，画面留白充足，适合做预告开场。")).toHaveCount(0);
  await expect(page.getByText("已审核").first()).toBeVisible();
  await expect(page.getByText("方案已校验").first()).toBeVisible();
  await capture("05-composition.png");

  await page.getByRole("link", { name: "交付导出" }).click();
  await expect(page.getByRole("heading", { name: "导出成片" })).toBeVisible();
  await expect(page.getByText("已渲染成片", { exact: true })).toBeVisible();
  await expect(page.getByText("雨夜反转版-成片.mp4").first()).toBeVisible();
  await stubDirectory(exportDir);
  await page.getByTestId("export-choose-dir").click();
  await expect(page.getByTestId("export-submit")).toBeEnabled();
  await capture("06-export.png");

  for (const name of ["01-projects.png", "02-assets.png", "03-analysis.png", "04-candidates.png", "05-composition.png", "06-export.png"]) {
    expect(fs.statSync(path.join(screenshotDir, name)).size).toBeGreaterThan(20_000);
  }
});

test("keeps all six pages free of horizontal overflow at 1120x720", async () => {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1120, 720);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1120, 720]);

  const routes = [
    { hash: "#/projects", title: "项目总览" },
    { hash: `#/project/${PROJECT_ID}/assets`, title: "素材管理" },
    { hash: `#/project/${PROJECT_ID}/analysis`, title: "AI 识别" },
    { hash: `#/project/${PROJECT_ID}/candidates`, title: "高光审核" },
    { hash: `#/project/${PROJECT_ID}/composition`, title: "组合编排" },
    { hash: `#/project/${PROJECT_ID}/export`, title: "导出成片" },
  ];

  for (const route of routes) {
    await page.evaluate((hash) => { window.location.hash = hash; }, route.hash);
    await expect(page.getByRole("heading", { name: route.title })).toBeVisible();
    await page.waitForTimeout(350);
    const sizes = await page.evaluate(() => {
      const content = document.querySelector(".mui-content") as HTMLElement;
      const pageElement = document.querySelector(".mui-page") as HTMLElement;
      return {
        innerWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        contentClientWidth: content.clientWidth,
        contentScrollWidth: content.scrollWidth,
        pageClientWidth: pageElement.clientWidth,
        pageScrollWidth: pageElement.scrollWidth,
      };
    });
    expect(sizes.documentWidth, `${route.title} document overflow`).toBeLessThanOrEqual(sizes.innerWidth + 1);
    expect(sizes.contentScrollWidth, `${route.title} content overflow`).toBeLessThanOrEqual(sizes.contentClientWidth + 1);
    expect(sizes.pageScrollWidth, `${route.title} page overflow`).toBeLessThanOrEqual(sizes.pageClientWidth + 1);
  }
});

test("keeps the shell accessible and turns the assistant into a narrow-window drawer", async () => {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1120, 720);
  });
  await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1120, 720]);

  await page.evaluate(() => { window.location.hash = "#/projects"; });
  await expect(page.getByRole("heading", { name: "项目总览" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "主导航", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "首页", exact: true })).toHaveAttribute("aria-label", "首页");

  const skipLink = page.getByRole("link", { name: "跳到主要内容" });
  await skipLink.focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => page.evaluate(() => document.activeElement?.id)).toBe("mui-main-content");
  await expect(page).toHaveURL(/\/projects$/);

  const assistantTrigger = page.getByTitle("打开小幕助手");
  await assistantTrigger.focus();
  await assistantTrigger.click();
  const drawer = page.locator("#muxi-assistant-panel");
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute("role", "dialog");
  await expect(drawer).toHaveAttribute("aria-modal", "true");
  await expect(drawer).toHaveAttribute("aria-labelledby", "muxi-assistant-title");
  await expect(page.locator(".mui-assistant-backdrop")).toBeVisible();
  await expect.poll(async () => page.evaluate(() => document.activeElement?.id)).toBe("muxi-assistant-panel");
  await capture("07-assistant-drawer-1120.png");

  const drawerButtons = drawer.getByRole("button");
  const firstDrawerButton = drawerButtons.first();
  const lastDrawerButton = drawerButtons.last();
  await lastDrawerButton.focus();
  await page.keyboard.press("Tab");
  await expect(firstDrawerButton).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(lastDrawerButton).toBeFocused();

  const geometry = await page.evaluate(() => {
    const panel = document.querySelector("#muxi-assistant-panel") as HTMLElement;
    const rect = panel.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      panelLeft: rect.left,
      panelRight: rect.right,
      panelWidth: rect.width,
    };
  });
  expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth + 1);
  expect(geometry.panelLeft).toBeGreaterThanOrEqual(0);
  expect(geometry.panelRight).toBeLessThanOrEqual(geometry.viewportWidth + 1);
  expect(geometry.panelWidth).toBeLessThanOrEqual(360);

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(assistantTrigger).toBeFocused();
});

test("audits all twelve workspaces across five desktop sizes", async () => {
  const routes = [
    { slug: "projects", hash: "#/projects", title: "项目总览" },
    { slug: "assets", hash: `#/project/${PROJECT_ID}/assets`, title: "素材管理" },
    { slug: "analysis", hash: `#/project/${PROJECT_ID}/analysis`, title: "AI 识别" },
    { slug: "candidates", hash: `#/project/${PROJECT_ID}/candidates`, title: "高光审核" },
    { slug: "composition", hash: `#/project/${PROJECT_ID}/composition`, title: "组合编排" },
    { slug: "batches", hash: `#/project/${PROJECT_ID}/batches`, title: "批量生产" },
    { slug: "tasks", hash: `#/project/${PROJECT_ID}/tasks`, title: "任务中心" },
    { slug: "reports", hash: `#/project/${PROJECT_ID}/reports`, title: "批次报告" },
    { slug: "clips", hash: `#/project/${PROJECT_ID}/clips`, title: "剪辑片段" },
    { slug: "renders", hash: `#/project/${PROJECT_ID}/renders`, title: "渲染任务" },
    { slug: "export", hash: `#/project/${PROJECT_ID}/export`, title: "导出成片" },
    { slug: "settings", hash: "#/settings", title: "设置" },
  ];
  const sizes: Array<[number, number]> = [
    [1440, 900],
    [1280, 800],
    [1024, 768],
    [768, 900],
    [640, 800],
  ];

  const dimContrast = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const parse = (value: string) => {
      const normalized = value.trim();
      const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(normalized);
      if (hex) {
        const raw = hex[1].length === 3 ? hex[1].split("").map((channel) => channel + channel).join("") : hex[1];
        return [0, 2, 4].map((offset) => Number.parseInt(raw.slice(offset, offset + 2), 16) / 255);
      }
      const rgb = /^rgb\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)\s*\)$/i.exec(normalized);
      return rgb ? rgb.slice(1, 4).map((channel) => Number(channel) / 255) : null;
    };
    const luminance = (rgb: number[]) => {
      const linear = rgb.map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const foreground = parse(style.getPropertyValue("--color-text-dim"));
    const background = parse(style.getPropertyValue("--panel-bg"));
    if (!foreground || !background) return 0;
    const light = Math.max(luminance(foreground), luminance(background));
    const dark = Math.min(luminance(foreground), luminance(background));
    return (light + 0.05) / (dark + 0.05);
  });
  console.log(`UI_CONTRAST ${JSON.stringify({ textDimOnPanel: Number(dimContrast.toFixed(2)) })}`);
  expect(dimContrast, "dim text contrast on panel background").toBeGreaterThanOrEqual(4.5);

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setMinimumSize(0, 0);
  });

  const auditIssues: Array<{ severity: string; kind: string; where: string; detail: string }> = [];

  for (const [width, height] of sizes) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
    }, { width, height });
    await expect.poll(async () => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);

    for (const route of routes) {
      await page.evaluate((hash) => { window.location.hash = hash; }, route.hash);
      await expect(page.getByRole("heading", { name: route.title })).toBeVisible();
      await page.waitForTimeout(250);

      const metrics = await page.evaluate(({ label }) => {
        const content = document.querySelector(".mui-content") as HTMLElement | null;
        const pageElement = document.querySelector(".mui-page") as HTMLElement | null;
        const issues: Array<{ severity: string; kind: string; where: string; detail: string }> = [];
        const visible = (element: Element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0;
        };
        const accessibleName = (element: Element) =>
          `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""} ${element.textContent ?? ""}`.trim();
        const insideHorizontalScroller = (element: Element) => {
          let parent = element.parentElement;
          while (parent) {
            const overflowX = getComputedStyle(parent).overflowX;
            if (overflowX === "auto" || overflowX === "scroll") return true;
            parent = parent.parentElement;
          }
          return false;
        };

        const ids = new Map<string, number>();
        for (const element of Array.from(document.querySelectorAll("[id]"))) {
          const id = element.id;
          if (!id) continue;
          ids.set(id, (ids.get(id) ?? 0) + 1);
        }
        for (const [id, count] of ids) {
          if (count > 1) issues.push({ severity: "P1", kind: "duplicate-id", where: label, detail: `${id} x${count}` });
        }

        for (const element of Array.from(document.querySelectorAll("button, a[href]"))) {
          if (!visible(element)) continue;
          const rect = element.getBoundingClientRect();
          if (!insideHorizontalScroller(element) && (rect.right > window.innerWidth + 1 || rect.left < -1)) {
            issues.push({
              severity: "P0",
              kind: "control-outside-viewport",
              where: label,
              detail: `${element.tagName.toLowerCase()} "${accessibleName(element).slice(0, 40)}" x=${Math.round(rect.left)}..${Math.round(rect.right)}`,
            });
          }
          if (!accessibleName(element)) {
            issues.push({
              severity: "P1",
              kind: "missing-accessible-name",
              where: label,
              detail: element.outerHTML.slice(0, 220),
            });
          }
        }

        for (const image of Array.from(document.querySelectorAll("img"))) {
          if (visible(image) && !image.hasAttribute("alt")) {
            issues.push({ severity: "P2", kind: "image-without-alt", where: label, detail: image.getAttribute("src")?.slice(-60) ?? "" });
          }
        }

        for (const element of Array.from(document.querySelectorAll("body *"))) {
          if (element.childElementCount > 0 || !(element.textContent ?? "").trim()) continue;
          const style = getComputedStyle(element);
          if (style.textOverflow === "ellipsis") continue;
          if (style.overflowX === "visible" && style.overflowY === "visible") continue;
          if (element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1) {
            issues.push({
              severity: "P1",
              kind: "clipped-text",
              where: label,
              detail: `${element.tagName.toLowerCase()} "${(element.textContent ?? "").trim().slice(0, 40)}" ${element.scrollWidth}>${element.clientWidth}`,
            });
          }
        }

        return {
          innerWidth: window.innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          contentClientWidth: content?.clientWidth ?? 0,
          contentScrollWidth: content?.scrollWidth ?? 0,
          pageClientWidth: pageElement?.clientWidth ?? 0,
          pageScrollWidth: pageElement?.scrollWidth ?? 0,
          blurredElements: Array.from(document.querySelectorAll("body *")).filter((element) => {
            const style = getComputedStyle(element);
            return visible(element) && style.backdropFilter !== "none" && style.backdropFilter !== "";
          }).length,
          maxBlurPx: Math.max(0, ...Array.from(document.querySelectorAll("body *")).filter(visible).map((element) => {
            const match = /blur\(([\d.]+)px\)/.exec(getComputedStyle(element).backdropFilter);
            return match ? Number(match[1]) : 0;
          })),
          issues,
        };
      }, { label: `${route.title} ${width}x${height}` });

      const label = `${route.title} ${width}x${height}`;
      expect(metrics.documentWidth, `${label} document overflow`).toBeLessThanOrEqual(metrics.innerWidth + 1);
      expect(metrics.contentScrollWidth, `${label} content overflow`).toBeLessThanOrEqual(metrics.contentClientWidth + 1);
      expect(metrics.pageScrollWidth, `${label} page overflow`).toBeLessThanOrEqual(metrics.pageClientWidth + 1);
      expect(metrics.blurredElements, `${label} backdrop-filter overuse`).toBeLessThanOrEqual(3);
      expect(metrics.maxBlurPx, `${label} backdrop-filter blur radius`).toBeLessThanOrEqual(28);
      auditIssues.push(...metrics.issues);
      if (metrics.blurredElements > 0) {
        auditIssues.push({
          severity: "INFO",
          kind: "backdrop-filter",
          where: `${route.title} ${width}x${height}`,
          detail: `count=${metrics.blurredElements} maxBlur=${metrics.maxBlurPx}px`,
        });
      }

      if ([1440, 1024, 640].includes(width)) {
        await page.screenshot({
          path: path.join(acceptanceDir, `${route.slug}-${width}x${height}.jpg`),
          type: "jpeg",
          quality: 68,
          animations: "disabled",
        });
      }
    }
  }

  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setMinimumSize(1120, 720);
    win?.setContentSize(1440, 900);
  });

  const uniqueIssues = Array.from(
    new Map(auditIssues.map((issue) => [`${issue.severity}|${issue.kind}|${issue.where}|${issue.detail}`, issue])).values(),
  );
  const actionableIssues = uniqueIssues.filter((issue) => issue.severity !== "INFO");
  const missingNames = actionableIssues.filter((issue) => issue.kind === "missing-accessible-name");
  const blurSummary = uniqueIssues
    .filter((issue) => issue.kind === "backdrop-filter")
    .reduce<Record<string, { max: number; pages: number }>>((summary, issue) => {
      const match = /count=(\d+) maxBlur=([\d.]+)px/.exec(issue.detail);
      if (!match) return summary;
      const size = issue.where.split(" ").slice(-1)[0];
      summary[size] ??= { max: 0, pages: 0 };
      summary[size].max = Math.max(summary[size].max, Number(match[1]));
      summary[size].pages += 1;
      return summary;
    }, {});
  console.log(`UI_AUDIT_SUMMARY ${JSON.stringify({
    total: actionableIssues.length,
    info: uniqueIssues.length - actionableIssues.length,
    byKind: Object.fromEntries(
      Object.entries(actionableIssues.reduce<Record<string, number>>((summary, issue) => {
        summary[issue.kind] = (summary[issue.kind] ?? 0) + 1;
        return summary;
      }, {})),
    ),
    missingNames: Array.from(new Map(missingNames.map((issue) => [issue.detail, issue])).values()),
    backdropFilters: blurSummary,
  }, null, 2)}`);
  expect(actionableIssues.filter((issue) => issue.severity === "P0"), "P0 UI audit issues").toEqual([]);
  expect(actionableIssues.filter((issue) => issue.severity === "P1"), "P1 UI audit issues").toEqual([]);
});
