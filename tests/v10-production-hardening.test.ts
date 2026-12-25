import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { auditExportedMp4, summarizeExportQc } from "../src/main/duanju/export-qc";
import { JobManager } from "../src/main/duanju/job-manager";
import { resolveUserRuntimeDir, resolveWhisperPaths } from "../src/main/media/bundled-paths";
import { auditRuntimeEnvironment, verifyFileSha256 } from "../src/main/media/env-bootstrap";
import { runFfmpeg } from "../src/main/media/ffmpeg";
import {
  clearAppCaches,
  deleteJobHistory,
  getStorageHealth,
  listJobHistory,
  setStoreDataDirForTests,
  upsertJobHistory,
} from "../src/main/storage/app-store";
import type { BackgroundJobDto } from "../src/shared/duanju-ipc";

const cleanupDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  setStoreDataDirForTests(null);
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup races on Windows
    }
  }
});

describe("v1.0 Production Hardening: Export QC Oracle, Job Persistence & Storage Health", () => {
  it("audits normal, black-screen, duration-mismatched, and missing MP4 files accurately", async () => {
    const workDir = makeTempDir("muxi-v10-qc-");
    const goodMp4 = path.join(workDir, "good_clip.mp4");
    const blackMp4 = path.join(workDir, "black_clip.mp4");

    await runFfmpeg([
      "-y",
      "-v", "error",
      "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=2.5",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2.5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k",
      goodMp4,
    ]);

    await runFfmpeg([
      "-y",
      "-v", "error",
      "-f", "lavfi", "-i", "color=c=black:s=320x180:r=25:d=2.5",
      "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-t", "2.5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k",
      blackMp4,
    ]);

    const goodQc = await auditExportedMp4({ filePath: goodMp4, expectedDurationSec: 2.5 });
    expect(goodQc.status).toBe("pass");
    expect(goodQc.hasVideo).toBe(true);
    expect(goodQc.hasAudio).toBe(true);
    expect(Math.abs(goodQc.durationDeltaSec)).toBeLessThan(0.5);
    expect(goodQc.blackFrameCount).toBe(0);
    expect(goodQc.issues).toHaveLength(0);

    const blackQc = await auditExportedMp4({ filePath: blackMp4, expectedDurationSec: 2.5 });
    expect(blackQc.status).toBe("fail");
    expect(blackQc.blackFrameCount).toBeGreaterThanOrEqual(1);
    expect(blackQc.blackDurationSec).toBeGreaterThanOrEqual(1.5);
    expect(blackQc.issues.some((i) => i.includes("黑屏"))).toBe(true);

    const mismatchQc = await auditExportedMp4({ filePath: goodMp4, expectedDurationSec: 12.0 });
    expect(mismatchQc.status).toBe("warn");
    expect(mismatchQc.issues.some((i) => i.includes("时长偏差"))).toBe(true);

    const missingQc = await auditExportedMp4({
      filePath: path.join(workDir, "nonexistent.mp4"),
      expectedDurationSec: 3.0,
    });
    expect(missingQc.status).toBe("fail");
    expect(missingQc.fileSizeBytes).toBe(0);

    const summary = summarizeExportQc([
      { qc: goodQc },
      { qc: mismatchQc },
      { qc: blackQc },
      { qc: missingQc },
    ]);
    expect(summary).toEqual({ total: 4, passed: 1, warned: 1, failed: 2 });
  }, 30_000);

  it("persists JobManager history to SQLite, auto-archives stale running jobs, and syncs dismiss", () => {
    const dataDir = makeTempDir("muxi-v10-jobs-");
    setStoreDataDirForTests(dataDir);

    const completedJob: BackgroundJobDto = {
      jobId: "job_done_01",
      kind: "mashup_plan",
      status: "completed",
      dramaTitle: "测试剧目A",
      episodesDir: "D:/demo/a",
      sessionId: "ses_a",
      stage: "plan",
      percent: 100,
      message: "已完成 8 条混剪规划",
      createdAt: "2026-12-23T10:00:00.000Z",
      elapsedMs: 42000,
    };
    const staleRunningJob: BackgroundJobDto = {
      jobId: "job_crash_02",
      kind: "generate_plan",
      status: "running",
      dramaTitle: "中断剧目B",
      episodesDir: "D:/demo/b",
      stage: "ocr",
      percent: 45,
      message: "正在识别字幕…",
      createdAt: "2026-12-23T10:05:00.000Z",
      elapsedMs: 12000,
    };

    upsertJobHistory(completedJob);
    upsertJobHistory(staleRunningJob);

    const hydratedList = listJobHistory(30);
    expect(hydratedList).toHaveLength(2);
    const archived = hydratedList.find((j) => j.jobId === "job_crash_02");
    expect(archived?.status).toBe("cancelled");
    expect(archived?.message).toContain("上次应用退出时未完成");

    const manager = new JobManager(2, 2);
    manager.setCallbacks({
      onJobTerminal: upsertJobHistory,
      onJobDismissed: deleteJobHistory,
    });
    manager.hydrateFromStore(hydratedList);

    expect(manager.runningCount()).toBe(0);
    expect(manager.listJobs()).toHaveLength(2);

    expect(manager.dismissJob("job_done_01")).toBe(true);
    expect(manager.listJobs()).toHaveLength(1);
    expect(listJobHistory(30).map((j) => j.jobId)).toEqual(["job_crash_02"]);
  });

  it("measures storage health accurately and clears caches without touching muxi-v4.db", () => {
    const dataDir = makeTempDir("muxi-v10-storage-");
    setStoreDataDirForTests(dataDir);

    upsertJobHistory({
      jobId: "job_keep_01",
      kind: "generate_plan",
      status: "completed",
      dramaTitle: "保留剧目",
      episodesDir: "D:/demo/keep",
      stage: "plan",
      percent: 100,
      message: "已完成",
      createdAt: new Date().toISOString(),
      elapsedMs: 1000,
    });

    const previewFile = path.join(dataDir, "previews", "p1.mp4");
    const cacheFile = path.join(dataDir, "analysis-cache", "fp1", "subs.json");
    const logFile = path.join(dataDir, "logs", "muxi.log");
    fs.mkdirSync(path.dirname(previewFile), { recursive: true });
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(previewFile, Buffer.alloc(16_384, 1));
    fs.writeFileSync(cacheFile, Buffer.alloc(32_768, 2));
    fs.writeFileSync(logFile, "sample diagnostic log\n", "utf8");

    const before = getStorageHealth();
    expect(before.dbSizeBytes).toBeGreaterThan(0);
    expect(before.previewsSizeBytes).toBe(16_384);
    expect(before.cacheSizeBytes).toBe(32_768);
    expect(before.logsSizeBytes).toBeGreaterThan(0);
    expect(before.jobHistoryCount).toBe(1);

    const previewClear = clearAppCaches("previews");
    expect(previewClear.removedFiles).toBe(1);
    expect(previewClear.freedBytes).toBe(16_384);
    expect(previewClear.health.previewsSizeBytes).toBe(0);
    expect(previewClear.health.cacheSizeBytes).toBe(32_768);
    expect(previewClear.health.dbSizeBytes).toBeGreaterThan(0);

    const allClear = clearAppCaches("all");
    expect(allClear.removedFiles).toBe(1);
    expect(allClear.freedBytes).toBe(32_768);
    expect(allClear.health.cacheSizeBytes).toBe(0);
    expect(allClear.health.dbSizeBytes).toBeGreaterThan(0);
    expect(listJobHistory(10)).toHaveLength(1);
  });

  it("audits all 5 runtime environment components and marks JianYing as manual-only", async () => {
    const report = await auditRuntimeEnvironment();
    const ids = report.components.map((c) => c.id);
    expect(ids).toEqual(["ffmpeg", "whisper", "win_ocr", "gpu_encoder", "jianying"]);

    const ffmpegComp = report.components.find((c) => c.id === "ffmpeg")!;
    const whisperComp = report.components.find((c) => c.id === "whisper")!;
    const jianyingComp = report.components.find((c) => c.id === "jianying")!;

    expect(ffmpegComp.status).toBe("ready");
    expect(ffmpegComp.autoInstallable).toBe(true);
    expect(whisperComp.status).toBe(resolveWhisperPaths() ? "ready" : "missing");
    expect(whisperComp.autoInstallable).toBe(true);
    expect(jianyingComp.autoInstallable).toBe(false);
    expect(jianyingComp.actionUrl).toBe("https://www.capcut.cn/");
  }, 20_000);

  it("resolves isolated user runtime directory and verifies SHA-256 checksums accurately", async () => {
    const tmpDir = makeTempDir("muxi-v10-env-");
    const prevEnv = process.env.MUXI_USER_DATA_DIR;
    process.env.MUXI_USER_DATA_DIR = tmpDir;
    try {
      expect(resolveUserRuntimeDir()).toBe(path.join(path.resolve(tmpDir), "runtime"));
    } finally {
      if (prevEnv === undefined) delete process.env.MUXI_USER_DATA_DIR;
      else process.env.MUXI_USER_DATA_DIR = prevEnv;
    }

    const sampleFile = path.join(tmpDir, "payload.bin");
    const content = Buffer.from("muxi-v1-env-bootstrap-checksum-test", "utf8");
    fs.writeFileSync(sampleFile, content);
    const expectedHash = crypto.createHash("sha256").update(content).digest("hex");

    expect(await verifyFileSha256(sampleFile, expectedHash)).toBe(true);
    expect(await verifyFileSha256(sampleFile, expectedHash.toUpperCase())).toBe(true);
    expect(await verifyFileSha256(sampleFile, "0".repeat(64))).toBe(false);
    expect(await verifyFileSha256(path.join(tmpDir, "missing.bin"), expectedHash)).toBe(false);
  });
});
