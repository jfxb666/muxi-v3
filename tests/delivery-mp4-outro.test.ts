import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 片尾进 MP4：视频片尾要真的拼在最后一帧之后，图片片尾要如实承认「没进成片」。
 *
 * 旧版只产出剪映草稿，所以「片尾进 MP4」是新增能力；新增能力最容易出的错是
 * 时长对不上却照样报成功——这里用真 FFmpeg 把两种片尾各跑一遍，任何一边算错都会红。
 */

const testState: { db: DatabaseSync | null } = { db: null };
vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir(), getVersion: () => "0.0.0-outro" },
}));
vi.mock("../src/main/database/connection", () => ({
  getDatabase: () => testState.db as DatabaseSync,
}));

const { runMigrations } = await import("../src/main/database/migrations");
const { createEditPlan } = await import("../src/main/services/edit-plan-service");
const { startDelivery, aggregateDelivery } = await import("../src/main/services/delivery-service");
const { runDeliveryTickOnce } = await import("../src/main/services/delivery-driver");
const { createDefaultDeliveryPorts } = await import("../src/main/services/delivery-ports");

const PROJECT_ID = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-05T04:00:00.000Z";
const MAIN_MS = 2000;
const OUTRO_MS = 1500;
const IMAGE_OUTRO_MS = 3000;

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

function makeClip(relPath: string, source: string, ms: number): { sha: string; bytes: number } {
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
      String(ms / 1000),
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
    { stdio: "ignore" }
  );
  const bytes = fs.readFileSync(absPath);
  return { sha: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
}

function makeImage(relPath: string): { sha: string; bytes: number } {
  const absPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=navy:size=320x240", "-frames:v", "1", "-y", absPath], {
    stdio: "ignore",
  });
  const bytes = fs.readFileSync(absPath);
  return { sha: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
}

function seedAsset(id: string, relPath: string, sha: string, bytes: number, durationMs: number | null): void {
  db.prepare(
    `INSERT INTO assets (id, project_id, source_path, content_hash, duration_ms, width, height,
       fps, has_audio, file_size_bytes, availability_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, PROJECT_ID, path.join(root, relPath), sha, durationMs, 320, 240, 25, 1, bytes, "available", NOW, NOW);
}

function baseSpec(outro: unknown) {
  return {
    sources: [
      {
        assetId: "a1",
        assetSha256: "",
        relPath: "media/main.mp4",
        durationMs: MAIN_MS,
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
        role: "hook",
        assetId: "a1",
        srcInMs: 0,
        srcOutMs: MAIN_MS,
        continuity: "hard_cut",
        audioMode: "source",
      },
    ],
    style: { canvas: { width: 320, height: 240, fpsNum: 25, fpsDen: 1 }, fill: "fit", tracks: { main: 0, outro: 1, template: 2 } },
    audio: { mode: "source", sampleRate: 48000, channels: 2, gapToleranceMs: 100 },
    captions: { mode: "none", source: "ocr", segments: [] },
    outro,
    template: null,
    delivery: {
      profileVersion: 1,
      mp4: {
        container: "mp4",
        videoCodec: "h264",
        crf: 28,
        preset: "ultrafast",
        pixFmt: "yuv420p",
        audioCodec: "aac",
        audioBitrateKbps: 128,
        movflags: "+faststart",
      },
      jianying: { draftNameTemplate: "muxi_${variantId}_v${planVersion}", displayName: "片尾验证", forceWrite: false },
    },
  };
}

async function deliver(spec: ReturnType<typeof baseSpec>): Promise<{
  checks: Array<{ id: string; status: string; message: string }>;
  expectedDurationMs: number | null;
}> {
  const plan = createEditPlan({ projectId: PROJECT_ID, spec: spec as never, createdBy: "outro", now: NOW });
  expect(plan.status).toBe("validated");
  startDelivery({ editPlanId: plan.id, targets: ["mp4"], now: NOW });
  for (let tick = 0; tick < 3; tick += 1) {
    await runDeliveryTickOnce({ info() {}, error() {} }, createDefaultDeliveryPorts());
  }
  const aggregate = aggregateDelivery(plan.id);
  expect(aggregate.overall).toBe("succeeded");
  const job = aggregate.jobs[0]!;
  const checks = job.checks;
  return { checks, expectedDurationMs: plan.expectedDurationMs };
}

describe.skipIf(!FFMPEG)("片尾进 MP4", () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-outro-"));
    db = new DatabaseSync(":memory:");
    runMigrations(db);
    testState.db = db;
    db.prepare("INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?,?,?,?,?)").run(
      PROJECT_ID,
      "片尾",
      root,
      NOW,
      NOW
    );
  });

  afterEach(() => {
    db.close();
    testState.db = null;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("视频片尾真的拼在末尾：成片时长 = 主轨 + 片尾", async () => {
    const main = makeClip("media/main.mp4", "testsrc", MAIN_MS);
    const outro = makeClip("media/outro.mp4", "smptebars", OUTRO_MS);
    seedAsset("a1", "media/main.mp4", main.sha, main.bytes, MAIN_MS);
    seedAsset("o1", "media/outro.mp4", outro.sha, outro.bytes, OUTRO_MS);

    const spec = baseSpec({
      kind: "asset",
      assetId: "o1",
      libraryId: "lib1",
      relPath: "media/outro.mp4",
      assetSha256: outro.sha,
      durationMs: OUTRO_MS,
      displayName: "视频片尾",
    });
    spec.sources[0]!.assetSha256 = main.sha;

    const { checks, expectedDurationMs } = await deliver(spec);

    expect(expectedDurationMs).toBe(MAIN_MS + OUTRO_MS);
    const duration = checks.find((check) => check.id === "mp4_duration");
    expect(duration?.status).toBe("pass");
    expect(checks.some((check) => check.id === "mp4_outro_skipped")).toBe(false);
  });

  it("图片片尾进不了拼接：如实记 warn，时长按主轨核对", async () => {
    const main = makeClip("media/main.mp4", "testsrc", MAIN_MS);
    const image = makeImage("media/outro.png");
    seedAsset("a1", "media/main.mp4", main.sha, main.bytes, MAIN_MS);
    seedAsset("i1", "media/outro.png", image.sha, image.bytes, null);

    const spec = baseSpec({
      kind: "asset",
      assetId: "i1",
      libraryId: "lib2",
      relPath: "media/outro.png",
      assetSha256: image.sha,
      durationMs: IMAGE_OUTRO_MS,
      displayName: "图片片尾",
    });
    spec.sources[0]!.assetSha256 = main.sha;

    const { checks, expectedDurationMs } = await deliver(spec);

    // 计划的期望时长含片尾（5000ms），但 QA 必须按「只渲染了主轨」来核对。
    expect(expectedDurationMs).toBe(MAIN_MS + IMAGE_OUTRO_MS);
    const skipped = checks.find((check) => check.id === "mp4_outro_skipped");
    expect(skipped?.status).toBe("warn");
    const duration = checks.find((check) => check.id === "mp4_duration");
    expect(duration?.status).toBe("pass");
  });
});
