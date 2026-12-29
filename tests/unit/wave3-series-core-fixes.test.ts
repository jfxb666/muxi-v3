import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CutPlanSessionDto, EpisodeItemDto, SentenceAnchorDto } from "../../src/shared/duanju-ipc";
import { verifyAndRepairCutPlanAudioGate } from "../../src/main/duanju/audio-gate-verifier";
import { buildRowFromAnchors, validateCutPlan } from "../../src/main/duanju/cut-planner";
import {
  exportSessionToJianyingDraft, exportSessionToMp4, scanSeriesBatchRoot, updateSessionClipRow,
} from "../../src/main/duanju/cut-series";
import * as exportQc from "../../src/main/duanju/export-qc";
import * as receipts from "../../src/main/duanju/export-receipt";
import { exportDirectMp4Clips } from "../../src/main/duanju/mp4-exporter";
import { buildOverlayCacheLocation, hardenTemplateOverlay } from "../../src/main/duanju/overlay-hardener";
import * as ffmpeg from "../../src/main/media/ffmpeg";
import {
  closeAppStore,
  loadPlanSession,
  savePlanSession,
  setStoreDataDirForTests,
} from "../../src/main/storage/app-store";
import { readRecentDiagnosticLogs } from "../../src/main/storage/diagnostic-log";

let root: string;
const sessionId = "wave3-series";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-wave3-series-"));
  setStoreDataDirForTests(path.join(root, "userdata"));
});

afterEach(() => {
  vi.restoreAllMocks();
  closeAppStore();
  setStoreDataDirForTests(null);
  fs.rmSync(root, { recursive: true, force: true });
});

function makeSession(clipCount = 1): CutPlanSessionDto {
  const episodes: EpisodeItemDto[] = [{
    episodeNum: 1, fileName: "ep.mp4", filePath: path.join(root, "ep.mp4"),
    durationSec: 100, absStartSec: 0, width: 64, height: 96, fps: 30, hasAudio: true,
  }];
  const anchors: SentenceAnchorDto[] = Array.from({ length: 8 }, (_, i) => ({
    id: `a${i}`, episodeNum: 1, absStartSec: 10 * i + 10, absEndSec: 10 * i + 13,
    postSilenceSec: 1, nextVoiceAbsSec: 10 * i + 14, text: `悬念句 ${i}`,
    hookScore: 80, cliffhangerScore: 90,
  }));
  const rows = Array.from({ length: clipCount }, (_, i) => buildRowFromAnchors({
    no: i + 1, startAnchor: anchors[2 * i], endAnchor: anchors[2 * i + 1],
    allAnchors: anchors, episodes, outro: null,
  }));
  const config = { clipCount, minDurationSec: 8, maxDurationSec: 90 };
  return {
    sessionId, createdAt: new Date().toISOString(), dramaTitle: "测试短剧", draftName: "测试草稿",
    episodesDir: root, templatePngPath: null, outrosDir: null, clipCountTarget: clipCount,
    minDurationSec: config.minDurationSec, maxDurationSec: config.maxDurationSec,
    plannerUsed: "local_rules", subtitleSource: "audio_only", overlay: null, anchors, rows,
    inspection: {
      episodesDir: root, dramaTitle: "测试短剧", episodes, totalDurationSec: 100,
      dominantWidth: 64, dominantHeight: 96, dominantFps: 30,
      missingEpisodes: [], resolutionWarnings: [], outrosDir: null, outros: [],
    },
    validation: validateCutPlan(rows, config, 100),
  };
}

