import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as exportQc from "../../src/main/duanju/export-qc";
import * as mashupRenderer from "../../src/main/duanju/mashup-renderer";
import { exportMashupMp4Clips } from "../../src/main/duanju/mashup-renderer";
import { exportMashupSessionToMp4 } from "../../src/main/duanju/mashup-series";
import { deliverMp4 } from "../../src/main/duanju/mp4-delivery";
import { exportDirectMp4Clips } from "../../src/main/duanju/mp4-exporter";
import * as ffmpeg from "../../src/main/media/ffmpeg";
import {
  closeAppStore,
  getAppStoreDb,
  listPublishedFingerprints,
  saveMashupSession,
  setStoreDataDirForTests,
} from "../../src/main/storage/app-store";
import { redactUiMessage, toSafeUiError } from "../../src/shared/ui-error";
import type { ExportedFileQcDto, MashupClipDto, MashupPlanSessionDto } from "../../src/shared/duanju-ipc";

let dir: string;

function makeQc(status: ExportedFileQcDto["status"], issues: string[] = []): ExportedFileQcDto {
  return {
    status,
    actualDurationSec: 10,
    expectedDurationSec: 10,
    durationDeltaSec: 0,
    fileSizeBytes: 2048,
    hasVideo: status !== "fail",
    hasAudio: true,
    blackFrameCount: status === "fail" ? 5 : 0,
    blackDurationSec: status === "fail" ? 8 : 0,
    longSilenceCount: 0,
    issues,
    checkedAt: "2026-12-29T00:00:00.000Z",
  };
}

function makeMashupFixture(sourcePath: string): MashupPlanSessionDto {
  const clip: MashupClipDto = {
    no: 1,
    title: "测试混剪",
    orientation: "portrait",
    targetWidth: 1080,
    targetHeight: 1920,
    hookSourceId: "src_1",
    bodySourceIds: ["src_1"],
    outroId: null,
    outroFileName: null,
    hookText: "开头钩子台词测试",
    endText: "结尾悬念台词测试",
    totalDurationSec: 10,
    hookDurationSec: 4,
    midSpliceCount: 0,
    audioCheckOk: true,
    audioNote: "ok",
    segments: [
      {
        role: "hook",
        sourceId: "src_1",
        filePath: sourcePath,
        fileName: "ep1.mp4",
        trimStartSec: 0,
        trimEndSec: 4,
        durationSec: 4,
        sourceWidth: 1080,
        sourceHeight: 1920,
        gainDb: 0,
      },
      {
        role: "body",
        sourceId: "src_1",
        filePath: sourcePath,
        fileName: "ep1.mp4",
        trimStartSec: 4,
        trimEndSec: 10,
        durationSec: 6,
        sourceWidth: 1080,
        sourceHeight: 1920,
        gainDb: 0,
      },
    ],
    dedupRecipe: {
      speedRatio: 1,
      zoomRatio: 1,
      eqBrightness: 0,
      eqContrast: 1,
      eqSaturation: 1,
      filmGrainStrength: 0,
      addTransitionWhoosh: false,
      horizontalFlip: false,
      seed: 1,
    },
    originality: {
      totalScore: 92,
      level: "high",
      breakdown: [{ label: "结构", score: 92, maxScore: 100, detail: "ok" }],
      warnings: [],
    },
    directorQuality: {
      totalScore: 88,
      level: "high",
      hookIntegrity: 90,
      narrativeCoherence: 88,
      cliffhangerTension: 86,
      avSmoothness: 88,
      durationCompliance: 90,
      notes: [],
    },
    userVolumeGainDb: 0,
    bgmFilePath: null,
    bgmVolumeDb: -16,
    voiceoverFilePath: null,
    voiceoverVolumeDb: 0,
  };
  return {
    sessionId: "msh_qc_fp_test",
    workflowKind: "mashup",
    dramaTitle: "质检指纹测试剧",
    draftName: "质检指纹测试剧-草稿",
    createdAt: "2026-12-29T00:00:00.000Z",
    plannerUsed: "local_rules",
    minDurationSec: 5,
    maxDurationSec: 30,
    sourcesDir: path.dirname(sourcePath),
    outrosDir: null,
    depthMode: "hook_swap",
    orientationMode: "auto_group",
    targetClipCount: 1,
    sources: [],
    splicePoints: [],
    outros: [],
    clips: [clip],
    orientationGroups: [],
    validation: {
      passed: true,
      clipCount: 1,
      audioPassCount: 1,
      uniqueCombos: 1,
      duplicateSourcesSkipped: 0,
      blackBarSourcesFixed: 0,
      ctaStrippedCount: 0,
      avgOriginalityScore: 92,
      violations: [],
      warnings: [],
    },
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-qc-publish-"));
  setStoreDataDirForTests(path.join(dir, "userData"));
});

