import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MashupClipDto, MashupPlanSessionDto, MashupSourceItemDto } from "../../src/shared/duanju-ipc";
import * as analyzer from "../../src/main/duanju/mashup-analyzer";
import * as receipts from "../../src/main/duanju/export-receipt";
import {
  classifyMashupClipAudio,
  isMashupClipAudioVerified,
  validateMashupPlan,
} from "../../src/main/duanju/mashup-planner";
import { buildDedupRecipe } from "../../src/main/duanju/mashup-policy";
import * as renderer from "../../src/main/duanju/mashup-renderer";
import { auditMashupClipsOnRawPcm } from "../../src/main/duanju/mashup-seam-gate";
import {
  assertSafeMashupAuditOutputDir,
  exportMashupAuditBundle,
  exportMashupSessionToJianyingDraft,
  exportMashupSessionToMp4,
  rerunMashupAiReview,
  updateMashupClip,
  updateMashupSourceBoundary,
  writeMashupAuditBundle,
} from "../../src/main/duanju/mashup-series";
import { loadRunLedger } from "../../src/main/duanju/run-ledger";
import * as ffmpeg from "../../src/main/media/ffmpeg";
import { loadMashupSession, saveMashupSession, setStoreDataDirForTests } from "../../src/main/storage/app-store";
import { readRecentDiagnosticLogs } from "../../src/main/storage/diagnostic-log";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-wave3-mashup-"));
  setStoreDataDirForTests(path.join(tmp, "data"));
});