describe("原片自由精剪", () => {
  it.each([
    [32.95, 0, /句中|复检/],
    [37, 0, /尚未|复检/],
    [33.18, 0.18, /停顿不足.*0\.18/],
    [33.34, 0.34, /停顿不足.*0\.34/],
  ] as const)("尾点移至 %ss 后原证据失效，重新命中有效尾点时恢复", (endAbsSec, gap, note) => {
    const session = makeSession();
    session.rows[0].audioNote = "上次实测通过";
    savePlanSession(session);
    const result = updateSessionClipRow({ sessionId, clipNo: 1, endAbsSec });
    const row = result.rows[0];
    expect(row).toMatchObject({ endAnchorId: null, audioCheckOk: false, postSpeechGapSec: gap });
    expect(row.audioNote).toMatch(note);
    expect(row.health?.checks.find((check) => check.gate === "audio_cut_clean")?.status)
      .toBe(gap < 0.2 ? "blocked" : "repaired_warn");
    expect(result.validation.audioPassCount).toBe(0);
    expect(loadPlanSession(sessionId)?.rows[0].audioCheckOk).toBe(false);

    const restored = updateSessionClipRow({ sessionId, clipNo: 1, endAbsSec: 33.38 });
    expect(restored.rows[0]).toMatchObject({
      endAnchorId: "a2", audioCheckOk: true, postSpeechGapSec: 0.38, endText: "悬念句 2",
    });
    expect(restored.rows[0].audioNote).toContain("0.38");
    expect(restored.validation.audioPassCount).toBe(1);
    expect(restored.healthSummary?.blockedCount).toBe(0);
  });

  it("只改起点也复核无锚点的旧尾点，改标题则不动音频证据", () => {
    const session = makeSession();
    Object.assign(session.rows[0], { endAbsSec: 27, endAnchorId: null, audioNote: "旧结论" });
    savePlanSession(session);
    const renamed = updateSessionClipRow({ sessionId, clipNo: 1, title: "新标题" });
    expect(renamed.rows[0].audioNote).toBe("旧结论");
    const edited = updateSessionClipRow({ sessionId, clipNo: 1, startAbsSec: 12 });
    expect(edited.rows[0]).toMatchObject({ audioCheckOk: false, endAnchorId: null, postSpeechGapSec: 0 });
    expect(edited.rows[0].audioNote).toContain("复检");
  });

  it("按锚点实际停顿和下一句开口保护量校验，允许恰好 0.35 秒的吸附点", () => {
    const session = makeSession();
    Object.assign(session.anchors[2], { postSilenceSec: 0.18, nextVoiceAbsSec: 33.18 });
    Object.assign(session.anchors[3], { postSilenceSec: 0.4, nextVoiceAbsSec: 43.4 });
    savePlanSession(session);
    const edit = (endAbsSec: number) => updateSessionClipRow({ sessionId, clipNo: 1, endAbsSec }).rows[0];
    expect(edit(33.13)).toMatchObject({ audioCheckOk: false, endAnchorId: null, postSpeechGapSec: 0.13 });
    expect(edit(43.38)).toMatchObject({ audioCheckOk: false, endAnchorId: null });
    expect(edit(43.35)).toMatchObject({ audioCheckOk: true, endAnchorId: "a3", postSpeechGapSec: 0.35 });
  });

  it("没有下一句开口时间时，留白证据仍不能超过预计算的短停顿", () => {
    const session = makeSession();
    Object.assign(session.anchors[2], { postSilenceSec: 0.18, nextVoiceAbsSec: null });
    savePlanSession(session);
    const { rows } = updateSessionClipRow({ sessionId, clipNo: 1, endAbsSec: 33.38 });
    expect(rows[0]).toMatchObject({ endAnchorId: null, audioCheckOk: false, postSpeechGapSec: 0.18 });
    expect(rows[0].audioNote).toMatch(/停顿不足.*0\.18/);
  });
});

