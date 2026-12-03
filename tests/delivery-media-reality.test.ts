import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 用**真 FFmpeg** 跑一遍 MP4 交付，再用 ffprobe/blackdetect 验成片。
 *
 * 为什么要有这一条：其余交付测试全部注入 fake 端口，证明的是「我们的状态机对不对」，
 * 不是「ffmpeg 拼出来的片子对不对」。段时长换算、fps 取整、concat 拼接错位、
 * 段边界多切一帧——这些只有真编码器能暴露。
 *
 * 素材是 ffmpeg 现生的 2 秒彩条，不是用户片源，所以它验证的是**管道**，
 * 不是产品交付质量；真机素材验收（AC-2/AC-3）仍需人工执行。
 */

const testState: { db: DatabaseSync | null } = { db: null };
vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir(), getVersion: () => "0.0.0-media" },
}));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => testState.db as DatabaseSync,
}));

const { runMigrations } = await import("../src/main/database/migrations");
const { sha256Hex, canonicalJson } = await import("../src/main/edit-plan/canonical");
const { createEditPlan, getEditPlan } = await import("../src/main/services/edit-plan-service");
const { startDelivery, aggregateDelivery } = await import("../src/main/services/delivery-service");
const { runDeliveryTickOnce } = await import("../src/main/services/delivery-driver");
const { createDefaultDeliveryPorts } = await import("../src/main/services/delivery-ports");

const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-12-04T06:00:00.000Z";
const CLIP_MS = 2000;

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const FFMPEG = hasFfmpeg();
let root = "";
let db: DatabaseSync;

function makeClip(relPath: string, source: string): { absPath: string; sha: string; bytes: number } {
  const absPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `${source}=size=320x240:rate=25`,
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      String(CLIP_MS / 1000),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      "-y",
      absPath,
    ],
    { stdio: "ignore" },
  );
  const bytes = fs.readFileSync(absPath);
  return { absPath, sha: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
}