afterEach(() => {
  vi.restoreAllMocks();
  closeAppStore();
  setStoreDataDirForTests(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("MP4 质检门禁与发布指纹", () => {
  it("deliverMp4 遇到质检失败时不落盘发布且不写可复用回执", async () => {
    const target = path.join(dir, "failed.mp4");
    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQc("fail", ["疑似大面积黑屏"]));
    const delivered = await deliverMp4({
      filePath: target,
      clipNo: 1,
      expectedDurationSec: 10,
      recipe: { case: "fail" },
      sources: [],
      render: async (staged) => {
        fs.writeFileSync(staged, Buffer.alloc(2048, 1));
        return 10;
      },
    });

    expect(fs.existsSync(target)).toBe(false);
    expect(delivered.reused).not.toBe(true);
    expect(delivered.qc?.status).toBe("fail");
    expect(delivered.qc?.issues).toContain("质检未通过，未发布到输出目录");
    const count = getAppStoreDb().prepare("SELECT COUNT(*) AS c FROM mp4_exports").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("deliverMp4 遇到告警会输出供人工复看但不写入可复用回执", async () => {
    const target = path.join(dir, "warn.mp4");
    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQc("warn", ["黑屏扫描超时，未完成全片核验"]));
    const render = vi.fn(async (staged: string) => {
      fs.writeFileSync(staged, Buffer.alloc(2048, 2));
      return 10;
    });
    const first = await deliverMp4({
      filePath: target,
      clipNo: 1,
      expectedDurationSec: 10,
      recipe: { case: "warn" },
      sources: [],
      render,
    });
    const second = await deliverMp4({
      filePath: target,
      clipNo: 1,
      expectedDurationSec: 10,
      recipe: { case: "warn" },
      sources: [],
      render,
    });

    expect(fs.existsSync(target)).toBe(true);
    expect(first.reused).not.toBe(true);
    expect(second.reused).not.toBe(true);
    expect(render).toHaveBeenCalledTimes(2);
    const count = getAppStoreDb().prepare("SELECT COUNT(*) AS c FROM mp4_exports").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("deliverMp4 对已完成扫描的确定性告警可复用回执，避免重试产生重复文件", async () => {
    const target = path.join(dir, "dark-outro.mp4");
    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQc("warn", ["检测到 1 处黑屏片段（共 2.5s）"]));
    const render = vi.fn(async (staged: string) => {
      fs.writeFileSync(staged, Buffer.alloc(2048, 8));
      return 10;
    });
    const first = await deliverMp4({
      filePath: target,
      clipNo: 1,
      expectedDurationSec: 10,
      recipe: { case: "dark-outro" },
      sources: [],
      render,
    });
    const second = await deliverMp4({
      filePath: target,
      clipNo: 1,
      expectedDurationSec: 10,
      recipe: { case: "dark-outro" },
      sources: [],
      render,
    });

    expect(first.reused).not.toBe(true);
    expect(second.reused).toBe(true);
    expect(second.qc?.status).toBe("warn");
    expect(second.filePath).toBe(target);
    expect(render).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(dir, "dark-outro-2.mp4"))).toBe(false);
  });

  it("deliverMp4 拒绝复用历史 pass+issues 伪通过回执并重新渲染", async () => {
    const target = path.join(dir, "legacy-warn.mp4");
    const body = Buffer.alloc(2048, 3);
    fs.writeFileSync(target, body);
    const destination = process.platform === "win32" ? path.resolve(target).toLowerCase() : path.resolve(target);
    const inputHash = crypto.createHash("sha256").update(JSON.stringify({
      version: 1, clip: 1, recipe: { case: "legacy" }, assets: [],
    })).digest("hex");
    const key = crypto.createHash("sha256").update(destination).update(inputHash).digest("hex");
    const fileHash = crypto.createHash("sha256").update(body).digest("hex");
    const db = getAppStoreDb();
    db.exec("CREATE TABLE IF NOT EXISTS mp4_exports (id TEXT PRIMARY KEY, file_hash TEXT NOT NULL, result_json TEXT NOT NULL)");
    db.prepare("INSERT OR REPLACE INTO mp4_exports (id, file_hash, result_json) VALUES (?, ?, ?)")
      .run(key, fileHash, JSON.stringify({
        clipNo: 1,
        filePath: target,
        durationSec: 10,
        qc: makeQc("pass", ["轻量画面扫描超时已跳过"]),
      }));

    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQc("pass"));
    const render = vi.fn(async (staged: string) => {
      fs.writeFileSync(staged, Buffer.alloc(2048, 4));
      return 10;
    });

    const first = await deliverMp4({
      filePath: target,
      clipNo: 1,
      expectedDurationSec: 10,
      recipe: { case: "legacy" },
      sources: [],
      render,
    });
    const second = await deliverMp4({
      filePath: target,
      clipNo: 1,
      expectedDurationSec: 10,
      recipe: { case: "legacy" },
      sources: [],
      render,
    });

    expect(first.reused).not.toBe(true);
    expect(second.reused).toBe(true);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("原片与混剪导出在质检失败时不触发 onClipExported，且混剪兜底补登跳过失败条", async () => {
    const srcPath = path.join(dir, "ep1.mp4");
    fs.writeFileSync(srcPath, Buffer.alloc(2048, 5));
    vi.spyOn(ffmpeg, "detectHardwareH264Encoder").mockResolvedValue({
      encoder: "libx264",
      label: "CPU 软编 (libx264)",
    });
    vi.spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (args) => {
      const out = args[args.length - 1];
      if (typeof out === "string" && out.toLowerCase().endsWith(".mp4")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, Buffer.alloc(2048, 6));
      }
    });
    vi.spyOn(ffmpeg, "probeMedia").mockResolvedValue({
      durationSec: 10, width: 1080, height: 1920, fps: 30, hasAudio: true, videoCodec: "h264", audioCodec: "aac",
    });
    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQc("fail", ["疑似大面积黑屏"]));

    const seriesCallback = vi.fn();
    const seriesOut = path.join(dir, "series-out");
    const seriesRes = await exportDirectMp4Clips({
      outputDir: seriesOut,
      dramaTitle: "测试剧",
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [{
        no: 1, title: "失败条", startAnchorId: null, endAnchorId: null,
        startAbsSec: 0, endAbsSec: 10, bodyDurationSec: 10, outroId: null,
        outroFileName: null, outroDurationSec: 0, totalDurationSec: 10,
        startEpisodeNum: 1, startLocalSec: 0, endEpisodeNum: 1, endLocalSec: 10,
        openText: "h", endText: "e", postSpeechGapSec: 0, startLeadSec: 0,
        audioCheckOk: true, audioNote: "ok", locked: false, audioGainDb: 0,
      }],
      episodes: [{
        episodeNum: 1, fileName: "ep1.mp4", filePath: srcPath,
        durationSec: 20, absStartSec: 0, width: 1080, height: 1920, fps: 30, hasAudio: true,
      }],
      outros: [],
      hardenedOverlayPath: null,
      onClipExported: seriesCallback,
    });
    expect(seriesRes.qcSummary).toEqual({ total: 1, passed: 0, warned: 0, failed: 1 });
    expect(seriesCallback).not.toHaveBeenCalled();
    expect(fs.readdirSync(seriesOut).filter((f) => f.endsWith(".mp4"))).toHaveLength(0);

    const mashupSession = makeMashupFixture(srcPath);
    saveMashupSession(mashupSession);
    const mashupCallback = vi.fn();
    const mashupOut = path.join(dir, "mashup-out");
    const mashupRes = await exportMashupMp4Clips({
      session: mashupSession,
      outputDir: mashupOut,
      onClipExported: mashupCallback,
    });
    expect(mashupRes.qcSummary).toEqual({ total: 1, passed: 0, warned: 0, failed: 1 });
    expect(mashupCallback).not.toHaveBeenCalled();
    expect(fs.readdirSync(mashupOut).filter((f) => f.endsWith(".mp4"))).toHaveLength(0);

    vi.spyOn(mashupRenderer, "exportMashupMp4Clips").mockResolvedValueOnce({
      outputDir: mashupOut,
      exportedFiles: [{ clipNo: 1, filePath: path.join(mashupOut, "bad.mp4"), durationSec: 10, qc: makeQc("fail", ["黑屏"]) }],
      qcSummary: { total: 1, passed: 0, warned: 0, failed: 1 },
    });
    await exportMashupSessionToMp4({
      sessionId: mashupSession.sessionId,
      outputDir: mashupOut,
      includeAuditBundle: false,
    });
    expect(listPublishedFingerprints(mashupSession.dramaTitle)).toHaveLength(0);
  });

  it("EnvSetupModal 错误脱敏工具可拦截拼接形态凭据片段", () => {
    const fakeKey = ["s", "k", "-", "test1234567890abcdef"].join("");
    expect(redactUiMessage(`install failed: api_key=${fakeKey}`)).not.toContain(fakeKey);
    expect(toSafeUiError(new Error(`auth token=${fakeKey}`)).safeMessage).not.toContain(fakeKey);
  });
});