describe("原片 PCM 复核", () => {
  it.each([2, 30])("仅解出 %i 帧，未覆盖尾点时标明包络回退且不提升未通过的行", async (frames) => {
    const { rows, inspection, anchors } = makeSession(2);
    fs.writeFileSync(inspection.episodes[0].filePath, "原片");
    vi.spyOn(ffmpeg, "decodeMono16kPcm").mockResolvedValue(new Int16Array(frames * 320));
    Object.assign(rows[1], { audioCheckOk: false, postSpeechGapSec: 0.12 });
    const gate = await verifyAndRepairCutPlanAudioGate({
      rows, episodes: inspection.episodes, anchors, audioIndex: [], minBody: 8, maxBody: 90,
    });
    for (const [index, row] of gate.rows.entries()) {
      expect(row.audioNote).toMatch(/采样不足.*包络.*未完成原始 PCM 实测/);
      expect(row.audioNote).not.toMatch(/PCM 实测通过|PCM 实测尾静音/);
      expect(row.postSpeechGapSec).toBe(rows[index].postSpeechGapSec);
      expect(gate.auditItems[index]).toMatchObject({ ok: row.audioCheckOk, reason: row.audioNote });
    }
    expect(gate.rows[1].audioCheckOk).toBe(false);
    expect(gate.remainingViolations).toBe(1);
    expect(gate.diffs).toHaveLength(0);
  });
});

describe("模板加固缓存", () => {
  it("按解析后的路径、大小、修改时间和画布区分同路径替换的模板", () => {
    const file = path.join(root, "template.png");
    const locate = () => buildOverlayCacheLocation(file, 64, 96);
    fs.writeFileSync(file, "模板");
    fs.utimesSync(file, 100, 100);
    const first = locate();
    expect(buildOverlayCacheLocation(path.relative(".", file), 64, 96)).toEqual(first);
    expect(path.basename(first.cacheDir)).toBe(first.cacheKey);
    expect(first.hardenedPngPath).toBe(path.join(first.cacheDir, "overlay_64x96.png"));
    expect(buildOverlayCacheLocation(file, 96, 64).cacheKey).not.toBe(first.cacheKey);
    fs.writeFileSync(file, "模板替换");
    fs.utimesSync(file, 100, 100);
    const replaced = locate();
    expect(replaced.cacheKey).not.toBe(first.cacheKey);
    fs.utimesSync(file, 101, 101);
    expect(locate().cacheKey).not.toBe(replaced.cacheKey);
  });

  it("加固与会话导出共享缓存位置，文件清理后可重新生成", async () => {
    vi.spyOn(os, "tmpdir").mockReturnValue(root);
    const session = makeSession();
    const file = path.join(root, "template.png");
    const rgba = new Uint8Array(64 * 96 * 4);
    ffmpeg.writeRgbaPng(file, 64, 96, rgba);
    vi.spyOn(ffmpeg, "decodeImageRgba").mockResolvedValue({ width: 64, height: 96, rgba });
    session.templatePngPath = file;
    session.overlay = await hardenTemplateOverlay({ templatePngPath: file, canvasWidth: 64, canvasHeight: 96 });
    const { hardenedPngPath } = buildOverlayCacheLocation(file, 64, 96);
    expect(session.overlay.hardenedPngPath).toBe(hardenedPngPath);
    savePlanSession(session);
    const draft = { sessionId, draftsRoot: path.join(root, "drafts"), includeAuditBundle: false };
    fs.utimesSync(hardenedPngPath, 100, 100);
    expect((await exportSessionToJianyingDraft(draft)).verify.ok).toBe(true);
    expect(fs.statSync(hardenedPngPath).mtimeMs).toBe(100000);
    fs.unlinkSync(hardenedPngPath);
    const result = await exportSessionToJianyingDraft(draft);
    expect(fs.readFileSync(path.join(result.draftPath, "muxi_assets", "overlay_64x96.png")))
      .toEqual(fs.readFileSync(hardenedPngPath));
  });
});