afterEach(() => {
  vi.restoreAllMocks();
  setStoreDataDirForTests(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

function makeClip(no = 1): MashupClipDto {
  const sourceId = `src_${no}`;
  const fileName = `${sourceId}.mp4`;
  const media = {
    sourceId, fileName, filePath: path.join(tmp, fileName),
    sourceWidth: 360, sourceHeight: 640, gainDb: 0,
  };
  return {
    no, title: `混剪${no}`, orientation: "portrait", targetWidth: 360, targetHeight: 640,
    segments: [
      { ...media, role: "hook", trimStartSec: 0, trimEndSec: 5, durationSec: 5 },
      { ...media, role: "body", trimStartSec: 5, trimEndSec: 150, durationSec: 145 },
    ],
    hookSourceId: sourceId, bodySourceIds: [sourceId],
    outroId: null, outroFileName: null,
    totalDurationSec: 150, hookDurationSec: 5, midSpliceCount: 0,
    dedupRecipe: { ...buildDedupRecipe(no, "hook_swap", false), speedRatio: 1 },
    originality: { totalScore: 90, level: "high", breakdown: [], warnings: [] },
    audioCheckOk: true, audioCheckStatus: "pass", audioNote: `复核记录${no}`,
    hookText: `开场${no}`, endText: `结局${no}`,
  };
}

function makeSession(clips = [makeClip()]): MashupPlanSessionDto {
  const sources: MashupSourceItemDto[] = clips.map(({ segments: [seg] }) => ({
    id: seg.sourceId, fileName: seg.fileName, filePath: seg.filePath, fileSizeBytes: 1000,
    durationSec: 300, width: 360, height: 640, fps: 30, bitrateKbps: 3200, hasAudio: true,
    loudnessLufs: -13, truePeakDb: -1, isDuplicateOfId: null, activeCrop: null,
    effectiveOrientation: "portrait", qualityScore: 90, qualityTier: "high",
    hookEndSec: 5, hookConfidence: 1, hasDistinctHook: true, hookText: "开场",
    ctaTrimStartSec: 300, ctaDetected: false, ctaText: "",
    bodyStartSec: 5, bodyEndSec: 300, usableBodySec: 295,
    isLongCompilation: false, relativeSpeedRatio: 1,
  }));
  return {
    sessionId: "wave3-mashup", workflowKind: "mashup", createdAt: new Date().toISOString(),
    draftName: "混剪草稿", dramaTitle: "混剪样片", sourcesDir: tmp, outrosDir: null,
    depthMode: "hook_swap", orientationMode: "auto_group", plannerUsed: "local_rules",
    targetClipCount: clips.length, minDurationSec: 120, maxDurationSec: 240,
    sources, splicePoints: [], outros: [], clips, revision: 0,
    orientationGroups: [{ orientation: "portrait", count: clips.length }],
    validation: validateMashupPlan(clips, sources),
  };
}

// 只替代媒体分析结果，锁定原条目后走离线规划、运行账本和 SQLite 事务。
function reviewLocked(session: MashupPlanSessionDto, outros = session.outros) {
  for (const clip of session.clips) clip.openThumbDataUrl = "已有缩略图";
  saveMashupSession(session);
  const { sessionId, sources, sourcesDir, dramaTitle, outrosDir } = session;
  vi.spyOn(analyzer, "analyzeMashupSourcesDeep").mockResolvedValue({
    inspection: {
      sourcesDir, dramaTitle, sources, outrosDir, outros,
      totalFiles: sources.length, portraitCount: sources.length, landscapeCount: 0,
      duplicateCount: 0, blackBarCount: 0, totalDurationSec: 300 * sources.length,
    },
    sources, splicePoints: [], audioIndex: [], audioBySourceId: new Map(),
    subtitlesBySourceId: new Map(), cacheHits: { audio: true, subtitles: true },
    analysisFingerprint: "wave3", analysisSourceEpisodeMap: {},
  });
  return rerunMashupAiReview({
    sessionId, aiQualityMode: "fast_rules", expectedRevision: session.revision,
    lockedClipNos: session.clips.map((clip) => clip.no),
  });
}

const audioCases = [
  { status: "pass", ok: true, verdict: "pass", tsv: "OK" },
  { status: "failed", ok: false, verdict: "failed", tsv: "FAIL" },
  { status: "unverified", ok: false, verdict: "unverified", tsv: "UNVERIFIED" },
  { status: undefined, ok: true, verdict: "legacy", tsv: "LEGACY_UNVERIFIED" },
  { status: "pass", ok: false, verdict: "failed", tsv: "FAIL" },
  { status: undefined, ok: false, verdict: "legacy", tsv: "LEGACY_UNVERIFIED" },
  { status: "failed", ok: true, verdict: "failed", tsv: "FAIL" },
  { status: "unverified", ok: true, verdict: "unverified", tsv: "UNVERIFIED" },
] as const;

function mixedAudioSession() {
  return makeSession(audioCases.map(({ status, ok }, i) => ({
    ...makeClip(i + 1), audioCheckStatus: status, audioCheckOk: ok,
  })));
}

describe("混剪音频复核", () => {
  it.each(audioCases)("状态 $status 且布尔值 $ok 时判为 $verdict", ({ status, ok, verdict }) => {
    const clip = { audioCheckStatus: status, audioCheckOk: ok };
    expect(classifyMashupClipAudio(clip)).toBe(verdict);
    expect(isMashupClipAudioVerified(clip)).toBe(verdict === "pass");
  });

  it("重审账本只给明确通过的记录打勾，余下七条均计入待复核", async () => {
    const session = await reviewLocked(mixedAudioSession());
    const ledger = loadRunLedger(session.sessionId);
    expect(session.validation.audioPassCount).toBe(1);
    expect(session.validation.warnings.filter((line) => line.includes("音频复核提醒"))).toHaveLength(7);
    expect(session.runLedgerSummary?.audioGateViolationsLeft).toBe(7);
    expect(ledger?.coverageAudit.audioGateViolationsLeft).toBe(7);
    expect(ledger?.markdownReport).toContain("PCM 复核通过 **1/8**");
    for (const { no, audioNote } of session.clips) {
      expect(ledger?.markdownReport).toContain(`**音频复核**：${no === 1 ? "✓" : "⚠"} ${audioNote}`);
    }
  });

  it("审计 TSV 的 audio_ok 区分实测通过、失败、未验证和历史未复检", () => {
    const session = mixedAudioSession();
    saveMashupSession(session);
    const bundle = exportMashupAuditBundle({ sessionId: session.sessionId, targetDir: path.join(tmp, "audit") });
    const tsv = bundle.files.find((file) => file.endsWith("-plan.tsv"))!;
    const [header, ...rows] = fs.readFileSync(tsv, "utf8").trimEnd().split("\n");
    const audioCol = header.split("\t").indexOf("audio_ok");
    expect(rows.map((row) => row.split("\t")[audioCol])).toEqual(audioCases.map(({ tsv }) => tsv));
  });

  it.each([
    { action: "手动换尾", locked: false },
    { action: "修改源边界", locked: false },
    { action: "手动换尾", locked: true },
    { action: "修改源边界", locked: true },
  ])("$action 后撤销历史通过记录（锁定=$locked）", async ({ action, locked }) => {
    const session = makeSession();
    session.clips[0].locked = locked;
    delete session.clips[0].audioCheckStatus;
    saveMashupSession(session);
    const { sessionId } = session;
    const edited = action === "手动换尾"
      ? await updateMashupClip({ sessionId, clipNo: 1, customEndSec: 145 })
      : await updateMashupSourceBoundary({ sessionId, sourceId: "src_1", ctaTrimStartSec: 145 });
    expect(edited.clips[0].segments[1].trimEndSec).toBe(145);
    expect(loadMashupSession(sessionId)?.clips[0]).toMatchObject({
      audioCheckStatus: "unverified", audioCheckOk: false,
    });
  });

  it("PCM 截短时撤销旧通过，提示请求帧、总帧数及复检方法", async () => {
    const clip = makeClip();
    fs.writeFileSync(clip.segments[1].filePath, "截短样本");
    vi.spyOn(ffmpeg, "decodeMono16kPcm").mockResolvedValue(new Int16Array(320 * 50));
    const { clips } = await auditMashupClipsOnRawPcm({
      clips: [clip], audioBySourceId: new Map(), subtitlesBySourceId: new Map(),
      hardMinSec: 120, softUpperSec: 260,
    });
    expect(clips[0]).toMatchObject({
      audioCheckOk: false,
      audioCheckStatus: "unverified",
      audioNote: "PCM 复核请求帧 110 超出可解码范围（总帧 50），尾点超出可解码范围，请检查原片后复检",
    });
  });
});

describe("混剪重审的单片尾路径", () => {
  function outro(id: string) {
    const fileName = `${id}.mp4`;
    return { id, fileName, filePath: path.join(tmp, fileName), durationSec: 2, width: 360, height: 640 };
  }

  it.each([0, 1, 2])("由单片尾改为 %i 个后，返回值与重新打开的会话都只保留有效路径", async (count) => {
    const old = outro("old");
    const session = { ...makeSession(), enableOutro: true, outros: [old], outroFilePath: old.filePath };
    const next = [outro("first"), outro("second")].slice(0, count);
    const reviewed = await reviewLocked(session, next);
    const reopened = loadMashupSession(session.sessionId);
    for (const result of [reviewed, reopened]) {
      expect(result).toMatchObject({ revision: 1, outros: next });
      if (count === 1) expect(result).toHaveProperty("outroFilePath", next[0].filePath);
      else expect(result).not.toHaveProperty("outroFilePath");
    }
  });
});

function prepareExport() {
  const session = makeSession();
  saveMashupSession(session);
  const options = { sessionId: session.sessionId, includeAuditBundle: true };
  return {
    session,
    draft: { ...options, draftsRoot: path.join(tmp, "drafts") },
    mp4: { ...options, outputDir: path.join(tmp, "videos") },
  };
}

function simulateMp4Render(onRender?: () => void) {
  vi.spyOn(renderer, "exportMashupMp4Clips").mockImplementation(async ({ outputDir }) => {
    fs.mkdirSync(outputDir, { recursive: true });
    const filePath = path.join(outputDir, "clip.mp4");
    fs.writeFileSync(filePath, "模拟渲染成片");
    onRender?.();
    return {
      outputDir, exportedFiles: [{ clipNo: 1, filePath, durationSec: 150 }],
      qcSummary: { total: 1, passed: 1, warned: 0, failed: 0 },
    };
  });
}

describe("混剪审计目录", () => {
  function linkToUserDir() {
    const userDir = path.join(tmp, "user-dir");
    const link = path.join(tmp, "linked-dir");
    fs.mkdirSync(userDir);
    fs.symlinkSync(userDir, link, "junction");
    return { userDir, link };
  }

  it("独立补导拒绝链接及其未创建的子目录，不向链接目标写文件", () => {
    const session = makeSession();
    saveMashupSession(session);
    const { userDir, link } = linkToUserDir();
    for (const targetDir of [link, path.join(link, "nested")]) {
      expect(() => exportMashupAuditBundle({ sessionId: session.sessionId, targetDir })).toThrow(/符号链接/);
    }
    expect(fs.readdirSync(userDir)).toEqual([]);
  });

  it("独立补导在创建目录前拒绝空目录、盘符根及系统目录", () => {
    const { session } = prepareExport();
    const root = path.parse(tmp).root;
    const system = process.platform === "win32" ? path.join(root, "Windows", "System32") : "/etc";
    const mkdir = vi.spyOn(fs, "mkdirSync").mockImplementation(() => { throw new Error("禁止实际写入"); });
    for (const targetDir of ["  ", root, system]) {
      expect(() => exportMashupAuditBundle({ sessionId: session.sessionId, targetDir }))
        .toThrow(/不能为空|根目录|系统目录/);
    }
    expect(mkdir).not.toHaveBeenCalled();
  });

  it("默认审计包须是输出目录的子目录，拒绝目录本身、上级、同名前缀和跨盘路径", () => {
    const outputDir = path.join(tmp, "videos");
    const invalid = [outputDir, tmp, path.join(tmp, "videos-copy"), path.join(outputDir, "..hidden")];
    if (process.platform === "win32") {
      invalid.push(path.parse(tmp).root.toUpperCase().startsWith("D:") ? "C:\\audit" : "D:\\audit");
    }
    for (const target of invalid) {
      expect(() => assertSafeMashupAuditOutputDir(target, outputDir)).toThrow(/越界/);
    }
    const child = path.join(outputDir, "audit");
    expect(assertSafeMashupAuditOutputDir(child, outputDir)).toBe(child);
  });

  it.each(["草稿", "MP4"])("显式选择非法审计目录时，在写入%s前拦截", async (kind) => {
    const { draft, mp4 } = prepareExport();
    const { link } = linkToUserDir();
    const render = vi.spyOn(renderer, "exportMashupMp4Clips")
      .mockResolvedValue({ outputDir: mp4.outputDir, exportedFiles: [] });
    const audit = vi.spyOn(receipts, "exportAuditOnce")
      .mockImplementation(async ({ targetDir }) => ({ bundleDir: targetDir, files: [] }));
    for (const auditOutputDir of [link, path.join(link, "child"), path.parse(tmp).root]) {
      const delivery = kind === "草稿"
        ? exportMashupSessionToJianyingDraft({ ...draft, auditOutputDir })
        : exportMashupSessionToMp4({ ...mp4, auditOutputDir });
      await expect(delivery).rejects.toThrow(/根目录|符号链接/);
      expect(fs.existsSync(draft.draftsRoot)).toBe(false);
      expect(render).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    }
  });

  it("MP4 写到 Windows 盘符根或 POSIX 根时，允许默认审计子目录", async () => {
    const { session, mp4 } = prepareExport();
    // 在本机平台上走真实路径逻辑，根目录只参与路径计算，两个写入出口都隔离。
    const outputDir = path.parse(tmp).root;
    vi.spyOn(renderer, "exportMashupMp4Clips").mockResolvedValue({ outputDir, exportedFiles: [] });
    vi.spyOn(receipts, "exportAuditOnce")
      .mockImplementation(async ({ targetDir }) => ({ bundleDir: targetDir, files: [] }));
    const result = await exportMashupSessionToMp4({ ...mp4, outputDir });
    expect(result.auditBundleDir).toBe(path.join(outputDir, `${session.draftName}-交付审计包`));
  });

  it("草稿和 MP4 都将审计包写到显式选定的独立目录", async () => {
    const { draft, mp4 } = prepareExport();
    simulateMp4Render();
    const selected = path.join(tmp, "audit");
    const writtenDraft = await exportMashupSessionToJianyingDraft({ ...draft, auditOutputDir: selected });
    const writtenMp4 = await exportMashupSessionToMp4({ ...mp4, auditOutputDir: selected });
    for (const result of [writtenDraft, writtenMp4]) {
      expect(result.auditBundleDir).toBe(selected);
      expect(result.auditFiles).toHaveLength(3);
      for (const file of result.auditFiles!) {
        expect(path.dirname(file)).toBe(selected);
        expect(fs.statSync(file).isFile()).toBe(true);
      }
    }
  });

  it("重导旧会话时不复用按布尔值错误标绿的旧版审计包", async () => {
    const { session, mp4 } = prepareExport();
    delete session.clips[0].audioCheckStatus;
    saveMashupSession(session);
    const targetDir = path.join(tmp, "audit");
    const tsv = path.join(targetDir, `${session.draftName}-plan.tsv`);
    // 用旧格式内容生成有效回执，模拟升级前同一会话在同一目录已导出过。
    await receipts.exportAuditOnce({
      session, targetDir, draftName: session.draftName,
      write: () => {
        const bundle = writeMashupAuditBundle(session, targetDir);
        fs.writeFileSync(tsv, fs.readFileSync(tsv, "utf8").replace("LEGACY_UNVERIFIED", "OK"));
        return bundle;
      },
    });
    expect(fs.readFileSync(tsv, "utf8")).toMatch(/\tOK$/);
    simulateMp4Render();
    const delivered = await exportMashupSessionToMp4({ ...mp4, auditOutputDir: targetDir });
    expect(delivered.auditFiles).toContain(tsv);
    expect(fs.readFileSync(tsv, "utf8")).toMatch(/\tLEGACY_UNVERIFIED$/);
  });

  it("审计写入失败保留主交付结果、记录真实错误，并可单独补导", async () => {
    const { session, draft, mp4 } = prepareExport();
    simulateMp4Render();
    vi.spyOn(receipts, "exportAuditOnce")
      .mockRejectedValueOnce(new Error("审计包写入空间不足"))
      .mockRejectedValueOnce("审计包目录不可写");
    const writtenDraft = await exportMashupSessionToJianyingDraft(draft);
    const writtenMp4 = await exportMashupSessionToMp4(mp4);
    expect(writtenDraft).toMatchObject({ verify: { ok: true }, auditBundleDir: null, auditFiles: [] });
    expect(writtenMp4).toMatchObject({ qcSummary: { passed: 1 }, auditBundleDir: null, auditFiles: [] });
    expect(fs.existsSync(path.join(writtenDraft.draftPath, "draft_content.json"))).toBe(true);
    expect(fs.existsSync(writtenMp4.exportedFiles[0].filePath)).toBe(true);
    const logs = readRecentDiagnosticLogs().filter((entry) => entry.scope === "export.audit_bundle_failed");
    expect(logs).toMatchObject([
      { level: "warn", message: expect.stringContaining("草稿"), meta: { error: "审计包写入空间不足" } },
      { level: "warn", message: expect.stringContaining("MP4"), meta: { error: "审计包目录不可写" } },
    ]);
    const retry = exportMashupAuditBundle({ sessionId: session.sessionId, targetDir: path.join(tmp, "补导") });
    expect(fs.existsSync(retry.zipPath)).toBe(true);
  });

  it("渲染期间审计路径改为目录链接时，保留 MP4 并停止写包", async () => {
    const { mp4 } = prepareExport();
    const auditOutputDir = path.join(tmp, "audit");
    const target = path.join(tmp, "other");
    fs.mkdirSync(target);
    simulateMp4Render(() => fs.symlinkSync(target, auditOutputDir, "junction"));
    const result = await exportMashupSessionToMp4({ ...mp4, auditOutputDir });
    expect(fs.existsSync(result.exportedFiles[0].filePath)).toBe(true);
    expect(fs.readdirSync(target)).toEqual([]);
    expect(result.auditBundleDir).toBeNull();
    expect(readRecentDiagnosticLogs()).toContainEqual(expect.objectContaining({
      level: "warn", meta: expect.objectContaining({ error: expect.stringContaining("符号链接") }),
    }));
  });
});

describe("混剪同名草稿备份", () => {
  it.each([
    { kind: "明文", previous: Buffer.from(JSON.stringify({ name: "旧时间线" })) },
    { kind: "受保护", previous: Buffer.from([0x80, 0x01, 0x02]) },
  ])("重建$kind旧稿返回真实备份，原样重试只复用且不再报告备份", async ({ previous }) => {
    const { draft, session } = prepareExport();
    const input = { ...draft, includeAuditBundle: false };
    const oldDir = path.join(input.draftsRoot, session.draftName);
    const content = "draft_content.json";
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, content), previous);

    const rebuilt = await exportMashupSessionToJianyingDraft(input);
    expect(rebuilt.verify.ok).toBe(true);
    expect(rebuilt.reused).not.toBe(true);
    expect(rebuilt.backedUpEncryptedPath).toContain(`${session.draftName}_bak_`);
    expect(fs.readFileSync(path.join(rebuilt.backedUpEncryptedPath!, content))).toEqual(previous);
    expect(fs.readFileSync(path.join(rebuilt.draftPath, content), "utf8")).toMatch(/^\{/);

    const reused = await exportMashupSessionToJianyingDraft(input);
    expect(reused).toMatchObject({ reused: true, draftPath: rebuilt.draftPath, backedUpEncryptedPath: null });
    expect(fs.readdirSync(input.draftsRoot).filter((name) => name.includes("_bak_")))
      .toEqual([path.basename(rebuilt.backedUpEncryptedPath!)]);
  });
});
