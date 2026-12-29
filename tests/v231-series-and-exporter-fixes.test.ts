import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CutPlanSessionDto,
  CutRowDto,
  EpisodeItemDto,
  ExportedFileQcDto,
  SentenceAnchorDto,
} from "../src/shared/duanju-ipc";
import { buildRowFromAnchors } from "../src/main/duanju/cut-planner";
import * as audioGate from "../src/main/duanju/audio-gate-verifier";
import * as quality from "../src/main/duanju/clip-quality-oracle";
import { batchExportCompletedSessions } from "../src/main/duanju/batch-session-exporter";
import {
  cancelActiveDuanjuTask,
  exportSessionToJianyingDraft,
  exportSessionToMp4,
  nudgeSessionClipSentence,
  repairSeriesRowHealth,
  spawnSessionClipVariant,
  swapSessionClipEnding,
  updateSessionClipRow,
} from "../src/main/duanju/cut-series";
import { exportSessionDeliveryBundle } from "../src/main/duanju/delivery-bundle";
import * as exportQc from "../src/main/duanju/export-qc";
import * as receipts from "../src/main/duanju/export-receipt";
import { sanitizeJianyingDraftName } from "../src/main/duanju/jianying-draft-verifier";
import { writeMultiTimelineJianyingDraft } from "../src/main/duanju/jianying-direct-writer";
import { sharedJobManager } from "../src/main/duanju/job-manager";
import { deliverMp4 } from "../src/main/duanju/mp4-delivery";
import * as hardener from "../src/main/duanju/overlay-hardener";
import { loadRunLedger, saveRunLedger } from "../src/main/duanju/run-ledger";
import * as mp4Exporter from "../src/main/duanju/mp4-exporter";
import { exportDirectMp4Clips, formatOutputFileName } from "../src/main/duanju/mp4-exporter";
import { exportPublishKit } from "../src/main/duanju/publish-kit";
import * as visionStoryboard from "../src/main/duanju/vision-storyboard";
import * as ffmpeg from "../src/main/media/ffmpeg";
import {
  clearPublishedFingerprints,
  closeAppStore,
  listPublishedFingerprints,
  loadPlanSession,
  resolveDataDir,
  savePlanSession,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";

// v2.3.1 Phase 1B 短剧导出/排片修复回归测试：
// 全部使用 mkdtemp 临时目录 + setStoreDataDirForTests，绝不触碰真实 userData 或剪映草稿目录。
const cleanupDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function makeQcPass(): ExportedFileQcDto {
  return {
    status: "pass",
    actualDurationSec: 33.44,
    expectedDurationSec: 33.44,
    durationDeltaSec: 0,
    fileSizeBytes: 2048,
    hasVideo: true,
    hasAudio: true,
    blackFrameCount: 0,
    blackDurationSec: 0,
    longSilenceCount: 0,
    issues: [],
    checkedAt: new Date().toISOString(),
  };
}

function makeEpisodes(tmpDir: string): EpisodeItemDto[] {
  return [
    {
      episodeNum: 1,
      fileName: "ep1.mp4",
      filePath: path.join(tmpDir, "episodes", "ep1.mp4"),
      durationSec: 100,
      absStartSec: 0,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
    },
  ];
}

function makeAnchors(): SentenceAnchorDto[] {
  return Array.from({ length: 7 }, (_, idx) => {
    const start = 10 + idx * 10;
    return {
      id: `anc_${idx + 1}`,
      episodeNum: 1,
      absStartSec: start,
      absEndSec: start + 3,
      postSilenceSec: 0.8,
      nextVoiceAbsSec: start + 4,
      text: `第${idx + 1}句高能反转悬念台词`,
      hookScore: 80 - idx,
      cliffhangerScore: 82 - idx,
    };
  });
}

function makeRowFromAnchors(options: {
  anchors: SentenceAnchorDto[];
  episodes: EpisodeItemDto[];
  startIdx: number;
  endIdx: number;
  no: number;
  title?: string;
}): CutRowDto {
  return buildRowFromAnchors({
    no: options.no,
    title: options.title,
    startAnchor: options.anchors[options.startIdx],
    endAnchor: options.anchors[options.endIdx],
    allAnchors: options.anchors,
    episodes: options.episodes,
    outro: null,
  });
}

function makeSeriesSession(options: {
  tmpDir: string;
  sessionId: string;
  draftName?: string;
  dramaTitle?: string;
  anchors?: SentenceAnchorDto[];
  rows?: CutRowDto[];
  episodes?: EpisodeItemDto[];
  minDurationSec?: number;
  maxDurationSec?: number;
}): CutPlanSessionDto {
  const episodes = options.episodes ?? makeEpisodes(options.tmpDir);
  const anchors = options.anchors ?? makeAnchors();
  const rows =
    options.rows ?? [
      makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: "测试成片01" }),
    ];
  const dramaTitle = options.dramaTitle ?? "修测短剧";
  return {
    sessionId: options.sessionId,
    createdAt: new Date().toISOString(),
    dramaTitle,
    episodesDir: path.join(options.tmpDir, "episodes"),
    templatePngPath: null,
    outrosDir: null,
    draftName: options.draftName ?? "修测草稿",
    clipCountTarget: rows.length,
    minDurationSec: options.minDurationSec ?? 10,
    maxDurationSec: options.maxDurationSec ?? 200,
    plannerUsed: "local_rules",
    analysisModeUsed: "local_offline",
    pacingStrategyUsed: "balanced",
    subtitleSource: "audio_only",
    inspection: {
      episodesDir: path.join(options.tmpDir, "episodes"),
      dramaTitle,
      episodes,
      totalDurationSec: episodes.reduce((acc, e) => acc + e.durationSec, 0),
      dominantWidth: 1080,
      dominantHeight: 1920,
      dominantFps: 30,
      missingEpisodes: [],
      resolutionWarnings: [],
      outrosDir: null,
      outros: [],
    },
    overlay: null,
    anchors,
    rows,
    validation: {
      passed: true,
      clipCount: rows.length,
      minTotalSec: 10,
      maxTotalSec: 200,
      uniqueOpenings: rows.length,
      uniqueEndings: rows.length,
      maxOpeningReuse: 1,
      peakSecondCoverage: 1,
      audioPassCount: rows.length,
      violations: [],
      warnings: [],
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  closeAppStore();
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

function exportFixture() {
  const tmpDir = makeTempDir("muxi-export-regression-");
  setStoreDataDirForTests(path.join(tmpDir, "userdata"));
  const session = makeSeriesSession({ tmpDir, sessionId: "series-export" });
  const input = { sessionId: session.sessionId, draftsRoot: path.join(tmpDir, "drafts"), includeAuditBundle: false };
  return { tmpDir, session, input };
}

function mockEncoder() {
  vi.spyOn(ffmpeg, "detectHardwareH264Encoder").mockResolvedValue({ encoder: "h264_nvenc", label: "GPU" });
  vi.spyOn(ffmpeg, "probeMedia").mockResolvedValue({
    durationSec: 33.44, width: 1080, height: 1920, fps: 30, hasAudio: true, videoCodec: "h264", audioCodec: "aac",
  });
  vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQcPass());
  return vi.spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (args) => {
    const out = args[args.length - 1];
    if (out.endsWith("outro.mp4") && args.includes("h264_nvenc")) throw new Error("GPU failed");
    fs.writeFileSync(out, Buffer.alloc(2048, 1));
  });
}