function exportFixture(clipCount = 1) {
  const session = makeSession(clipCount);
  const draft = { sessionId, draftsRoot: path.join(root, "drafts"), includeAuditBundle: false };
  const mp4 = { sessionId, outputDir: path.join(root, "mp4"), includeAuditBundle: false };
  const outro = {
    id: "tail", fileName: "tail.mp4", filePath: path.join(root, "tail.mp4"),
    durationSec: 3, width: 64, height: 96,
  };
  session.inspection.outros.push(outro);
  vi.spyOn(ffmpeg, "detectHardwareH264Encoder").mockResolvedValue({ encoder: "libx264", label: "CPU" });
  vi.spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (args) => {
    fs.writeFileSync(args[args.length - 1], Buffer.alloc(2048));
  });
  vi.spyOn(ffmpeg, "probeMedia").mockResolvedValue({
    durationSec: 13.44, width: 64, height: 96, fps: 30, hasAudio: true, videoCodec: "h264", audioCodec: "aac",
  });
  vi.spyOn(exportQc, "auditExportedMp4").mockImplementation(async ({ expectedDurationSec }) => ({
    status: "pass", actualDurationSec: 13.44, expectedDurationSec, durationDeltaSec: 0,
    fileSizeBytes: 2048, hasVideo: true, hasAudio: true, blackFrameCount: 0, blackDurationSec: 0,
    longSilenceCount: 0, issues: [], checkedAt: new Date().toISOString(),
  }));
  return { session, draft, mp4, outro };
}

describe("会话导出片尾预检", () => {
  it.each(["片尾文件", "片尾记录"])("缺失%s时两入口列出所有受影响条号和文件名，试导只检查选中条目", async (missing) => {
    const { session, draft, mp4, outro } = exportFixture(3);
    for (const row of [session.rows[0], session.rows[2]]) {
      Object.assign(row, { outroId: outro.id, outroFileName: outro.fileName, outroDurationSec: 3, totalDurationSec: 16.44 });
    }
    if (missing === "片尾记录") session.inspection.outros = [];
    savePlanSession(session);
    const message = /第 1、3 条.*片尾.*tail\.mp4.*重新定位.*关闭/;
    await expect(exportSessionToJianyingDraft(draft)).rejects.toThrow(message);
    await expect(exportSessionToMp4(mp4)).rejects.toThrow(message);
    await expect(exportSessionToMp4({ ...mp4, clipNumbers: [3] })).rejects.toThrow(/第 3 条.*tail\.mp4/);
    expect(fs.existsSync(draft.draftsRoot)).toBe(false);
    expect(fs.existsSync(mp4.outputDir)).toBe(false);
    const trial = await exportSessionToMp4({ ...mp4, clipNumbers: [2] });
    expect(trial.exportedFiles.map((file) => file.clipNo)).toEqual([2]);
  });

  it("预检后到实际写入前丢失片尾时，不会静默交付缩短的成片", async () => {
    const { session, draft, mp4, outro } = exportFixture();
    savePlanSession(session);
    updateSessionClipRow({ sessionId, clipNo: 1, outroId: outro.id });
    const removeOutro = () => fs.rmSync(outro.filePath, { force: true });
    fs.writeFileSync(outro.filePath, "片尾");
    await expect(exportSessionToJianyingDraft(draft, removeOutro)).rejects.toThrow(/第 1 条.*tail\.mp4/);
    expect(fs.existsSync(path.join(draft.draftsRoot, session.draftName))).toBe(false);
    fs.writeFileSync(outro.filePath, "片尾");
    await expect(exportSessionToMp4(mp4, removeOutro)).rejects.toThrow(/第 1 条.*tail\.mp4/);
    expect(ffmpeg.runFfmpeg).not.toHaveBeenCalled();
  });

  it("旧会话丢失片尾记录后，改标题不会被误当作主动关闭片尾", async () => {
    const { session, mp4, outro } = exportFixture();
    session.inspection.outros = [];
    Object.assign(session.rows[0], {
      outroId: outro.id, outroFileName: outro.fileName, outroDurationSec: 3, totalDurationSec: 16.44,
    });
    savePlanSession(session);
    const updated = updateSessionClipRow({ sessionId, clipNo: 1, title: "重命名" });
    expect(updated.rows[0]).toMatchObject({ outroId: "tail", outroFileName: "tail.mp4", totalDurationSec: 16.44 });
    await expect(exportSessionToMp4(mp4)).rejects.toThrow(/第 1 条.*tail\.mp4/);
    updateSessionClipRow({ sessionId, clipNo: 1, outroId: null });
    expect((await exportSessionToMp4(mp4)).exportedFiles).toHaveLength(1);
  });

  it("关闭片尾可正常交付，混合时间线仅给指定条目附片尾", async () => {
    const { session, draft, mp4, outro } = exportFixture(2);
    savePlanSession(session);
    const result = await exportSessionToJianyingDraft(draft);
    expect(result.verify.ok).toBe(true);
    expect(result.totalMinutes).toBe(0.45);
    expect((await exportSessionToMp4(mp4)).exportedFiles).toHaveLength(2);
    fs.writeFileSync(outro.filePath, "片尾");
    updateSessionClipRow({ sessionId, clipNo: 2, outroId: outro.id });
    const mixed = await exportSessionToJianyingDraft(draft);
    expect(mixed.verify.ok).toBe(true);
    expect(mixed.totalMinutes).toBe(0.5);
    fs.unlinkSync(outro.filePath);
    updateSessionClipRow({ sessionId, clipNo: 2, outroId: null });
    expect((await exportSessionToJianyingDraft(draft)).totalMinutes).toBe(0.45);
  });

  it("底层直接渲染仍按实际素材计算缺失片尾后的质检时长", async () => {
    const { session, mp4, outro } = exportFixture();
    Object.assign(session.rows[0], { outroId: outro.id, outroDurationSec: 3, totalDurationSec: 16.44 });
    const result = await exportDirectMp4Clips({
      outputDir: mp4.outputDir, dramaTitle: session.dramaTitle, canvasWidth: 64, canvasHeight: 96, fps: 30,
      episodes: session.inspection.episodes, rows: session.rows, outros: [outro], hardenedOverlayPath: null,
    });
    expect(result.exportedFiles[0].qc?.expectedDurationSec).toBeCloseTo(13.44);
  });
});

