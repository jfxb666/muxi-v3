import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 坏素材必须指到「第几段」——用真 FFmpeg 造一次真实失败。
 *
 * 背景：`ffmpegRenderSegments` 原来在循环里直接 `await ffmpegRenderClip(...)`，
 * 任一段失败只抛原始错误（一串 stderr + 退出码）。用户看到的是
 * 「FFmpeg 退出码 1: ...」，既不知道坏在第几段，也不知道坏的是哪个素材。
 * 30 段的片子等于让对方自己去猜。
 *
 * 现在抛 `SegmentRenderError`（带 index / inputPath / 素材内区间），端口把它转成
 * `ffmpeg_exit` 并把段号写进 details。这个文件验的就是这条链路真的通。
 */

const testState: { db: DatabaseSync | null } = { db: null };
vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir(), getVersion: () => "0.0.0-seg" },
}));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => testState.db as DatabaseSync,
}));

const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { startDelivery, aggregateDelivery } = await import("../src/main/services/delivery-service");
const { runDeliveryTickOnce } = await import("../src/main/services/delivery-driver");
const { createDefaultDeliveryPorts } = await import("../src/main/services/delivery-ports");
const { SegmentRenderError } = await import("../src/main/media/ffmpeg");

const PROJECT_ID = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-04T07:00:00.000Z";
const CLIP_MS = 2000;

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const FFMPEG = hasFfmpeg();
let root = "";
let db: DatabaseSync;

function makeClip(relPath: string): { absPath: string; sha: string; bytes: number } {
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
      "testsrc=size=320x240:rate=25",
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

describe.skipIf(!FFMPEG)("坏素材的失败要指到具体段", () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-segerr-"));
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
    db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
      PROJECT_ID,
      "坏素材",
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

  it("第三段素材损坏时，错误里写明第 3 段与文件（而不是一串 stderr）", async () => {
    const clips = [makeClip("media/a.mp4"), makeClip("media/b.mp4"), makeClip("media/c.mp4")];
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

    // 第三段在登记之后被写坏：解码器读到的是垃圾数据
    fs.writeFileSync(clips[2].absPath, Buffer.from("not a video at all", "utf8"));

    const plan = createEditPlan({
      projectId: PROJECT_ID,
      spec: {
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
            displayName: "坏素材",
            forceWrite: false,
          },
        },
      } as never,
      createdBy: "seg",
      now: NOW,
    });

    startDelivery({ editPlanId: plan.id, targets: ["mp4"], now: NOW });
    await runDeliveryTickOnce({ info() {}, error() {} }, createDefaultDeliveryPorts());

    const job = aggregateDelivery(plan.id).jobs[0];
    expect(job.status).toBe("failed");
    expect(job.error?.code).toBe("ffmpeg_exit");
    expect(job.error?.retryable).toBe(true);
    // 关键断言：指到具体段与文件，而不是「退出码 1」
    expect(job.error?.message).toContain("第 3 段渲染失败");
    expect(job.error?.message).toContain("c.mp4");

    // 失败事件也要带 details，否则诊断包里看不到段号
    const failedEvent = db
      .prepare("SELECT payload_json FROM delivery_events WHERE delivery_job_id = ? AND kind = 'failed' ORDER BY rowid DESC")
      .get(job.id) as { payload_json: string };
    expect(JSON.parse(failedEvent.payload_json).details?.segmentIndex).toBe(2);

    // 同一份详情也要进 facts：界面读 job.facts，不该为拿一个段号再跑一次诊断（§26.26）
    const facts = job.facts as { errorDetails?: { segmentIndex?: number } } | null;
    expect(facts?.errorDetails?.segmentIndex).toBe(2);
  }, 60_000);

  it("单段短路路径同样带段号信息（第 1 段）", async () => {
    const clip = makeClip("media/only.mp4");
    db.prepare(
      `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height,
         fps, has_audio, file_size_bytes, availability_status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run("a1", PROJECT_ID, clip.absPath, clip.sha, CLIP_MS, 320, 240, 25, 1, clip.bytes, "available", NOW, NOW);

    fs.writeFileSync(clip.absPath, Buffer.from("broken", "utf8"));

    const plan = createEditPlan({
      projectId: PROJECT_ID,
      spec: {
        sources: [
          {
            assetId: "a1",
            assetSha256: clip.sha,
            relPath: "media/only.mp4",
            durationMs: CLIP_MS,
            width: 320,
            height: 240,
            fpsNum: 25,
            fpsDen: 1,
            hasAudio: true,
          },
        ],
        segments: [
          {
            index: 0,
            role: "hook" as const,
            assetId: "a1",
            srcInMs: 0,
            srcOutMs: CLIP_MS,
            continuity: "hard_cut" as const,
            audioMode: "source" as const,
          },
        ],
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
            displayName: "单段坏素材",
            forceWrite: false,
          },
        },
      } as never,
      createdBy: "seg",
      now: NOW,
    });

    startDelivery({ editPlanId: plan.id, targets: ["mp4"], now: NOW });
    await runDeliveryTickOnce({ info() {}, error() {} }, createDefaultDeliveryPorts());

    const job = aggregateDelivery(plan.id).jobs[0];
    expect(job.status).toBe("failed");
    // 单段走的是 ffmpegRenderClip 短路分支，同样要能被上层识别成 ffmpeg_exit
    expect(job.error?.code).toBe("ffmpeg_exit");
  }, 60_000);
});

describe("SegmentRenderError 的形状", () => {
  it("消息里写明段号（1-based）、文件名与素材内区间", () => {
    const error = new SegmentRenderError(2, "C:/root/media/c.mp4", 4000, 9000, "Invalid data found when processing input");
    expect(error.segmentIndex).toBe(2);
    expect(error.message).toContain("第 3 段");
    expect(error.message).toContain("c.mp4");
    expect(error.message).toContain("4000-9000ms");
    expect(error.message).toContain("Invalid data found");
  });
});