describe("模板与成片交付", () => {
  it("同路径替换模板后草稿和 MP4 只用新加固图，源图和加固图都参与回执", async () => {
    const { tmpDir, session, input } = exportFixture();
    vi.spyOn(os, "tmpdir").mockReturnValue(tmpDir);
    const source = path.join(tmpDir, "template.png");
    session.inspection.dominantWidth = 64;
    session.inspection.dominantHeight = 96;
    const replaceTemplate = (value: number) => {
      ffmpeg.writeRgbaPng(source, 64, 96, new Uint8Array(64 * 96 * 4).fill(value));
      fs.utimesSync(source, value, value);
    };
    replaceTemplate(80);
    session.templatePngPath = source;
    session.overlay = await hardener.hardenTemplateOverlay({ templatePngPath: source, canvasWidth: 64, canvasHeight: 96 });
    savePlanSession(session);
    const refresh = vi.spyOn(hardener, "hardenTemplateOverlay");
    const draft = await exportSessionToJianyingDraft(input);
    expect(refresh).not.toHaveBeenCalled();
    replaceTemplate(125);
    expect((await exportSessionToJianyingDraft(input)).reused).not.toBe(true);
    const refreshed = await refresh.mock.results[0].value;
    const draftAsset = path.join(draft.draftPath, "muxi_assets", "overlay_64x96.png");
    expect(fs.readFileSync(draftAsset)).toEqual(fs.readFileSync(refreshed.hardenedPngPath));
    expect(fs.readFileSync(draftAsset)).not.toEqual(fs.readFileSync(session.overlay.hardenedPngPath));
    expect((await exportSessionToJianyingDraft(input)).reused).toBe(true);
    fs.utimesSync(refreshed.hardenedPngPath, 150, 150);
    expect((await exportSessionToJianyingDraft(input)).reused).not.toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);

    replaceTemplate(210);
    const encode = mockEncoder();
    const mp4 = { sessionId: session.sessionId, outputDir: tmpDir, includeAuditBundle: false };
    await exportSessionToMp4(mp4);
    const next = await refresh.mock.results[1].value;
    expect(encode.mock.calls[0][0]).toContain(next.hardenedPngPath);
    expect((await exportSessionToMp4(mp4)).exportedFiles[0].reused).toBe(true);
    fs.utimesSync(next.hardenedPngPath, 220, 220);
    expect((await exportSessionToMp4(mp4)).exportedFiles[0].reused).not.toBe(true);
    fs.unlinkSync(source);
    await expect(exportSessionToMp4(mp4)).rejects.toThrow("找不到模板图片");
  });

  it("片尾硬编失败后从第一段统一软编再拼接，缺失片尾从质检时长中扣除", async () => {
    const { tmpDir, session } = exportFixture();
    const outro = { id: "t1", filePath: path.join(tmpDir, "tail.mp4"), fileName: "tail.mp4", durationSec: 3, width: 1080, height: 1920 };
    fs.writeFileSync(outro.filePath, "tail");
    const encode = mockEncoder();
    const options = {
      outputDir: tmpDir, dramaTitle: "测试", canvasWidth: 1080, canvasHeight: 1920, fps: 30,
      episodes: session.inspection.episodes, rows: [{ ...session.rows[0], outroId: outro.id }],
      outros: [outro], hardenedOverlayPath: null, templatePngPath: path.join(tmpDir, "source.png"),
    };
    fs.writeFileSync(options.templatePngPath, "source");
    await exportDirectMp4Clips(options);
    expect(encode.mock.calls.map(([args]) => [
      path.basename(args[args.length - 1]), args.find((a) => ["libx264", "h264_nvenc", "copy"].includes(a)),
    ])).toEqual([
      ["body_001.mp4", "h264_nvenc"], ["outro.mp4", "h264_nvenc"],
      ["body_001.mp4", "libx264"], ["outro.mp4", "libx264"], ["clip.mp4", "copy"],
    ]);
    fs.unlinkSync(outro.filePath);
    await exportDirectMp4Clips(options);
    const qc = vi.mocked(exportQc.auditExportedMp4).mock.calls;
    expect(qc[0][0].expectedDurationSec - qc[1][0].expectedDurationSec).toBeCloseTo(3);
    fs.appendFileSync(options.templatePngPath, "v2");
    expect((await exportDirectMp4Clips(options)).exportedFiles[0].reused).not.toBe(true);
  });

  it("Windows 清理临时目录失败时仍上报原取消错误", async () => {
    const { tmpDir } = exportFixture();
    const cleanup = vi.spyOn(fs.promises, "rm").mockRejectedValueOnce(new Error("EBUSY"));
    await expect(deliverMp4({
      filePath: path.join(tmpDir, "clip.mp4"), clipNo: 1, expectedDurationSec: 10, recipe: {}, sources: [],
      render: async () => { throw new Error("TASK_CANCELLED"); },
    })).rejects.toThrow("TASK_CANCELLED");
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("截断时日期里的相同数字不能代替序号", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 2));
    for (const no of [1, 2]) {
      const name = formatOutputFileName({ template: "{MMDD}-{drama}-{no2}-{title}", dramaTitle: "剧".repeat(100), title: "标题", no });
      expect(name).toMatch(new RegExp("-0" + no + "$"));
      expect(name.length).toBeLessThanOrEqual(88);
    }
  });

  it("接受显式用户目录，拒绝系统目录、根目录以及路径中的目录链接", async () => {
    const { tmpDir, session, input } = exportFixture();
    savePlanSession(session);
    const audit = vi.spyOn(receipts, "exportAuditOnce").mockImplementation(async ({ targetDir }) => ({ bundleDir: targetDir, files: [] }));
    const exportTo = (auditOutputDir: string) => exportSessionToJianyingDraft({ ...input, includeAuditBundle: true, auditOutputDir });
    const link = path.join(tmpDir, "junction");
    const userDir = path.join(tmpDir, "user");
    fs.mkdirSync(userDir);
    fs.symlinkSync(userDir, link, "junction");
    const root = path.parse(tmpDir).root;
    const systemDir = process.platform === "win32" ? path.join(root, "Windows", "System32") : "/etc";
    for (const dir of [root, systemDir, link, path.join(link, "nested")]) {
      await expect(exportTo(dir)).rejects.toThrow(/根目录|系统目录|符号链接/);
    }
    expect(audit).not.toHaveBeenCalled();
    expect((await exportTo(userDir)).auditBundleDir).toBe(userDir);
  });
});