describe("审计包与主交付", () => {
  it("两入口在写主产物前拒绝显式根目录、系统目录及链接，并采用安全的用户目录", async () => {
    const { session, draft, mp4 } = exportFixture();
    savePlanSession(session);
    const userDir = path.join(root, "audit");
    const link = path.join(root, "link");
    fs.mkdirSync(userDir);
    fs.symlinkSync(userDir, link, "junction");
    const drive = path.parse(root).root;
    const system = process.platform === "win32" ? path.join(drive, "Windows", "System32") : "/etc";
    const audit = vi.spyOn(receipts, "exportAuditOnce")
      .mockImplementation(async ({ targetDir }) => ({ bundleDir: targetDir, files: [] }));
    for (const auditOutputDir of [drive, system, link, path.join(link, "child")]) {
      const options = { includeAuditBundle: true, auditOutputDir };
      await expect(exportSessionToJianyingDraft({ ...draft, ...options })).rejects.toThrow(/根目录|系统目录|符号链接/);
      await expect(exportSessionToMp4({ ...mp4, ...options })).rejects.toThrow(/根目录|系统目录|符号链接/);
    }
    expect(audit).not.toHaveBeenCalled();
    expect(fs.existsSync(draft.draftsRoot)).toBe(false);
    expect(fs.existsSync(mp4.outputDir)).toBe(false);
    const options = { includeAuditBundle: true, auditOutputDir: userDir };
    expect((await exportSessionToJianyingDraft({ ...draft, ...options })).auditBundleDir).toBe(userDir);
    expect((await exportSessionToMp4({ ...mp4, ...options })).auditBundleDir).toBe(userDir);
  });

  it("审计包写入异常只告警，仍返回已落盘的草稿和 MP4", async () => {
    const { session, draft, mp4 } = exportFixture();
    savePlanSession(session);
    vi.spyOn(receipts, "exportAuditOnce").mockRejectedValue(new Error("审计包写入空间不足"));
    const writtenDraft = await exportSessionToJianyingDraft({ ...draft, includeAuditBundle: true });
    const writtenMp4 = await exportSessionToMp4({ ...mp4, includeAuditBundle: true });
    expect(writtenDraft).toMatchObject({ verify: { ok: true }, auditBundleDir: null, auditFiles: [] });
    expect(writtenMp4).toMatchObject({ qcSummary: { passed: 1 }, auditBundleDir: null, auditFiles: [] });
    expect(fs.existsSync(path.join(writtenDraft.draftPath, "draft_content.json"))).toBe(true);
    expect(fs.existsSync(writtenMp4.exportedFiles[0].filePath)).toBe(true);
    const warnings = readRecentDiagnosticLogs().filter((log) => log.scope === "export.audit_bundle_failed");
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).toMatchObject({ level: "warn", meta: { error: "审计包写入空间不足" } });
    }
    expect(warnings[0].message).toContain("草稿");
    expect(warnings[1].message).toContain("MP4");
  });
});