describe.skipIf(!FFMPEG)("真 FFmpeg：MP4 交付的成片验证", () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-media-"));
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
    db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
      PROJECT_ID,
      "真编码器",
      root,
      NOW,
      NOW,
    );
  });

  afterEach(() => {
    db.close();
    testState.db = null;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("三段各 2 秒拼成 6 秒，帧数与段边界都经得起 ffprobe 与 blackdetect", async () => {
    const clips = [
      makeClip("media/a.mp4", "testsrc"),
      makeClip("media/b.mp4", "smptebars"),
      makeClip("media/c.mp4", "rgbtestsrc"),
    ];
    const insertAsset = db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height,
         fps, has_audio, file_size_bytes, availability_status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    clips.forEach((clip, index) => {
      insertAsset.run(
        `a${index + 1}`,
        PROJECT_ID,
        clip.absPath,
        clip.sha,
        CLIP_MS,
        320,
        240,
        25,
        1,
        clip.bytes,
        "available",
        NOW,
        NOW,
      );
    });

    const spec = {
      sources: clips.map((clip, index) => ({
        assetId: `a${index + 1}`,
        assetSha256: clip.sha,
        relPath: `media/${"abc"[index]}.mp4`,
        durationMs: CLIP_MS,
        width: 320,
        height: 240,
        fpsNum: 25,
        fpsDen: 1,
        hasAudio: true,
      })),
      segments: [0, 1, 2].map((index) => ({
        index,
        role: index === 0 ? ("hook" as const) : index === 2 ? ("ending" as const) : ("body" as const),
        assetId: `a${index + 1}`,
        srcInMs: 0,
        srcOutMs: CLIP_MS,
        continuity: "hard_cut" as const,
        audioMode: "source" as const,
      })),
      style: {
        canvas: { width: 320, height: 240, fpsNum: 25, fpsDen: 1 },
        fill: "fit" as const,
        tracks: { main: 0, outro: 1, template: 2 },
      },
      audio: { mode: "source" as const, sampleRate: 48000, channels: 2, gapToleranceMs: 100 },
      captions: { mode: "none" as const, source: "ocr" as const, segments: [] },
      outro: null,
      template: null,
      delivery: {
        profileVersion: 1 as const,
        mp4: {
          container: "mp4" as const,
          videoCodec: "h264" as const,
          crf: 28,
          preset: "ultrafast",
          pixFmt: "yuv420p" as const,
          audioCodec: "aac" as const,
          audioBitrateKbps: 128,
          movflags: "+faststart" as const,
        },
        jianying: {
          draftNameTemplate: "muxi_${variantId}_v${planVersion}",
          displayName: "真编码器",
          forceWrite: false,
        },
      },
    };

    const plan = createEditPlan({
      projectId: PROJECT_ID,
      spec: spec as never,
      createdBy: "media",
      now: NOW,
    });
    expect(plan.status).toBe("validated");
    expect(plan.expectedDurationMs).toBe(CLIP_MS * 3);

    startDelivery({ editPlanId: plan.id, targets: ["mp4"], now: NOW });
    for (let tick = 0; tick < 3; tick += 1) {
      await runDeliveryTickOnce({ info() {}, error() {} }, createDefaultDeliveryPorts());
    }

    const aggregate = aggregateDelivery(plan.id);
    expect(aggregate.overall).toBe("succeeded");

    const job = aggregate.jobs[0];
    const outputPath = (job.facts as { outputPath?: string }).outputPath;
    expect(outputPath && fs.existsSync(outputPath)).toBe(true);

    // 1) 时长：真编码器的输出必须在 toleranceMs(25fps, n=3) 之内
    const durationMs = Number(
      execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", outputPath!])
        .toString()
        .trim(),
    ) * 1000;
    const frameMs = Math.ceil(1000 / 25);
    const tolerance = frameMs + 2 + 3 * frameMs;
    expect(Math.abs(durationMs - plan.expectedDurationMs)).toBeLessThanOrEqual(tolerance);

    // 2) 帧数：6 秒 25fps = 150 帧，允许 ±2 帧（编码器取整）
    const frames = Number(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-count_frames",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=nb_read_frames",
        "-of",
        "csv=p=0",
        outputPath!,
      ])
        .toString()
        .trim(),
    );
    expect(Math.abs(frames - 150)).toBeLessThanOrEqual(2);

    // 3) 黑场：三段彩条之间是硬切，不该产生黑场
    // blackdetect 把结果写在 stderr 上；execFileSync 在 stdout 被 ignore 时返回 null，改用 spawnSync。
    const blackRun = spawnSync("ffmpeg", ["-hide_banner", "-i", outputPath!, "-vf", "blackdetect=d=0.05:pix_th=0.10", "-an", "-f", "null", "-"]);
    expect(blackRun.status).toBe(0);
    const blackLog = blackRun.stderr.toString();
    expect(blackLog).not.toContain("black_start");

    // 4) 诚实标注：段序来自 CEP 回显而非解复用，所以那条 check 只能是 warn
    const sequenceCheck = job.checks.find((check) => check.id === "mp4_segment_sequence");
    expect(sequenceCheck?.status).toBe("warn");

    // 5) 画面来源：每段中点帧必须能对回声明素材（这条是 A 类 pass，不是 warn）
    const frameCheck = job.checks.find((check) => check.id === "mp4_frame_source_match");
    expect(frameCheck?.status).toBe("pass");
    // 消息必须带覆盖范围：3 段全核过，才允许说「都能对回」。
    expect(frameCheck?.message).toContain("核了 3/3 段");
    expect(frameCheck?.evidence).toMatchObject({ total: 3 });

    // 6) 投影：qa_reports 用 v2 规则集，且真写进去了
    const qa = db
      .prepare("SELECT ruleset_version, overall_status FROM qa_reports WHERE edit_plan_id = ?")
      .get(plan.id) as { ruleset_version: number; overall_status: string };
    expect(qa.ruleset_version).toBe(2);
    expect(["pass", "warn"]).toContain(qa.overall_status);

    // 7) CEP 的 sha 是可复现的：同一份 spec 再算一次必须相同
    expect(sha256Hex(canonicalJson(getEditPlan(plan.id).spec))).toBe(plan.specSha256);
  }, 60_000);
});