describe("短剧锚点与异步体检", () => {
  it("单侧换锚从精剪时间恢复另一侧锚点，修改记录保留 AI 遥测", () => {
    const { session } = exportFixture();
    const { sessionId } = session;
    Object.assign(session.rows[0], { startAnchorId: null, startAbsSec: 31.2 });
    savePlanSession(session);
    const updated = updateSessionClipRow({ sessionId, clipNo: 1, endAnchorId: "anc_6" });
    expect(updated.rows[0].startAnchorId).toBe("anc_3");
    const aiTelemetry = {
      calls: 1, succeeded: 1, failed: 0, successRatePct: 100, jsonRepairedCount: 0, finishLengthCount: 0,
      fallbackCount: 0, promptTokens: 1, completionTokens: 2, totalTokens: 3, avgLatencyMs: 8, degradedReasons: [],
    };
    saveRunLedger({ ...loadRunLedger(sessionId)!, aiTelemetry });
    Object.assign(updated.rows[0], { endAnchorId: null, endAbsSec: 52.2 });
    savePlanSession(updated);
    const next = updateSessionClipRow({ sessionId, clipNo: 1, startAnchorId: "anc_2" });
    expect(next.rows[0].endAnchorId).toBe("anc_5");
    expect(loadRunLedger(sessionId)?.aiTelemetry).toEqual(aiTelemetry);
  });

  it("体检避开同文不同 ID 的结尾，钳制片尾并保留检测期间的其他行编辑", async () => {
    const { session } = exportFixture();
    const { sessionId, rows, anchors } = session;
    rows.push({ ...rows[0], no: 2 });
    session.clipCountTarget = 2;
    anchors[4].text = rows[1].endText;
    anchors[4].cliffhangerScore = 120;
    Object.assign(anchors[6], { absEndSec: 99.64, cliffhangerScore: 100 });
    savePlanSession(session);
    vi.spyOn(audioGate, "verifyAndRepairCutPlanAudioGate").mockImplementation(async ({ rows }) => ({
      rows, diffs: [], roundsRun: 1, initialViolations: 0, remainingViolations: 0, auditItems: [],
    }));
    let probes = 0;
    vi.spyOn(quality, "auditAndRepairSeriesRows").mockImplementation(async ({ rows }) => {
      if (++probes === 2) {
        const latest = loadPlanSession(sessionId)!;
        latest.rows[1].title = "并发编辑";
        latest.rows[1].locked = true;
        savePlanSession(latest);
      }
      return { rows, summary: quality.summarizeBatchHealth(rows) };
    });
    await repairSeriesRowHealth(sessionId, 1);
    const result = loadPlanSession(sessionId)!;
    expect(result.rows[0]).toMatchObject({ endAnchorId: "anc_7", endAbsSec: 100, endText: anchors[6].text });
    expect(result.rows[1]).toEqual({ ...session.rows[1], title: "并发编辑", locked: true });

    vi.mocked(quality.auditAndRepairSeriesRows).mockImplementationOnce(async ({ rows }) => {
      updateSessionClipRow({ sessionId, clipNo: 1, title: "本行新标题", endAbsSec: 70 });
      return { rows, summary: quality.summarizeBatchHealth(rows) };
    });
    const concurrent = await repairSeriesRowHealth(sessionId, 1);
    expect(concurrent.rows[0]).toMatchObject({ title: "本行新标题", endAbsSec: 70 });
  });
});