describe("批量扫描原片", () => {
  it("识别大小写 M4V，默认两集，显式允许单集，并记录不足原因", () => {
    const batch = path.join(root, "batch");
    for (const folder of ["剧集1", "剧集2", "空目录"]) {
      fs.mkdirSync(path.join(batch, folder), { recursive: true });
    }
    fs.writeFileSync(path.join(batch, "剧集1", "1.M4V"), "单集");
    fs.writeFileSync(path.join(batch, "剧集2", "1.m4v"), "第一集");
    fs.writeFileSync(path.join(batch, "剧集2", "2.mov"), "第二集");
    const found = scanSeriesBatchRoot(batch);
    expect(found).toMatchObject([{ dramaTitle: "剧集2", episodeCount: 2 }]);
    const skipped = readRecentDiagnosticLogs().filter((log) => log.scope === "series.scan_batch_skipped");
    expect(skipped).toHaveLength(2);
    expect(skipped).toContainEqual(expect.objectContaining({
      level: "info", message: expect.stringContaining("视频数量不足"),
      meta: expect.objectContaining({ folder: "剧集1", videoCount: 1, minEpisodes: 2 }),
    }));
    expect(scanSeriesBatchRoot(batch, { minEpisodes: 1 })).toMatchObject([
      { dramaTitle: "剧集1", episodeCount: 1 },
      { dramaTitle: "剧集2", episodeCount: 2 },
    ]);
  });

  it("不可读的子目录出现在诊断日志，其他目录继续扫描", () => {
    const batch = path.join(root, "batch");
    const blocked = path.join(batch, "不可读");
    const readable = path.join(batch, "可读");
    fs.mkdirSync(blocked, { recursive: true });
    fs.mkdirSync(readable);
    fs.writeFileSync(path.join(readable, "1.mp4"), "第一集");
    fs.writeFileSync(path.join(readable, "2.mkv"), "第二集");
    const readDir = fs.readdirSync;
    const directoryFs: { readdirSync: (dir: string, options: { withFileTypes: true }) => fs.Dirent[] } = fs;
    vi.spyOn(directoryFs, "readdirSync").mockImplementation((dir, options) => {
      if (dir === blocked) throw new Error("无法读取测试目录");
      return readDir(dir, options);
    });
    expect(scanSeriesBatchRoot(batch)).toMatchObject([{ dramaTitle: "可读" }]);
    expect(readRecentDiagnosticLogs()).toContainEqual(expect.objectContaining({
      level: "info", scope: "series.scan_batch_skipped", message: expect.stringContaining("目录不可读"),
      meta: expect.objectContaining({ folder: "不可读", error: "无法读取测试目录" }),
    }));
  });
});