describe("v2.4.1 剪映草稿幂等导出", () => {
  it("并发、重启和批量重试复用已验收的同一份草稿，不重复备份或刷新发布指纹", async () => {
    const tmpDir = makeTempDir("muxi-draft-retry-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const session = makeSeriesSession({ tmpDir, sessionId: "retry-series" });
    savePlanSession(session);
    const input = { sessionId: session.sessionId, draftsRoot: path.join(tmpDir, "drafts"), includeAuditBundle: false };
    const [first, second] = await Promise.all([
      exportSessionToJianyingDraft(input),
      exportSessionToJianyingDraft(input),
    ]);
    expect(second.draftPath).toBe(first.draftPath);
    expect(fs.readdirSync(input.draftsRoot)).toEqual([session.draftName]);
    const project = path.join(first.draftPath, "Timelines", "project.json");
    const projectBefore = fs.readFileSync(project, "utf8");
    const fingerprints = listPublishedFingerprints(session.dramaTitle);
    expect(fingerprints).toHaveLength(1);
    closeAppStore();
    const retry = await exportSessionToJianyingDraft(input);
    expect(retry.reused).toBe(true);
    expect(retry.backedUpEncryptedPath).toBeNull();
    const batch = await batchExportCompletedSessions({
      items: [{ sessionId: session.sessionId, workflowKind: "series" }],
      target: "jianying",
      draftsRoot: input.draftsRoot,
      includeAuditBundle: false,
    });
    expect(batch.successCount).toBe(1);
    expect(fs.readFileSync(project, "utf8")).toBe(projectBefore);
    expect(fs.readdirSync(input.draftsRoot)).toEqual([session.draftName]);
    expect(listPublishedFingerprints(session.dramaTitle)).toEqual(fingerprints);
  });

  it("审计包按需补齐，完整时重复导出不重写；更改字幕选项触发草稿重建", async () => {
    const tmpDir = makeTempDir("muxi-draft-audit-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const session = makeSeriesSession({ tmpDir, sessionId: "audit-series" });
    savePlanSession(session);
    const input = { sessionId: session.sessionId, draftsRoot: path.join(tmpDir, "drafts"), includeAuditBundle: true };
    const first = await exportSessionToJianyingDraft(input);
    const zip = first.auditFiles!.find((file) => file.endsWith(".zip"))!;
    fs.utimesSync(zip, 1, 1);
    await exportSessionToJianyingDraft(input);
    expect(fs.statSync(zip).mtimeMs).toBe(1000);
    fs.unlinkSync(zip);
    const fixed = await exportSessionToJianyingDraft(input);
    expect(fixed.reused).toBe(true);
    expect(fs.statSync(zip).size).toBeGreaterThan(0);
    expect(fs.readdirSync(input.draftsRoot)).toEqual([session.draftName]);
    const changed = await exportSessionToJianyingDraft({ ...input, includeAuditBundle: false, includeSubtitleTrack: true });
    expect(changed.backedUpEncryptedPath).toContain("_bak_");
    expect(changed.auditBundleDir).toBeNull();
    const project = path.join(changed.draftPath, "Timelines", "project.json");
    fs.unlinkSync(project);
    const repaired = await exportSessionToJianyingDraft({ ...input, includeAuditBundle: false, includeSubtitleTrack: true });
    expect(repaired.verify.ok).toBe(true);
    expect(fs.existsSync(project)).toBe(true);
    expect(repaired.backedUpEncryptedPath).toContain("_bak_");
  });
});

describe("MUXI v2.3.1 Phase 1B — 短剧取消 / 精确修剪锚点 / MP4 指纹 / 审计净化 / 本地日期 / 字幕物理对齐", () => {
  it("I5: 前台取消立即 abort 当前任务且不误杀无关后台 job，无前台任务时仍可回退取消后台 job", async () => {
    const tmpDir = makeTempDir("muxi-v231-i5-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const session = makeSeriesSession({ tmpDir, sessionId: "ses_i5_fg" });
    savePlanSession(session);

    vi.spyOn(ffmpeg, "detectHardwareH264Encoder").mockResolvedValue({
      encoder: "libx264",
      label: "CPU 软编 (libx264)",
    });
    vi.spyOn(ffmpeg, "probeMedia").mockResolvedValue({
      durationSec: 43.38,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
      videoCodec: "h264",
      audioCodec: "aac",
    });
    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQcPass());

    const ffmpegSignals: Array<AbortSignal | undefined> = [];
    vi.spyOn(ffmpeg, "runFfmpeg").mockImplementation((_args, signal) => {
      ffmpegSignals.push(signal);
      return new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("TASK_CANCELLED"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("TASK_CANCELLED")), { once: true });
      });
    });

    // 无关的后台作业（由 sharedJobManager 管理），不应被前台取消失败逻辑误杀
    const bg = sharedJobManager.enqueueExportMp4Job(
      { sessionId: "ses_i5_bg", outputDir: path.join(tmpDir, "bg-out") },
      "后台短剧",
      path.join(tmpDir, "bg-out"),
      ({ signal }) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("TASK_CANCELLED")), { once: true });
        }),
    );

    try {
      expect(sharedJobManager.listJobs().find((j) => j.jobId === bg.jobId)?.status).toBe("running");

      // 前台导出任务：activeAbortController 在调用瞬间同步建立
      const fgPromise = exportSessionToMp4({
        sessionId: session.sessionId,
        outputDir: path.join(tmpDir, "fg-out"),
        includeAuditBundle: false,
      });
      let fgError: unknown = null;
      const tracked = fgPromise.then(
        () => null,
        (err) => {
          fgError = err;
          return null;
        },
      );
      for (let i = 0; i < 100 && ffmpegSignals.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(ffmpegSignals.length).toBeGreaterThan(0);
      expect(ffmpegSignals[0]?.aborted).toBe(false);

      expect(cancelActiveDuanjuTask()).toBe(true);
      expect(ffmpegSignals[0]?.aborted).toBe(true);
      await tracked;
      expect(fgError).toBeInstanceOf(Error);
      expect((fgError as Error).message).toContain("TASK_CANCELLED");

      // 后台 job 仍在运行，未被顺带取消
      expect(sharedJobManager.listJobs().find((j) => j.jobId === bg.jobId)?.status).toBe("running");

      expect(sharedJobManager.cancelJob(bg.jobId)).toBe(true);
      await new Promise((r) => setTimeout(r, 10));
      expect(sharedJobManager.listJobs().find((j) => j.jobId === bg.jobId)?.status).toBe("cancelled");

      // 没有前台任务时回退 sharedJobManager.cancelLatestRunning
      const bg2 = sharedJobManager.enqueueExportMp4Job(
        { sessionId: "ses_i5_bg2", outputDir: path.join(tmpDir, "bg2-out") },
        "后台短剧2",
        path.join(tmpDir, "bg2-out"),
        ({ signal }) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("TASK_CANCELLED")), { once: true });
          }),
      );
      expect(cancelActiveDuanjuTask()).toBe(true);
      expect(sharedJobManager.listJobs().find((j) => j.jobId === bg2.jobId)?.status).toBe("cancelled");
      await new Promise((r) => setTimeout(r, 10));
      sharedJobManager.dismissJob(bg2.jobId);

      // 前台/后台均空闲时返回 false，证明 activeAbortController 已被正确清理
      expect(cancelActiveDuanjuTask()).toBe(false);
    } finally {
      sharedJobManager.dismissJob(bg.jobId);
    }
  });

  it("I6: 精确修剪同步 startAnchorId/endAnchorId（非锚点置 null、命中新锚点更新），随后微调绝不跳回旧锚点", () => {
    const tmpDir = makeTempDir("muxi-v231-i6-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const baseRow = makeRowFromAnchors({
      anchors,
      episodes,
      startIdx: 0,
      endIdx: 3,
      no: 1,
      title: "锚点同步测试",
    });
    const baseSession = makeSeriesSession({
      tmpDir,
      sessionId: "ses_i6_base",
      anchors,
      rows: [baseRow],
      episodes,
    });
    const freshSession = (sessionId: string) => {
      savePlanSession({ ...baseSession, sessionId, rows: [{ ...baseRow }] });
    };
    freshSession("ses_i6_base");

    expect(baseRow.startAbsSec).toBeCloseTo(9.94, 2);
    expect(baseRow.startAnchorId).toBe("anc_1");
    expect(baseRow.endAbsSec).toBeCloseTo(43.38, 2);
    expect(baseRow.endAnchorId).toBe("anc_4");

    // 1) 起点拖到非锚点时间 15s：startAnchorId 必须显式置 null，endAnchorId 未动保持旧值
    const afterStartTrim = updateSessionClipRow({ sessionId: "ses_i6_base", clipNo: 1, startAbsSec: 15 });
    expect(afterStartTrim.rows[0].startAnchorId).toBeNull();
    expect(afterStartTrim.rows[0].endAnchorId).toBe("anc_4");
    expect(afterStartTrim.rows[0].startAbsSec).toBeCloseTo(15, 2);

    // 从新修剪位置 15s 最近锚点 anc_2(19.94) 顺延一句 -> anc_3(29.94)，
    // 既不会留在旧锚点 anc_1(9.94)，也不会掉回 anc_2(19.94)。
    const nudgedStart = nudgeSessionClipSentence({
      sessionId: "ses_i6_base",
      clipNo: 1,
      target: "start",
      direction: 1,
    });
    expect(nudgedStart.rows[0].startAnchorId).toBe("anc_3");
    expect(nudgedStart.rows[0].startAbsSec).toBeCloseTo(29.94, 2);
    expect(nudgedStart.rows[0].startAbsSec).toBeGreaterThan(25);

    // 2) 止点拖到非锚点时间 25s：endAnchorId 必须显式置 null
    freshSession("ses_i6_end");
    const afterEndTrim = updateSessionClipRow({ sessionId: "ses_i6_end", clipNo: 1, endAbsSec: 25 });
    expect(afterEndTrim.rows[0].endAnchorId).toBeNull();
    expect(afterEndTrim.rows[0].startAnchorId).toBe("anc_1");
    expect(afterEndTrim.rows[0].endAbsSec).toBeCloseTo(25, 2);

    // 从新止点 25s 最近锚点 anc_2(23.38) 顺延一句 -> anc_3(33.38)，
    // 若沿用陈旧 anc_4 则会跳到 anc_5(53.38)。
    const nudgedEnd = nudgeSessionClipSentence({
      sessionId: "ses_i6_end",
      clipNo: 1,
      target: "end",
      direction: 1,
    });
    expect(nudgedEnd.rows[0].endAnchorId).toBe("anc_3");
    expect(nudgedEnd.rows[0].endAbsSec).toBeCloseTo(33.38, 2);
    expect(nudgedEnd.rows[0].endAbsSec).toBeLessThan(40);

    // 3) 拖到恰好命中另一个锚点（snap 对齐点 19.94 / 33.38）时更新为新锚点 ID
    freshSession("ses_i6_match");
    const matched = updateSessionClipRow({
      sessionId: "ses_i6_match",
      clipNo: 1,
      startAbsSec: 19.94,
      endAbsSec: 33.38,
    });
    expect(matched.rows[0].startAnchorId).toBe("anc_2");
    expect(matched.rows[0].endAnchorId).toBe("anc_3");
    expect(matched.rows[0].startLeadSec).toBeCloseTo(0.06, 2);
    // I-4: 命中新锚点且调用方未显式传入 openText/endText 时同步更新对应文本
    expect(matched.rows[0].openText).toBe(anchors[1].text);
    expect(matched.rows[0].endText).toBe(anchors[2].text);

    // 4) 0.45s 容差边界 + I-4 晚于锚点开口 >0.05s 视为非锚点落点
    freshSession("ses_i6_tolerance");
    const nearHit = updateSessionClipRow({
      sessionId: "ses_i6_tolerance",
      clipNo: 1,
      startAbsSec: 10.0,
    });
    expect(nearHit.rows[0].startAnchorId).toBe("anc_1");
    const lateAfterOpen = updateSessionClipRow({
      sessionId: "ses_i6_tolerance",
      clipNo: 1,
      startAbsSec: 10.3,
    });
    expect(lateAfterOpen.rows[0].startAnchorId).toBeNull();
    const nearMiss = updateSessionClipRow({
      sessionId: "ses_i6_tolerance",
      clipNo: 1,
      startAbsSec: 10.55,
    });
    expect(nearMiss.rows[0].startAnchorId).toBeNull();

    // 5) 调用方显式传入 openText/endText 时，即使命中新锚点也不覆盖用户文本
    freshSession("ses_i6_custom_text");
    const customTexts = updateSessionClipRow({
      sessionId: "ses_i6_custom_text",
      clipNo: 1,
      startAbsSec: 19.94,
      endAbsSec: 33.38,
      openText: "自定义开头文本",
      endText: "自定义结尾文本",
    });
    expect(customTexts.rows[0].startAnchorId).toBe("anc_2");
    expect(customTexts.rows[0].endAnchorId).toBe("anc_3");
    expect(customTexts.rows[0].openText).toBe("自定义开头文本");
    expect(customTexts.rows[0].endText).toBe("自定义结尾文本");
  });

  it("I6: startAnchorId=null 时换尾与衍生变体按当前 startAbsSec 定位最近锚点，不跳回首锚点", async () => {
    const tmpDir = makeTempDir("muxi-v231-i6b-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    vi.spyOn(visionStoryboard, "extractFrameThumbDataUrl").mockResolvedValue(null);

    const row = makeRowFromAnchors({
      anchors,
      episodes,
      startIdx: 0,
      endIdx: 4,
      no: 1,
      title: "起点换尾测试",
    });
    const session = makeSeriesSession({
      tmpDir,
      sessionId: "ses_i6_swap",
      anchors,
      rows: [row],
      episodes,
    });
    savePlanSession(session);

    // 精确拖到 anc_5 开口之后（51.5s）：最近锚点为 anc_5(50)，旧逻辑会回退 anchors[0](10)
    const trimmed = updateSessionClipRow({ sessionId: "ses_i6_swap", clipNo: 1, startAbsSec: 51.5 });
    expect(trimmed.rows[0].startAnchorId).toBeNull();

    const swapped = await swapSessionClipEnding({ sessionId: "ses_i6_swap", clipNo: 1 });
    expect(swapped.rows[0].startAbsSec).toBeCloseTo(49.94, 2);
    expect(swapped.rows[0].endAbsSec).toBeCloseTo(73.38, 2);

    savePlanSession({ ...session, sessionId: "ses_i6_spawn", rows: [{ ...row }] });
    const trimmed2 = updateSessionClipRow({ sessionId: "ses_i6_spawn", clipNo: 1, startAbsSec: 51.5 });
    expect(trimmed2.rows[0].startAnchorId).toBeNull();

    const spawned = await spawnSessionClipVariant({ sessionId: "ses_i6_spawn", clipNo: 1 });
    const variant = spawned.rows.find((r) => Math.abs(r.endAbsSec - 73.38) < 0.05);
    expect(variant).toBeTruthy();
    expect(variant!.startAbsSec).toBeCloseTo(49.94, 2);
    expect(variant!.startAnchorId).toBe("anc_5");
  });

  it("I7: 命名模板缺 {no}/{no2} 自动追加 -{no}；同路径冲突报错拒绝覆盖；onClipExported 逐条触发", async () => {
    const tmpDir = makeTempDir("muxi-v231-i7-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));

    expect(
      formatOutputFileName({ template: "{drama}_{title}", dramaTitle: "剧名", no: 3, title: "高光" }),
    ).toBe("剧名_高光-03");
    expect(
      formatOutputFileName({ template: "{drama}_{no}_{title}", dramaTitle: "剧名", no: 3, title: "高光" }),
    ).toBe("剧名_03_高光");
    expect(
      formatOutputFileName({ template: "{drama}-{no2}-{title}", dramaTitle: "剧名", no: 3, title: "高光" }),
    ).toBe("剧名-03-高光");
    expect(
      formatOutputFileName({ template: undefined, dramaTitle: "剧名", no: 3, title: "高光" }),
    ).toBe("剧名_03_高光");

    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const row1 = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: "冲突标题" });

    // 冲突检测在真正编码前即触发，绝不静默覆盖前一条成片
    const collisionRows: CutRowDto[] = [
      { ...row1, no: 1, title: "冲突标题" },
      { ...row1, no: 1, title: "冲突标题" },
    ];
    const collisionDir = path.join(tmpDir, "collision");
    await expect(
      exportDirectMp4Clips({
        outputDir: collisionDir,
        dramaTitle: "剧名",
        canvasWidth: 1080,
        canvasHeight: 1920,
        fps: 30,
        rows: collisionRows,
        episodes,
        outros: [],
        hardenedOverlayPath: null,
      }),
    ).rejects.toThrow(/导出文件名冲突/);
    expect(fs.existsSync(path.join(collisionDir, "剧名_01_冲突标题.mp4"))).toBe(false);

    // 正常逐条导出：每条落盘后立即触发 onClipExported
    vi.spyOn(ffmpeg, "detectHardwareH264Encoder").mockResolvedValue({
      encoder: "libx264",
      label: "CPU 软编 (libx264)",
    });
    vi.spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (args) => {
      const out = args[args.length - 1];
      if (typeof out === "string" && out.toLowerCase().endsWith(".mp4")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, Buffer.alloc(2048, 7));
      }
    });
    vi.spyOn(ffmpeg, "probeMedia").mockResolvedValue({
      durationSec: 33.44,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
      videoCodec: "h264",
      audioCodec: "aac",
    });
    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQcPass());

    const row2 = makeRowFromAnchors({ anchors, episodes, startIdx: 1, endIdx: 4, no: 2, title: "第二条" });
    const events: Array<{ clipNo: number; filePath: string; fileName: string }> = [];
    const directRes = await exportDirectMp4Clips({
      outputDir: path.join(tmpDir, "direct"),
      dramaTitle: "剧名",
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [{ ...row1, no: 1, title: "第一条" }, row2],
      episodes,
      outros: [],
      hardenedOverlayPath: null,
      fileNamingTemplate: "{drama}-{title}",
      onClipExported: (exported) => events.push(exported),
    });
    expect(directRes.exportedFiles.length).toBe(2);
    expect(events.length).toBe(2);
    expect(events.map((e) => e.clipNo)).toEqual([1, 2]);
    expect(events[0].fileName).toBe("剧名-第一条-01.mp4");
    expect(events[1].fileName).toBe("剧名-第二条-02.mp4");
    for (const e of events) {
      expect(fs.existsSync(e.filePath)).toBe(true);
      expect(path.resolve(e.filePath).startsWith(path.resolve(tmpDir, "direct") + path.sep)).toBe(true);
    }
  });

  it("I8: exportSessionToMp4 逐条登记 published_fingerprints（全量成功 / 中途失败已落盘不遗漏）", async () => {
    const tmpDir = makeTempDir("muxi-v231-i8-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const row1 = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: "指纹一" });
    const row2 = makeRowFromAnchors({ anchors, episodes, startIdx: 1, endIdx: 4, no: 2, title: "指纹二" });
    const session = makeSeriesSession({
      tmpDir,
      sessionId: "ses_i8",
      dramaTitle: "指纹测试剧",
      anchors,
      rows: [row1, row2],
      episodes,
    });
    savePlanSession(session);

    vi.spyOn(ffmpeg, "detectHardwareH264Encoder").mockResolvedValue({
      encoder: "libx264",
      label: "CPU 软编 (libx264)",
    });
    vi.spyOn(ffmpeg, "probeMedia").mockResolvedValue({
      durationSec: 33.44,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
      videoCodec: "h264",
      audioCodec: "aac",
    });
    vi.spyOn(exportQc, "auditExportedMp4").mockResolvedValue(makeQcPass());

    let encodeCalls = 0;
    let failOnCall = 0;
    vi.spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (args) => {
      encodeCalls++;
      if (failOnCall > 0 && encodeCalls >= failOnCall) {
        throw new Error("模拟第二条成片编码失败");
      }
      const out = args[args.length - 1];
      if (typeof out === "string" && out.toLowerCase().endsWith(".mp4")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, Buffer.alloc(2048, 3));
      }
    });

    const fullRes = await exportSessionToMp4({
      sessionId: session.sessionId,
      outputDir: path.join(tmpDir, "mp4-full"),
      includeAuditBundle: false,
    });
    expect(fullRes.exportedFiles.length).toBe(2);

    const expected1 = {
      hookSig: `ep1@${Math.round(row1.startLocalSec)}:${row1.openText.slice(0, 20)}`,
      endSig: `ep1@${Math.round(row1.endLocalSec)}:${row1.endText.slice(0, 20)}`,
    };
    const expected2 = {
      hookSig: `ep1@${Math.round(row2.startLocalSec)}:${row2.openText.slice(0, 20)}`,
      endSig: `ep1@${Math.round(row2.endLocalSec)}:${row2.endText.slice(0, 20)}`,
    };
    const fpFull = listPublishedFingerprints("指纹测试剧");
    expect(fpFull.length).toBe(2);
    expect(fpFull.every((f) => f.workflowKind === "series")).toBe(true);
    expect(fpFull.some((f) => f.hookSig === expected1.hookSig && f.endSig === expected1.endSig)).toBe(true);
    expect(fpFull.some((f) => f.hookSig === expected2.hookSig && f.endSig === expected2.endSig)).toBe(true);

    // 中途失败：第 1 条落盘即登记指纹，第 2 条失败不得抹掉已导出条目的指纹记录
    clearPublishedFingerprints("指纹测试剧", "series");
    encodeCalls = 0;
    failOnCall = 2;
    await expect(
      exportSessionToMp4({
        sessionId: session.sessionId,
        outputDir: path.join(tmpDir, "mp4-partial"),
        includeAuditBundle: false,
      }),
    ).rejects.toThrow("模拟第二条成片编码失败");
    const fpPartial = listPublishedFingerprints("指纹测试剧");
    expect(fpPartial.length).toBe(1);
    expect(fpPartial[0].hookSig).toBe(expected1.hookSig);
    expect(fpPartial[0].endSig).toBe(expected1.endSig);

    // Concurrent retries reuse the first clip and render the missing clip only once.
    closeAppStore();
    failOnCall = 0;
    encodeCalls = 0;
    const retry = {
      sessionId: session.sessionId,
      outputDir: path.join(tmpDir, "mp4-partial"),
      includeAuditBundle: false,
    };
    const [a, b] = await Promise.all([exportSessionToMp4(retry), exportSessionToMp4(retry)]);
    expect(a.exportedFiles[0].reused).toBe(true);
    expect(b.exportedFiles[0].reused).toBe(true);
    expect(encodeCalls).toBe(1);
    expect(fs.readdirSync(retry.outputDir)).toHaveLength(2);

    // Even a same-size edit must survive a retry and cannot be returned as a cache hit.
    const original = a.exportedFiles[0].filePath;
    const edited = Buffer.alloc(2048, 17);
    fs.writeFileSync(original, edited);
    const replacement = await exportSessionToMp4({ ...retry, clipNumbers: [1] });
    expect(replacement.exportedFiles[0].filePath).not.toBe(original);
    expect(fs.readFileSync(original)).toEqual(edited);
    expect(encodeCalls).toBe(2);
    const repeated = await exportSessionToMp4(retry);
    expect(repeated.exportedFiles.every((clip) => clip.reused)).toBe(true);
    expect(encodeCalls).toBe(2);
  });

  it("C4: 短剧审计包目录复用 sanitizeJianyingDraftName 净化（.. / CON / 非法字符）且严格落在允许目录内", async () => {
    const tmpDir = makeTempDir("muxi-v231-c4-");
    const dataDir = path.join(tmpDir, "userdata");
    setStoreDataDirForTests(dataDir);
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const draftsRoot = path.join(tmpDir, "drafts");

    expect(sanitizeJianyingDraftName("..\\..\\escape", "fallback")).toBe("escape");
    expect(sanitizeJianyingDraftName("../..", "fallback")).toBe("fallback");
    expect(sanitizeJianyingDraftName("CON", "fallback")).toBe("_CON");
    expect(sanitizeJianyingDraftName("NUL", "fallback")).toBe("_NUL");
    expect(sanitizeJianyingDraftName("她是谁?:A/B", "fallback")).toBe("她是谁_A_B");

    const maliciousNames = ["..\\..\\escape", "CON", "她是谁?:A/B"];
    const deliverablesRoot = path.resolve(dataDir, "deliverables");

    // 1) 剪映草稿审计包：默认目录位于 deliverablesRoot 下且目录名已安全净化
    for (let i = 0; i < maliciousNames.length; i++) {
      const rawName = maliciousNames[i];
      const row = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: `审计${i}` });
      const session = makeSeriesSession({
        tmpDir,
        sessionId: `ses_c4_draft_${i}`,
        draftName: rawName,
        anchors,
        rows: [row],
        episodes,
      });
      savePlanSession(session);
      const res = await exportSessionToJianyingDraft({
        sessionId: session.sessionId,
        draftName: rawName,
        draftsRoot,
        includeAuditBundle: true,
      });
      const safeName = sanitizeJianyingDraftName(rawName, session.sessionId);
      expect(res.draftName).toBe(safeName);
      expect(path.resolve(res.draftPath).startsWith(path.resolve(draftsRoot) + path.sep)).toBe(true);
      expect(res.auditBundleDir).toBe(path.join(deliverablesRoot, safeName));
      expect(path.resolve(res.auditBundleDir!).startsWith(deliverablesRoot + path.sep)).toBe(true);
      expect(path.basename(res.auditBundleDir!)).not.toContain("..");
      expect(fs.existsSync(res.auditBundleDir!)).toBe(true);
      const auditFiles = res.auditFiles ?? [];
      expect(auditFiles.length).toBeGreaterThan(0);
      for (const f of auditFiles) {
        const resolved = path.resolve(f);
        expect(resolved.startsWith(path.resolve(res.auditBundleDir!) + path.sep)).toBe(true);
        expect(path.basename(resolved)).not.toMatch(/[<>:"|?*\r\n]/);
        expect(fs.existsSync(resolved)).toBe(true);
      }
    }

    // 2) MP4 审计包：目录名同样净化且严格位于 outputDir 内
    vi.spyOn(mp4Exporter, "exportDirectMp4Clips").mockResolvedValue({
      outputDir: path.join(tmpDir, "mp4-c4"),
      exportedFiles: [],
      qcSummary: { total: 0, passed: 0, warned: 0, failed: 0 },
    });
    for (let i = 0; i < maliciousNames.length; i++) {
      const rawName = maliciousNames[i];
      const row = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: `MP4审计${i}` });
      const session = makeSeriesSession({
        tmpDir,
        sessionId: `ses_c4_mp4_${i}`,
        draftName: rawName,
        anchors,
        rows: [row],
        episodes,
      });
      savePlanSession(session);
      const outDir = path.join(tmpDir, `mp4-c4-${i}`);
      fs.mkdirSync(outDir, { recursive: true });
      const res = await exportSessionToMp4({
        sessionId: session.sessionId,
        outputDir: outDir,
        includeAuditBundle: true,
      });
      const safeName = sanitizeJianyingDraftName(rawName, session.sessionId);
      expect(res.auditBundleDir).toBe(path.join(path.resolve(outDir), `${safeName}-交付审计包`));
      expect(path.resolve(res.auditBundleDir!).startsWith(path.resolve(outDir) + path.sep)).toBe(true);
      expect(fs.existsSync(res.auditBundleDir!)).toBe(true);
      for (const f of res.auditFiles ?? []) {
        expect(path.resolve(f).startsWith(path.resolve(res.auditBundleDir!) + path.sep)).toBe(true);
        expect(fs.existsSync(path.resolve(f))).toBe(true);
      }
    }
  });

  it("M4: 短剧 MP4 命名与发布运营套件日期标签使用本地时间（而非 UTC）", async () => {
    const tmpDir = makeTempDir("muxi-v231-m4-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));

    // UTC+8 本地 2025-01-02 01:30 对应 UTC 2025-01-01 17:30：旧 toISOString 会显示 0101，本地应为 0102
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 0, 2, 1, 30, 0));
    try {
      const name = formatOutputFileName({
        template: "{MMDD}-{drama}-{no}-{title}",
        dramaTitle: "本地日期",
        no: 1,
        title: "晨间",
      });
      expect(name).toBe("0102-本地日期-01-晨间");
    } finally {
      vi.useRealTimers();
    }

    const localTag = (d: Date) =>
      `${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const row = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: "发布套件" });
    const session = makeSeriesSession({
      tmpDir,
      sessionId: "ses_m4_kit",
      dramaTitle: "运营测试剧",
      anchors,
      rows: [row],
      episodes,
    });
    savePlanSession(session);

    const beforeTag = localTag(new Date());
    const kit = await exportPublishKit({ sessionId: session.sessionId, workflowKind: "series" });
    const afterTag = localTag(new Date());
    const dirName = path.basename(kit.outputDir);
    const expectedBases = [`运营测试剧-发布运营套件-${beforeTag}`, `运营测试剧-发布运营套件-${afterTag}`];
    expect(expectedBases).toContain(dirName);
    expect(
      path.resolve(kit.outputDir).startsWith(path.resolve(resolveDataDir(), "deliverables") + path.sep),
    ).toBe(true);
  });

  it("M6: 剪映可编辑字幕起点保持物理精确（+startLeadSec 对齐真实人声开口，不人为提前 60ms）", async () => {
    const tmpDir = makeTempDir("muxi-v231-m6-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const row = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: "字幕对齐" });
    // snapStartSec 将成片起点提前到 10.00 - 0.06 = 9.94s
    expect(row.startLeadSec).toBeCloseTo(0.06, 2);
    expect(row.startAbsSec).toBeCloseTo(9.94, 2);

    const res = await writeMultiTimelineJianyingDraft({
      draftsRoot: path.join(tmpDir, "drafts-m6"),
      draftName: "字幕物理对齐",
      canvasWidth: 1080,
      canvasHeight: 1920,
      fps: 30,
      rows: [row],
      episodes,
      outros: [],
      hardenedOverlaySourcePath: null,
      includeSubtitleTrack: true,
      anchors,
    });
    expect(res.verify.ok).toBe(true);

    const content = JSON.parse(
      fs.readFileSync(path.join(res.draftPath, "draft_content.json"), "utf8"),
    ) as {
      tracks?: Array<{
        name?: string;
        segments?: Array<{ target_timerange: { start: number; duration: number } }>;
      }>;
    };
    const subTrack = (content.tracks ?? []).find((t) => t.name === "SubtitleTrack");
    expect(subTrack).toBeTruthy();
    const segs = [...(subTrack!.segments ?? [])].sort(
      (a, b) => a.target_timerange.start - b.target_timerange.start,
    );
    expect(segs.length).toBeGreaterThanOrEqual(2);
    // 成片 t=0 对应原片 9.94s；首句人声真实开口在原片 10.00s -> 成片物理时刻 0.06s (= startLeadSec)，绝不能是 0
    expect(segs[0].target_timerange.start).toBe(60_000);
    expect(segs[0].target_timerange.start).toBe(Math.round(row.startLeadSec * 1_000_000));
    // 第二句开口 20.00s -> 成片物理时刻 10.06s
    expect(segs[1].target_timerange.start).toBe(Math.round((20 - row.startAbsSec) * 1_000_000));
  });

  it("I-1: exportSessionToMp4 前置校验抛错后立即清理 activeAbortController，绝不泄漏", async () => {
    const tmpDir = makeTempDir("muxi-v231-i1-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));

    // 1) 缺失会话：loadPlanSession 前置校验抛错
    await expect(
      exportSessionToMp4({
        sessionId: "ses_missing",
        outputDir: path.join(tmpDir, "out-missing"),
        includeAuditBundle: false,
      }),
    ).rejects.toThrow("找不到排片会话");
    expect(cancelActiveDuanjuTask()).toBe(false);

    // 2) 体检拦截：assertNoBlockedClipsForExport 前置校验抛错
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const baseRow = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: "阻塞成片" });
    const blockedRow: CutRowDto = {
      ...baseRow,
      health: {
        status: "blocked",
        score: 0,
        checks: [],
        repairedCount: 0,
        blockedReasons: ["测试阻塞原因"],
        warnings: [],
        checkedAt: new Date().toISOString(),
      },
    };
    const session = makeSeriesSession({
      tmpDir,
      sessionId: "ses_i1_blocked",
      anchors,
      rows: [blockedRow],
      episodes,
    });
    savePlanSession(session);
    await expect(
      exportSessionToMp4({
        sessionId: session.sessionId,
        outputDir: path.join(tmpDir, "out-blocked"),
        includeAuditBundle: false,
      }),
    ).rejects.toThrow(/成片体检官拦截导出/);
    // 若控制器泄漏，这里会误报 true 并阻断后续后台任务取消
    expect(cancelActiveDuanjuTask()).toBe(false);
  });

  it("I-2: 审计包文件名统一净化（\\n/\\t 控制字符与 120 字超长 draftName 均成功写入不抛错）", async () => {
    const tmpDir = makeTempDir("muxi-v231-i2-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const rawDraftName = `长剧名\n\t控制字符${"长".repeat(120)}`;
    const row = makeRowFromAnchors({ anchors, episodes, startIdx: 0, endIdx: 3, no: 1, title: "净化" });
    const session = makeSeriesSession({
      tmpDir,
      sessionId: "ses_i2",
      draftName: rawDraftName,
      anchors,
      rows: [row],
      episodes,
    });
    savePlanSession(session);

    const safeBase = sanitizeJianyingDraftName(rawDraftName, session.sessionId);
    expect(safeBase.length).toBeLessThanOrEqual(80);
    expect(safeBase).not.toMatch(/[\x00-\x1f\x7f<>:"/\\|?*]/);
    expect(safeBase).not.toContain("..");

    const outDir = path.join(tmpDir, "audit-i2");
    const bundle = await exportSessionDeliveryBundle({
      session,
      targetDir: outDir,
      includeContactSheets: false,
    });
    expect(bundle.files.length).toBe(4);
    const suffixes = new Set(["-完整运行日志.md", "-排片表.md", "-plan.tsv", "-原始记录.zip"]);
    for (const f of bundle.files) {
      const resolved = path.resolve(f);
      expect(resolved.startsWith(path.resolve(outDir) + path.sep)).toBe(true);
      const base = path.basename(resolved);
      expect(base).not.toMatch(/[\x00-\x1f\x7f<>:"/\\|?*]/);
      expect(Buffer.byteLength(base, "utf8")).toBeLessThanOrEqual(255);
      const suffix = [...suffixes].find((ending) => base.endsWith(ending));
      if (!suffix) throw new Error("审计包文件后缀不符或重复");
      suffixes.delete(suffix);
      const prefix = base.slice(0, -suffix.length);
      expect(prefix.trim().length).toBeGreaterThan(0);
      expect(safeBase.startsWith(prefix)).toBe(true);
      expect(Buffer.byteLength(prefix, "utf8")).toBeLessThanOrEqual(150);
      expect(Buffer.from(prefix, "utf8").toString("utf8")).toBe(prefix);
      expect(fs.existsSync(resolved)).toBe(true);
      expect(fs.statSync(resolved).size).toBeGreaterThan(0);
    }
    expect(bundle.files.some((f) => path.basename(f).endsWith("-完整运行日志.md"))).toBe(true);

    // 完整导出剪映草稿 + 审计包链路同样不因控制字符/超长草稿名抛 ENOENT
    const draftRes = await exportSessionToJianyingDraft({
      sessionId: session.sessionId,
      draftsRoot: path.join(tmpDir, "drafts-i2"),
      includeAuditBundle: true,
    });
    expect(draftRes.auditBundleDir).toBeTruthy();
    expect((draftRes.auditFiles ?? []).length).toBeGreaterThan(0);
    for (const f of draftRes.auditFiles ?? []) {
      const base = path.basename(f);
      expect(base).not.toMatch(/[\x00-\x1f\x7f<>:"/\\|?*]/);
      expect(fs.existsSync(f)).toBe(true);
    }
  });

  it("I-3: 100 字长模板与 80 字长剧名截断仍保留序号后缀（≤88 字、唯一、无 .mp4.mp4）", () => {
    const longTemplate = `${"模".repeat(100)}.mp4`;
    const longDrama = "剧".repeat(80);
    const n1 = formatOutputFileName({ template: longTemplate, dramaTitle: longDrama, no: 1, title: "标题一" });
    const n2 = formatOutputFileName({ template: longTemplate, dramaTitle: longDrama, no: 2, title: "标题二" });
    expect(n1).not.toBe(n2);
    for (const [name, suffix] of [[n1, "-01"], [n2, "-02"]] as const) {
      expect(name.length).toBeLessThanOrEqual(88);
      expect(name).not.toMatch(/[<>:"/\\|?*]/);
      expect(name.toLowerCase()).not.toContain(".mp4");
      expect(name.endsWith(suffix)).toBe(true);
    }

    const templWithDrama = `{drama}-${"长".repeat(100)}-{no}.mp4`;
    const d1 = formatOutputFileName({ template: templWithDrama, dramaTitle: longDrama, no: 1, title: "标题" });
    const d2 = formatOutputFileName({ template: templWithDrama, dramaTitle: longDrama, no: 2, title: "标题" });
    expect(d1).not.toBe(d2);
    for (const [name, suffix] of [[d1, "-01"], [d2, "-02"]] as const) {
      expect(name.length).toBeLessThanOrEqual(88);
      expect(name.toLowerCase()).not.toContain(".mp4");
      expect(name.endsWith(suffix)).toBe(true);
    }

    // 模板末尾带 .mp4 且含 {no} 时也不得生成 .mp4.mp4（调用方统一补扩展名）
    const withExt = formatOutputFileName({
      template: "{drama}-{no}.mp4",
      dramaTitle: "短剧",
      no: 1,
      title: "标题",
    });
    expect(withExt).toBe("短剧-01");
  });

  it("I-4: 仅更新 startAbsSec 跨过旧 endAbsSec 时同步清空 endAnchorId，结尾侧微调绝不跳回旧锚点", () => {
    const tmpDir = makeTempDir("muxi-v231-i4-");
    setStoreDataDirForTests(path.join(tmpDir, "userdata"));
    const episodes = makeEpisodes(tmpDir);
    const anchors = makeAnchors();
    const row = makeRowFromAnchors({
      anchors,
      episodes,
      startIdx: 0,
      endIdx: 3,
      no: 1,
      title: "跨尾拖动测试",
    });
    const session = makeSeriesSession({ tmpDir, sessionId: "ses_i4", anchors, rows: [row], episodes });
    savePlanSession(session);
    expect(row.endAnchorId).toBe("anc_4");
    expect(row.endAbsSec).toBeCloseTo(43.38, 2);

    // 仅传 startAbsSec=50，跨过旧 endAbsSec=43.38：endAbsSec 被顶高到 50+1=51.0
    const updated = updateSessionClipRow({ sessionId: "ses_i4", clipNo: 1, startAbsSec: 50 });
    const rowAfter = updated.rows[0];
    expect(rowAfter.startAbsSec).toBeCloseTo(50, 2);
    expect(rowAfter.endAbsSec).toBeCloseTo(51, 2);
    expect(rowAfter.startAnchorId).toBe("anc_5");
    // 新止点 51s 不匹配任何锚点（最近 anc_5 句尾 53.38 距离 2.38s）→ 必须清为 null
    expect(rowAfter.endAnchorId).toBeNull();

    // 结尾侧 nudge +1：从新止点 51 最近锚点 anc_5 顺延到 anc_6(63.38)，
    // 若沿用陈旧 anc_4 则会错跳到 anc_5(53.38) 或回退 43.38。
    const nudged = nudgeSessionClipSentence({
      sessionId: "ses_i4",
      clipNo: 1,
      target: "end",
      direction: 1,
    });
    expect(nudged.rows[0].endAnchorId).toBe("anc_6");
    expect(nudged.rows[0].endAbsSec).toBeCloseTo(63.38, 2);
  });
});
