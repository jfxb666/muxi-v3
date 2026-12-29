import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BackgroundJobDto,
  CutPlanSessionDto,
  MashupClipDto,
  MashupPlanSessionDto,
  MashupSourceItemDto,
} from "../src/shared/duanju-ipc";
import { batchExportCompletedSessions } from "../src/main/duanju/batch-session-exporter";
import { AsyncSemaphore } from "../src/main/duanju/job-manager";
import { writeMashupMultiTimelineJianyingDraft } from "../src/main/duanju/jianying-mashup-writer";
import { previewMashupClipAudio } from "../src/main/duanju/mashup-clip-mutations";
import { buildDedupRecipe } from "../src/main/duanju/mashup-policy";
import { formatMashupOutputFileName } from "../src/main/duanju/mashup-renderer";
import {
  exportMashupSessionToJianyingDraft,
  exportMashupSessionToMp4,
  formatLocalMmdd,
  rerunMashupAiReview,
} from "../src/main/duanju/mashup-series";
import { generateAndAttachMashupVoiceover } from "../src/main/duanju/tts-hook-synthesizer";
import * as bundledPaths from "../src/main/media/bundled-paths";
import { installRuntimeEnvironment } from "../src/main/media/env-bootstrap";
import { runFfmpeg } from "../src/main/media/ffmpeg";
import {
  closeAppStore,
  getAppSettings,
  listJobHistory,
  listPublishedFingerprints,
  loadMashupSession,
  recordPublishedFingerprints,
  saveAppSettings,
  saveMashupSession,
  savePlanSession,
  setStoreDataDirForTests,
  upsertJobHistory,
} from "../src/main/storage/app-store";

// M7: 仅替换深度分析与规划两个重入口，其余 planner 工具（validateMashupPlan / resolveEffectiveDurationBounds）保持真实实现
const mockHooks = vi.hoisted(() => ({
  analyzeOverride: null as null | ((options: Record<string, unknown>) => Promise<unknown>),
  planOverride: null as null | ((options: Record<string, unknown>) => Promise<unknown>),
}));

vi.mock("../src/main/duanju/mashup-analyzer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/duanju/mashup-analyzer")>();
  return {
    ...actual,
    analyzeMashupSourcesDeep: vi.fn((options: Record<string, unknown>) => {
      if (!mockHooks.analyzeOverride) throw new Error("analyze override not configured");
      return mockHooks.analyzeOverride(options);
    }),
  };
});

vi.mock("../src/main/duanju/mashup-planner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/duanju/mashup-planner")>();
  return {
    ...actual,
    planMashupClips: vi.fn((options: Record<string, unknown>) => {
      if (!mockHooks.planOverride) throw new Error("plan override not configured");
      return mockHooks.planOverride(options);
    }),
  };
});

// Minor #10: 捕获批量交付为短剧 MP4 计算出的 outputDir，验证短剧 draftName=".." 被净化且不越出 outputRoot
const seriesExportMock = vi.hoisted(() => ({
  calls: [] as Array<{ sessionId: string; outputDir: string }>,
}));

vi.mock("../src/main/duanju/cut-series", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/duanju/cut-series")>();
  return {
    ...actual,
    exportSessionToMp4: vi.fn(async (input: { sessionId: string; outputDir: string }) => {
      seriesExportMock.calls.push({ sessionId: input.sessionId, outputDir: input.outputDir });
      return {
        outputDir: input.outputDir,
        exportedFiles: [],
        qcSummary: { passed: 0, total: 0, failed: 0, warnings: [] },
      };
    }),
  };
});

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initDataDir(): string {
  const tmp = makeTempDir("muxi-v231-");
  const dataDir = path.join(tmp, "userdata");
  setStoreDataDirForTests(dataDir);
  return tmp;
}

afterEach(() => {
  mockHooks.analyzeOverride = null;
  mockHooks.planOverride = null;
  seriesExportMock.calls.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup races on Windows
    }
  }
});

describe("配音与交付持久化", () => {
  it("相同台词的并发合成只提交胜出的 WAV，版本冲突与合成失败不影响已提交音频", async () => {
    const tmp = initDataDir();
    const filePath = path.join(tmp, "source.mp4");
    const sessionId = "concurrent-voice";
    saveMashupSession(makeSession({
      sessionId, sourcesDir: tmp, sources: [makeSource("s", filePath)],
      clips: [makeClip({ no: 1, sourceId: "s", filePath })],
    }));
    const input = { sessionId, clipNo: 1, text: "测试旁白", expectedRevision: 0 };
    const paths: string[] = [];
    const synthesizeAudio = async ({ outputPath }: { outputPath: string }) => {
      paths.push(outputPath);
      fs.writeFileSync(outputPath, "take" + paths.length);
      if (paths.length === 3) throw new Error("合成失败");
      return { filePath: outputPath, durationSec: 1, engine: "windows_sapi" as const };
    };
    const first = generateAndAttachMashupVoiceover(input, { synthesizeAudio });
    const second = generateAndAttachMashupVoiceover(input, { synthesizeAudio });
    const [published] = await Promise.all([first, expect(second).rejects.toThrow("版本冲突")]);
    await expect(generateAndAttachMashupVoiceover({ ...input, expectedRevision: 1 }, { synthesizeAudio }))
      .rejects.toThrow("合成失败");
    expect(new Set(paths).size).toBe(3);
    expect(paths.every((file) => !fs.existsSync(file))).toBe(true);
    expect(loadMashupSession(sessionId)?.clips[0].voiceoverFilePath).toBe(published.filePath);
    expect(fs.readFileSync(published.filePath, "utf8")).toBe("take1");
    expect(fs.readdirSync(path.dirname(published.filePath))).toEqual([path.basename(published.filePath)]);
  });

  it.each(["export_mp4", "mashup_mp4"] as const)("%s 终态更新保留上次成片，显式新结果优先", (kind) => {
    const tmp = initDataDir();
    const job: BackgroundJobDto = {
      jobId: "job", kind, status: "completed", dramaTitle: "测试", episodesDir: tmp,
      stage: "mp4", percent: 100, message: "完成", createdAt: new Date().toISOString(), elapsedMs: 42,
    };
    const mp4Result = { outputDir: tmp, exportedFiles: [{ clipNo: 1, filePath: path.join(tmp, "1.mp4"), durationSec: 1 }] };
    upsertJobHistory({ ...job, mp4Result });
    upsertJobHistory({ ...job, message: "已交付", elapsedMs: 53 });
    expect(listJobHistory()[0]).toMatchObject({ message: "已交付", elapsedMs: 53, mp4Result });
    upsertJobHistory({ ...job, mp4Result: { ...mp4Result, exportedFiles: [] } });
    expect(listJobHistory()[0].mp4Result?.exportedFiles).toEqual([]);
  });
});

function mockRuntime(tmp: string) {
  vi.spyOn(bundledPaths, "resolveUserRuntimeDir").mockReturnValue(tmp);
  vi.spyOn(bundledPaths, "resolveFfmpegPath").mockReturnValue(path.join(tmp, "ffmpeg.exe"));
  vi.spyOn(bundledPaths, "resolveFfprobePath").mockReturnValue(path.join(tmp, "ffprobe.exe"));
  vi.spyOn(bundledPaths, "checkBinaryExecutable").mockReturnValue(false);
  vi.spyOn(bundledPaths, "resolveWinOcrScriptPath").mockReturnValue(null);
  vi.spyOn(bundledPaths, "resolveWhisperPaths").mockReturnValue(null);
  vi.spyOn(bundledPaths, "detectJianyingExecutablePath").mockReturnValue(null);
  vi.spyOn(bundledPaths, "detectJianyingDraftsRoot").mockReturnValue(path.join(tmp, "drafts"));
  return vi.spyOn(globalThis, "fetch");
}

describe("媒体引擎安装", () => {
  it("相同安装请求单飞，拒绝跨域与降级重定向，校验失败不解压且释放安装锁", async () => {
    const tmp = initDataDir();
    const fetchMock = mockRuntime(tmp);
    const digest = crypto.createHash("sha256").update("archive").digest("hex");
    const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
    fetchMock.mockResolvedValueOnce(redirect("https://github.com.example.org/bad"))
      .mockResolvedValueOnce(redirect("http://github.com/bad"));
    const first = installRuntimeEnvironment({ components: ["ffmpeg"] });
    expect(installRuntimeEnvironment({ components: ["ffmpeg"] })).toBe(first);
    expect((await first).failed[0].error).toContain("不受信任");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([, init]) => init?.redirect === "manual")).toBe(true);

    fetchMock.mockResolvedValueOnce(new Response(digest))
      .mockResolvedValueOnce(new Response("corrupt"))
      .mockResolvedValueOnce(new Response(digest + "  ffmpeg-master-latest-win64-gpl.zip"))
      .mockResolvedValueOnce(new Response("corrupt"));
    const failed = await installRuntimeEnvironment({ components: ["ffmpeg"] });
    expect(failed.failed[0].error).toContain("SHA-256");
    expect(fs.readdirSync(path.join(tmp, "ffmpeg"))).toEqual([]);

    fetchMock.mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response(digest + "  ffmpeg-master-latest-win64-gpl.zip"))
      .mockResolvedValueOnce(redirect("https://release-assets.githubusercontent.com/archive"))
      .mockResolvedValueOnce(new Response("archive"));
    const verified = await installRuntimeEnvironment({
      components: ["ffmpeg"],
      onProgress(event) {
        if (event.stage === "extracting") throw new Error("已校验，测试停止解压");
      },
    });
    expect(verified.failed[0].error).toBe("已校验，测试停止解压");
    expect(fetchMock.mock.calls[8][0]).toContain("ffmpeg-master-latest-win64-gpl.zip");
  });

  it("输出流打开失败时捕获错误并清理下载，不产生未处理的 error 事件", async () => {
    const tmp = initDataDir();
    const part = path.join(tmp, "ffmpeg", "ffmpeg-download.zip.part");
    fs.mkdirSync(part, { recursive: true });
    const digest = crypto.createHash("sha256").update("archive").digest("hex");
    mockRuntime(tmp).mockResolvedValueOnce(new Response(digest))
      .mockResolvedValueOnce(new Response("archive"))
      .mockResolvedValueOnce(new Response(digest + " *ffmpeg-master-latest-win64-gpl.zip"))
      .mockResolvedValueOnce(new Response("archive"));
    const result = await installRuntimeEnvironment({ components: ["ffmpeg"] });
    expect(result.failed[0].error).toMatch(/EISDIR|EPERM|EACCES/);
    expect(fs.statSync(part).isDirectory()).toBe(true);
  });
});

function makeSource(
  id: string,
  filePath: string,
  durationSec = 300,
  overrides: Partial<MashupSourceItemDto> = {},
): MashupSourceItemDto {
  return {
    id,
    fileName: path.basename(filePath),
    filePath,
    fileSizeBytes: 12_000_000,
    durationSec,
    width: 360,
    height: 640,
    fps: 30,
    bitrateKbps: 3200,
    hasAudio: true,
    loudnessLufs: -13.0,
    truePeakDb: -1.0,
    isDuplicateOfId: null,
    activeCrop: null,
    effectiveOrientation: "portrait",
    qualityScore: 90,
    qualityTier: "high",
    hookEndSec: 0,
    hookConfidence: 0,
    hasDistinctHook: false,
    hookText: "",
    ctaTrimStartSec: durationSec,
    ctaDetected: false,
    ctaText: "",
    bodyStartSec: 0,
    bodyEndSec: durationSec,
    usableBodySec: durationSec,
    isLongCompilation: false,
    relativeSpeedRatio: 1.0,
    ...overrides,
  };
}

function makeClip(options: {
  no: number;
  sourceId: string;
  filePath: string;
  hookDur?: number;
  bodyDur?: number;
  bodyStart?: number;
  hookText?: string;
  endText?: string;
  recipe?: MashupClipDto["dedupRecipe"];
  overrides?: Partial<MashupClipDto>;
}): MashupClipDto {
  const hookDur = options.hookDur ?? 5;
  const bodyDur = options.bodyDur ?? 55;
  const bodyStart = options.bodyStart ?? hookDur + 0.2;
  const speed = options.recipe?.speedRatio ?? 1.0;
  const totalRaw = hookDur + bodyDur;
  const totalDurationSec = Math.round((totalRaw / speed) * 100) / 100;
  const fileName = path.basename(options.filePath);
  const clip: MashupClipDto = {
    no: options.no,
    title: `测试混剪${options.no}`,
    orientation: "portrait",
    targetWidth: 360,
    targetHeight: 640,
    segments: [
      {
        role: "hook",
        sourceId: options.sourceId,
        filePath: options.filePath,
        fileName,
        trimStartSec: 0,
        trimEndSec: hookDur,
        durationSec: hookDur,
        sourceWidth: 360,
        sourceHeight: 640,
        gainDb: 0,
      },
      {
        role: "body",
        sourceId: options.sourceId,
        filePath: options.filePath,
        fileName,
        trimStartSec: bodyStart,
        trimEndSec: bodyStart + bodyDur,
        durationSec: bodyDur,
        sourceWidth: 360,
        sourceHeight: 640,
        gainDb: 0,
      },
    ],
    hookSourceId: options.sourceId,
    bodySourceIds: [options.sourceId],
    outroId: null,
    outroFileName: null,
    totalDurationSec,
    hookDurationSec: hookDur,
    midSpliceCount: 0,
    dedupRecipe: options.recipe ?? buildDedupRecipe(options.no, "hook_swap", false),
    originality: { totalScore: 92, level: "high", breakdown: [], warnings: [] },
    audioCheckOk: true,
    audioNote: "ok",
    hookText: options.hookText ?? `前贴钩子台词${options.no}`,
    endText: options.endText ?? `悬念结尾台词${options.no}`,
    ...options.overrides,
  };
  return clip;
}

function makeSession(options: {
  sessionId: string;
  sourcesDir: string;
  sources: MashupSourceItemDto[];
  clips: MashupClipDto[];
  overrides?: Partial<MashupPlanSessionDto>;
}): MashupPlanSessionDto {
  return {
    sessionId: options.sessionId,
    workflowKind: "mashup",
    createdAt: new Date().toISOString(),
    dramaTitle: "混剪测试剧",
    sourcesDir: options.sourcesDir,
    outrosDir: null,
    draftName: "混剪测试草稿",
    depthMode: "hook_swap",
    orientationMode: "auto_group",
    durationMode: "strict_range",
    targetClipCount: options.clips.length,
    minDurationSec: 0.5,
    maxDurationSec: 260,
    softMaxOverrunSec: 20,
    plannerUsed: "local_rules",
    sources: options.sources,
    splicePoints: [],
    outros: [],
    clips: options.clips,
    orientationGroups: [{ orientation: "portrait", count: options.clips.length }],
    validation: {
      passed: true,
      clipCount: options.clips.length,
      uniqueCombos: options.clips.length,
      uniqueEndings: options.clips.length,
      durationViolations: 0,
      duplicateSourcesSkipped: 0,
      blackBarSourcesFixed: 0,
      ctaStrippedCount: 0,
      avgOriginalityScore: 92,
      audioPassCount: options.clips.length,
      violations: [],
      warnings: [],
    },
    revision: 0,
    ...options.overrides,
  };
}

async function makeTinyMp4(filePath: string, durationSec = 1.2, size = "360x640"): Promise<void> {
  await runFfmpeg([
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${size}:rate=30:duration=${durationSec}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:sample_rate=44100:duration=${durationSec}`,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "64k",
    "-shortest",
    filePath,
  ]);
}

async function makeTinyWav(filePath: string, durationSec: number, frequency = 330): Promise<void> {
  await runFfmpeg([
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${frequency}:sample_rate=44100:duration=${durationSec}`,
    "-c:a",
    "pcm_s16le",
    filePath,
  ]);
}

function readErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

describe("v2.4.1 混剪草稿幂等导出", () => {
  it("并发重试只写出一份，混剪修改或剪映加密后备份原稿并重新自检", async () => {
    const tmp = initDataDir();
    const filePath = path.join(tmp, "src.mp4");
    const source = makeSource("src", filePath);
    const session = makeSession({
      sessionId: "retry-mashup",
      sourcesDir: tmp,
      sources: [source],
      clips: [makeClip({ no: 1, sourceId: source.id, filePath })],
    });
    saveMashupSession(session);
    const input = { sessionId: session.sessionId, draftsRoot: path.join(tmp, "drafts"), includeAuditBundle: false };
    const [first, retry] = await Promise.all([
      exportMashupSessionToJianyingDraft(input),
      exportMashupSessionToJianyingDraft(input),
    ]);
    expect(retry.reused).toBe(true);
    expect(fs.readdirSync(input.draftsRoot)).toEqual([first.draftName]);

    session.clips[0].title = "修订选点";
    session.revision = 1;
    saveMashupSession(session);
    const edited = await exportMashupSessionToJianyingDraft(input);
    expect(edited.backedUpEncryptedPath).toContain("_bak_");
    const file = "draft_content.json";
    const encrypted = Buffer.from([0xa7, 0x9a, 0x36]);
    fs.writeFileSync(path.join(edited.draftPath, file), encrypted);
    const rebuilt = await exportMashupSessionToJianyingDraft(input);
    expect(rebuilt.verify.ok).toBe(true);
    expect(fs.readFileSync(path.join(rebuilt.backedUpEncryptedPath!, file))).toEqual(encrypted);
    expect(fs.readFileSync(path.join(rebuilt.draftPath, file), "utf8")).toMatch(/^\{/);
  });
});

describe("v2.3.1 Phase 1A — 混剪导出红线 / 防覆盖 / 指纹 / 试听音速 / 存储并发加固", () => {
  it("[I9] target_exact 时长越界混剪会话在剪映草稿、MP4 与批量交付入口全部被后端红线拦截", async () => {
    const tmp = initDataDir();
    const srcFile = path.join(tmp, "src_a.mp4");
    const src = makeSource("src_a", srcFile, 300);
    // target_exact: 60 ± 5，softMax +20 → 合法上限 85s；这里 150s 明确越界
    const clip = makeClip({
      no: 1,
      sourceId: "src_a",
      filePath: srcFile,
      hookDur: 5,
      bodyDur: 145,
      bodyStart: 10,
    });
    const session = makeSession({
      sessionId: "msh_i9_target_exact",
      sourcesDir: tmp,
      sources: [src],
      clips: [clip],
      overrides: {
        durationMode: "target_exact",
        targetDurationSec: 60,
        durationToleranceSec: 5,
        softMaxOverrunSec: 20,
        minDurationSec: 20,
        maxDurationSec: 120,
      },
    });
    saveMashupSession(session);

    const draftsRoot = path.join(tmp, "drafts");
    const jyErr = await exportMashupSessionToJianyingDraft({
      sessionId: session.sessionId,
      draftsRoot,
      includeAuditBundle: false,
    }).catch((e) => e);
    expect(readErr(jyErr)).toContain("混剪导出被业务红线拦截");
    expect(readErr(jyErr)).toContain("时长");
    expect(readErr(jyErr)).toContain("超出上限");

    const mp4Err = await exportMashupSessionToMp4({
      sessionId: session.sessionId,
      outputDir: path.join(tmp, "mp4-out"),
      includeAuditBundle: false,
    }).catch((e) => e);
    expect(readErr(mp4Err)).toContain("混剪导出被业务红线拦截");
    expect(readErr(mp4Err)).toContain("时长");
    expect(fs.existsSync(draftsRoot)).toBe(false);

    // 批量交付同样在失败明细中清晰记录红线原因，绝不静默跳过/放行
    const batchRes = await batchExportCompletedSessions({
      target: "jianying",
      draftsRoot,
      includeAuditBundle: false,
      items: [{ sessionId: session.sessionId, workflowKind: "mashup" }],
    });
    expect(batchRes.failedCount).toBe(1);
    expect(batchRes.results[0].ok).toBe(false);
    expect(batchRes.results[0].error ?? "").toContain("混剪导出被业务红线拦截");
    expect(batchRes.results[0].error ?? "").toContain("时长");
    const md = fs.readFileSync(batchRes.summaryReportPath, "utf8");
    expect(md).toContain("❌ 失败");
    expect(md).toContain("混剪导出被业务红线拦截");
  }, 30_000);

  it("[I-3] 80 字长模板 + 65 字长剧名截断后仍保留唯一序号，不截掉 -{no} 且不产生 .mp4.mp4", () => {
    const tmp = makeTempDir("muxi-v231-i3-");
    const longTemplate = `${"超长混剪命名模板".repeat(8)}长模板-{drama}-{no}`;
    expect(longTemplate.length).toBe(80); // 80 字长模板（>72 截断预算）
    const longTitle = "蔓".repeat(65);
    expect(longTitle.length).toBe(65);

    const clip1 = makeClip({ no: 1, sourceId: "src_a", filePath: path.join(tmp, "src_a.mp4") });
    const clip2 = makeClip({ no: 2, sourceId: "src_a", filePath: path.join(tmp, "src_a.mp4") });

    const name1 = formatMashupOutputFileName(longTemplate, longTitle, clip1);
    const name2 = formatMashupOutputFileName(longTemplate, longTitle, clip2);
    expect(name1).not.toBe(name2);
    expect(name1.endsWith("-1.mp4")).toBe(true);
    expect(name2.endsWith("-2.mp4")).toBe(true);
    for (const name of [name1, name2]) {
      expect(name.endsWith(".mp4")).toBe(true);
      expect(name).not.toContain(".mp4.mp4");
      expect(name.split(".mp4").length - 1).toBe(1);
      const stem = name.slice(0, -4);
      expect(stem.length).toBeLessThanOrEqual(72);
      expect(stem.length).toBe(72); // 主体前缀 70 字符 + "-N" 序号段
    }

    // {no2} 长模板同样不得被截掉补零序号
    const longNo2Template = `${"长模板".repeat(30)}-{drama}-{no2}`;
    expect(formatMashupOutputFileName(longNo2Template, longTitle, clip2).endsWith("-02.mp4")).toBe(true);

    // 模板自带 .mp4 时只保留一个扩展名；纯空白模板回退默认模板
    expect(formatMashupOutputFileName("成片-{drama}-{no}.mp4", "剧名", clip1)).toBe("成片-剧名-1.mp4");
    expect(formatMashupOutputFileName("   ", longTitle, clip1)).toMatch(/-1\.mp4$/);
  });

  it("[I7] 命名模板缺少 {no}/{no2} 时 formatMashupOutputFileName 与设置保存均自动追加 -{no}", () => {
    const tmp = makeTempDir("muxi-v231-i7-");
    setStoreDataDirForTests(path.join(tmp, "userdata"));
    const clip = makeClip({ no: 7, sourceId: "src_a", filePath: path.join(tmp, "src_a.mp4") });

    const noPlaceholder = formatMashupOutputFileName("成片-{drama}", "豪门剧", clip);
    expect(noPlaceholder).toBe("成片-豪门剧-7.mp4");
    const noPlaceholder2 = formatMashupOutputFileName("成片-{drama}-{title}", "豪门剧", clip);
    expect(noPlaceholder2).toBe("成片-豪门剧-测试混剪7-7.mp4");
    expect(formatMashupOutputFileName("成片-{drama}-{no2}", "豪门剧", clip)).toBe("成片-豪门剧-07.mp4");
    expect(formatMashupOutputFileName("成片-{drama}-{no}", "豪门剧", clip)).toBe("成片-豪门剧-7.mp4");

    saveAppSettings({
      mashupNamingTemplate: "我的混剪-{drama}",
      fileNamingTemplate: "我的短剧-{drama}-{title}",
    });
    const settings = getAppSettings();
    expect(settings.mashupNamingTemplate).toBe("我的混剪-{drama}-{no}");
    expect(settings.fileNamingTemplate).toBe("我的短剧-{drama}-{title}-{no}");

    // 已带序号占位符 / 留空回退默认值的既有行为保持兼容
    saveAppSettings({
      mashupNamingTemplate: "已有-{no2}",
      fileNamingTemplate: "已有-{no}",
    });
    expect(getAppSettings().mashupNamingTemplate).toBe("已有-{no2}");
    expect(getAppSettings().fileNamingTemplate).toBe("已有-{no}");
    saveAppSettings({ mashupNamingTemplate: "", fileNamingTemplate: "   " });
    expect(getAppSettings().mashupNamingTemplate).toBe("{drama}-{MMDD}-原创-达-{no}");
    expect(getAppSettings().fileNamingTemplate).toBe("{MMDD}-{drama}-{no}-{title}");
  });

  it("[I8] 混剪批量 MP4 第 2 条因缺失源文件失败时，第 1 条已落盘成片的发布指纹已入库且报错列出成功清单", async () => {
    const tmp = initDataDir();
    const goodFile = path.join(tmp, "src_good.mp4");
    await makeTinyMp4(goodFile, 1.2);

    const missingFile = path.join(tmp, "missing", "src_missing.mp4");
    const srcGood = makeSource("src_good", goodFile, 2);
    const srcMissing = makeSource("src_missing", missingFile, 2);

    const clip1 = makeClip({
      no: 1,
      sourceId: "src_good",
      filePath: goodFile,
      hookDur: 0.4,
      bodyDur: 0.6,
      bodyStart: 0.5,
      hookText: "前贴钩子甲",
      endText: "悬念结尾甲",
    });
    const clip2 = makeClip({
      no: 2,
      sourceId: "src_missing",
      filePath: missingFile,
      hookDur: 0.4,
      bodyDur: 0.6,
      bodyStart: 0.5,
      hookText: "前贴钩子乙",
      endText: "悬念结尾乙",
    });
    const session = makeSession({
      sessionId: "msh_i8_batch_mp4_fingerprint",
      sourcesDir: tmp,
      sources: [srcGood, srcMissing],
      clips: [clip1, clip2],
      overrides: { minDurationSec: 0.5, maxDurationSec: 10 },
    });
    saveMashupSession(session);

    const outDir = path.join(tmp, "mp4-out");
    const err = await exportMashupSessionToMp4({
      sessionId: session.sessionId,
      outputDir: outDir,
      includeAuditBundle: false,
    }).catch((e) => e);
    const msg = readErr(err);
    expect(msg).toContain("找不到混剪源视频");
    expect(msg).toContain("已成功落盘 1 条");
    expect(msg).toContain("第 1 条");

    const outFiles = fs.readdirSync(outDir).filter((f) => f.endsWith(".mp4"));
    expect(outFiles.length).toBe(1);

    const fps = listPublishedFingerprints(session.dramaTitle).filter((fp) => fp.workflowKind === "mashup");
    expect(fps.length).toBe(1);
    expect(fps[0].hookSig).toBe(`src_good:${clip1.hookText.slice(0, 24)}`);
    expect(fps[0].endSig).toBe(`src_good:${clip1.endText.slice(0, 24)}`);

    // Re-open the database and resume after repairing the missing second input.
    const firstPath = path.join(outDir, outFiles[0]);
    const firstMtime = fs.statSync(firstPath).mtimeMs;
    closeAppStore();
    fs.mkdirSync(path.dirname(missingFile));
    fs.copyFileSync(goodFile, missingFile);
    const resumed = await exportMashupSessionToMp4({
      sessionId: session.sessionId, outputDir: outDir, includeAuditBundle: false,
    });
    expect(resumed.exportedFiles).toHaveLength(2);
    expect(resumed.exportedFiles[0]).toMatchObject({ filePath: firstPath, reused: true });
    expect(fs.statSync(firstPath).mtimeMs).toBe(firstMtime);
    expect(listPublishedFingerprints(session.dramaTitle)).toHaveLength(2);
    expect(fs.readdirSync(outDir)).toHaveLength(2);
  }, 60_000);

  it("[M1/M2] 混剪剪映草稿遇到损坏/过短 BGM 安全跳过，合法 20ms 尾段 BGM 不被丢弃", async () => {
    const tmp = initDataDir();
    const fakeSrc = path.join(tmp, "src_a.mp4");
    fs.writeFileSync(fakeSrc, "dummy");
    const draftClip = (bgmFilePath: string): MashupClipDto => {
      const clip = makeClip({
        no: 1,
        sourceId: "src_a",
        filePath: fakeSrc,
        hookDur: 0.52,
        bodyDur: 0.5,
        bodyStart: 1,
        recipe: { ...buildDedupRecipe(1, "hook_swap", false), speedRatio: 1.0 },
      });
      clip.bgmFilePath = bgmFilePath;
      clip.bgmVolumeDb = -16;
      return clip;
    };

    // 1) 损坏 BGM（非媒体文本文件）：probeMedia 抛错 → 跳过 BGM 轨，绝不兜底成整条成片时长
    const corruptBgm = path.join(tmp, "corrupt_bgm.mp3");
    fs.writeFileSync(corruptBgm, "this is not audio at all");
    const corruptRes = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot: path.join(tmp, "drafts-corrupt"),
      draftName: "v231_corrupt_bgm",
      clips: [draftClip(corruptBgm)],
    });
    expect(corruptRes.verify.ok).toBe(true);
    const corruptJson = JSON.parse(
      fs.readFileSync(path.join(corruptRes.draftPath, "draft_content.json"), "utf8"),
    ) as {
      tracks?: Array<{ name?: string; type?: string; segments?: Array<{ source_timerange?: { duration?: number } }> }>;
      materials?: { audios?: Array<{ duration?: number }> };
    };
    expect(corruptJson.tracks?.some((t) => t.name === "BGMTrack")).toBe(false);
    expect(corruptJson.materials?.audios ?? []).toHaveLength(0);

    // 2) 极短 BGM（<0.5s）：同样跳过，不写出非法超长 source_timerange
    const tinyBgm = path.join(tmp, "tiny_bgm.wav");
    await makeTinyWav(tinyBgm, 0.2, 220);
    const tinyRes = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot: path.join(tmp, "drafts-tiny"),
      draftName: "v231_tiny_bgm",
      clips: [draftClip(tinyBgm)],
    });
    expect(tinyRes.verify.ok).toBe(true);
    const tinyJson = JSON.parse(
      fs.readFileSync(path.join(tinyRes.draftPath, "draft_content.json"), "utf8"),
    ) as { tracks?: Array<{ name?: string }>; materials?: { audios?: unknown[] } };
    expect(tinyJson.tracks?.some((t) => t.name === "BGMTrack")).toBe(false);
    expect(tinyJson.materials?.audios ?? []).toHaveLength(0);

    // 3) 合法 1.0s BGM 铺在 1.02s 成片上：尾段 20ms 必须保留（旧 50ms 门槛会丢掉）
    const validBgm = path.join(tmp, "valid_bgm.wav");
    await makeTinyWav(validBgm, 1.0, 220);
    const tailRes = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot: path.join(tmp, "drafts-tail"),
      draftName: "v231_tail_20ms",
      clips: [draftClip(validBgm)],
    });
    expect(tailRes.verify.ok).toBe(true);
    const tailJson = JSON.parse(
      fs.readFileSync(path.join(tailRes.draftPath, "draft_content.json"), "utf8"),
    ) as {
      tracks?: Array<{
        name?: string;
        type?: string;
        segments?: Array<{
          source_timerange?: { duration?: number; start?: number };
          target_timerange?: { duration?: number; start?: number };
        }>;
      }>;
      materials?: { audios?: Array<{ duration?: number }> };
    };
    const bgmTrack = tailJson.tracks?.find((t) => t.name === "BGMTrack");
    expect(bgmTrack).toBeDefined();
    expect(tailJson.materials?.audios?.[0]?.duration).toBe(1_000_000);
    const segs = bgmTrack?.segments ?? [];
    expect(segs.length).toBe(2);
    expect(segs[0].target_timerange?.start).toBe(0);
    expect(segs[0].target_timerange?.duration).toBe(1_000_000);
    expect(segs[1].target_timerange?.start).toBe(1_000_000);
    expect(segs[1].target_timerange?.duration).toBe(20_000);
    expect(segs[1].source_timerange?.duration).toBe(20_000);
    // 任何 BGM 片段的 source_timerange 都不得超过 BGM 素材真实时长（杜绝超长非法区间）
    for (const s of segs) {
      expect(s.source_timerange?.duration ?? 0).toBeLessThanOrEqual(1_000_000);
    }
  }, 40_000);

  it("[M4] 本地日期标签 helper 在本地凌晨返回本地 MMDD 而非 UTC 前一天", () => {
    // 模拟 UTC+8 凌晨 00:30（UTC 仍为前一天 16:30）
    const fakeUtcPreviousDay = {
      getMonth: () => 0,
      getDate: () => 1,
      toISOString: () => "2025-12-31T16:30:00.000Z",
    } as unknown as Date;
    expect(formatLocalMmdd(fakeUtcPreviousDay)).toBe("0101");
    expect(fakeUtcPreviousDay.toISOString().slice(5, 10).replace("-", "")).toBe("1231");

    const localEarlyMorning = new Date(2026, 0, 1, 0, 30, 0);
    expect(formatLocalMmdd(localEarlyMorning)).toBe("0101");
    expect(formatLocalMmdd(new Date(2026, 11, 31, 23, 59, 0))).toBe("1231");
    expect(formatLocalMmdd()).toMatch(/^\d{4}$/);
  });

  it("[M5] 跨切点试听缺失源抛可读错误；speedRatio=1.15 + userVolumeGainDb=2 生成可播 WAV 且时长按倍速折算", async () => {
    const tmp = initDataDir();
    const wavA = path.join(tmp, "hook.wav");
    const wavB = path.join(tmp, "body.wav");
    await makeTinyWav(wavA, 1.0, 330);
    await makeTinyWav(wavB, 1.0, 520);

    const clip = makeClip({
      no: 1,
      sourceId: "wav_src",
      filePath: wavA,
      hookDur: 1.0,
      bodyDur: 1.0,
      bodyStart: 0,
      recipe: { ...buildDedupRecipe(1, "hook_swap", false), speedRatio: 1.15 },
      overrides: { userVolumeGainDb: 2 },
    });
    clip.segments[1].filePath = wavB;
    clip.segments[1].fileName = path.basename(wavB);
    const src = makeSource("wav_src", wavA, 5);
    const session = makeSession({
      sessionId: "msh_m5_preview_audio",
      sourcesDir: tmp,
      sources: [src],
      clips: [clip],
    });
    saveMashupSession(session);

    const preview = await previewMashupClipAudio({
      sessionId: session.sessionId,
      clipNo: 1,
      part: "hook_splice",
    });
    expect(preview.audioDataUrl.startsWith("data:audio/wav;base64,")).toBe(true);
    const wavBuf = Buffer.from(preview.audioDataUrl.split(",")[1], "base64");
    expect(wavBuf.length).toBeGreaterThan(1000);
    expect(wavBuf.subarray(0, 4).toString("ascii")).toBe("RIFF");
    const dataIdx = wavBuf.indexOf(Buffer.from("data"));
    expect(dataIdx).toBeGreaterThan(0);
    // ffmpeg 管道输出 WAV 的 data chunk size 为流式占位 0xFFFFFFFF，按实际载荷字节计算真实时长
    const actualWavDurationSec = (wavBuf.length - (dataIdx + 8)) / (16000 * 2);
    const expectedDurationSec = 2.0 / 1.15;
    expect(preview.durationSec).toBeCloseTo(expectedDurationSec, 2);
    expect(Math.abs(actualWavDurationSec - expectedDurationSec)).toBeLessThan(0.08);
    expect(preview.durationSec).toBeLessThan(2.0); // 确认已按 1.15x 折算而非原时长

    // 缺失源文件：抛出中文可读报错，绝不原样冒出 ffmpeg stderr
    clip.segments[1].filePath = path.join(tmp, "missing_body.wav");
    saveMashupSession(session);
    const err = await previewMashupClipAudio({
      sessionId: session.sessionId,
      clipNo: 1,
      part: "hook_splice",
    }).catch((e) => e);
    expect(readErr(err)).toContain("找不到混剪试听源文件");
    expect(readErr(err)).not.toMatch(/ffmpeg|No such file/i);
  }, 40_000);

  it("[M7] rerunMashupAiReview 降级本地规则后清理旧 aiTelemetry，并遵循 runtime.mediaPool/aiPool 与 signal", async () => {
    const tmp = initDataDir();
    const srcFile = path.join(tmp, "src_a.mp4");
    const src = makeSource("src_a", srcFile, 200);
    const existingClip = makeClip({
      no: 1,
      sourceId: "src_a",
      filePath: srcFile,
      hookDur: 5,
      bodyDur: 55,
      bodyStart: 10,
      overrides: { locked: true, openThumbDataUrl: "data:image/png;base64,AA==" },
    });
    const oldTelemetry = {
      calls: 3,
      succeeded: 3,
      failed: 0,
      successRatePct: 100,
      jsonRepairedCount: 0,
      finishLengthCount: 0,
      fallbackCount: 0,
      promptTokens: 1200,
      completionTokens: 300,
      totalTokens: 1500,
      avgLatencyMs: 800,
      degradedReasons: [],
    };
    const session = makeSession({
      sessionId: "msh_m7_rerun_telemetry",
      sourcesDir: tmp,
      sources: [src],
      clips: [existingClip],
      overrides: { aiTelemetry: oldTelemetry },
    });
    saveMashupSession(session);

    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | undefined> = [];
    mockHooks.analyzeOverride = async (options) => {
      seenSignals.push(options.signal as AbortSignal | undefined);
      return {
        inspection: {
          sourcesDir: tmp,
          dramaTitle: session.dramaTitle,
          totalFiles: 1,
          duplicateCount: 0,
          portraitCount: 1,
          landscapeCount: 0,
          blackBarCount: 0,
          totalDurationSec: 200,
          sources: [src],
          outrosDir: null,
          outros: [],
        },
        sources: [src],
        splicePoints: [],
        audioIndex: [],
        audioBySourceId: new Map(),
        subtitlesBySourceId: new Map(),
        energyVecsBySourceId: new Map(),
        analysisFingerprint: "mashup_dual_m7",
        analysisSourceEpisodeMap: { src_a: 1 },
        cacheHits: { audio: true, subtitles: true },
      };
    };
    mockHooks.planOverride = async (options) => {
      seenSignals.push(options.signal as AbortSignal | undefined);
      return {
        clips: [{ ...existingClip, locked: true, openThumbDataUrl: "data:image/png;base64,AA==" }],
        detectedDramaTitle: null,
        plannerUsed: "local_rules",
        aiModelUsed: null,
        aiSummary: "本地规则降级",
        aiDegradedReason: "未配置云端 AI 密钥，已自动降级本地规则",
        directorReport: null,
        diffs: [],
        warnings: [],
        validation: session.validation,
        healthSummary: session.healthSummary,
        orientationGroups: session.orientationGroups,
        audioGateRounds: 1,
        avoidedPublishedCount: 0,
      };
    };

    const mediaPool = new AsyncSemaphore(1);
    const aiPool = new AsyncSemaphore(1);
    const mediaRunSpy = vi.spyOn(mediaPool, "run");
    const aiRunSpy = vi.spyOn(aiPool, "run");

    const updated = await rerunMashupAiReview(
      { sessionId: session.sessionId, aiQualityMode: "fast_rules" },
      undefined,
      { mediaPool, aiPool, signal: controller.signal },
    );

    expect(mediaRunSpy).toHaveBeenCalledTimes(1);
    expect(aiRunSpy).toHaveBeenCalledTimes(1);
    expect(seenSignals).toEqual([controller.signal, controller.signal]);
    expect(updated.plannerUsed).toBe("local_rules");
    expect(updated.aiDegradedReason).toContain("降级");
    expect(updated.aiTelemetry).toBeUndefined();
    expect("aiTelemetry" in updated).toBe(false);

    const reloaded = loadMashupSession(session.sessionId);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.aiTelemetry).toBeUndefined();
    expect(reloaded && "aiTelemetry" in reloaded).toBe(false);
    expect(reloaded?.runLedgerSummary?.aiTelemetry).toBeUndefined();
  });

  it("[M8] 发布指纹默认查询支持 250+ 条；超长剧名前 48 字相同不碰撞；短剧名 key 与旧版一致", () => {
    const tmp = makeTempDir("muxi-v231-m8-");
    setStoreDataDirForTests(path.join(tmp, "userdata"));

    const bullTitle = "高产混剪大剧";
    const pairs = Array.from({ length: 250 }, (_, i) => ({
      hookSig: `src_${i}:钩子${i}`,
      endSig: `end_${i}:结尾${i}`,
    }));
    expect(recordPublishedFingerprints(bullTitle, "mashup", pairs)).toBe(250);
    const bullList = listPublishedFingerprints(bullTitle);
    expect(bullList).toHaveLength(250);

    // 两部超长剧名前 48 字符完全相同
    const longBase = "超长剧名碰撞测试".repeat(8); // 64 字符
    expect(longBase.length).toBeGreaterThan(48);
    const titleA = `${longBase}第一季`;
    const titleB = `${longBase}第二季`;
    expect(titleA.slice(0, 48)).toBe(titleB.slice(0, 48));

    recordPublishedFingerprints(titleA, "mashup", [{ hookSig: "A:hook", endSig: "A:end" }]);
    recordPublishedFingerprints(titleB, "mashup", [{ hookSig: "B:hook", endSig: "B:end" }]);
    const listA = listPublishedFingerprints(titleA);
    const listB = listPublishedFingerprints(titleB);
    expect(listA).toHaveLength(1);
    expect(listB).toHaveLength(1);
    expect(listA[0].hookSig).toBe("A:hook");
    expect(listB[0].hookSig).toBe("B:hook");
    expect(listA[0].dramaKey).not.toBe(listB[0].dramaKey);
    // 前 40 字符 + "_" + 7 位 SHA-1 短哈希
    expect(listA[0].dramaKey.startsWith(longBase.slice(0, 40))).toBe(true);
    expect(listA[0].dramaKey).toMatch(/_[0-9a-f]{7}$/);
    expect(listB[0].dramaKey).toMatch(/_[0-9a-f]{7}$/);

    // 短剧名保持旧版归一化结果完全不变
    recordPublishedFingerprints("《林凤英的救赎》", "mashup", [
      { hookSig: "src_1:大孙子这笔账", endSig: "src_5:发光的小方块" },
    ]);
    const shortList = listPublishedFingerprints("林凤英的救赎");
    expect(shortList).toHaveLength(1);
    expect(shortList[0].dramaKey).toBe("林凤英的救赎");
  });

  it("[Minor #10] 短剧 draftName='..' 时批量交付子目录使用净化名，绝不写出到 outputRoot 之外", async () => {
    const tmp = initDataDir();
    const batchRoot = path.join(tmp, "batch-root");
    const outputRoot = path.join(batchRoot, "deliveries");
    fs.mkdirSync(batchRoot, { recursive: true });

    const seriesSession = {
      sessionId: "ser_dotdot_traversal",
      createdAt: new Date().toISOString(),
      dramaTitle: "短剧越界防护测试",
      episodesDir: path.join(tmp, "episodes"),
      templatePngPath: null,
      outrosDir: null,
      draftName: "..",
      clipCountTarget: 0,
      minDurationSec: 30,
      maxDurationSec: 120,
      plannerUsed: "local_rules",
      subtitleSource: "audio_only",
      inspection: {
        episodesDir: path.join(tmp, "episodes"),
        totalEpisodes: 0,
        episodes: [],
        outros: [],
        outrosDir: null,
        dominantWidth: 1080,
        dominantHeight: 1920,
        dominantFps: 30,
      },
      overlay: null,
      anchors: [],
      rows: [],
      validation: {
        passed: true,
        audioPassCount: 0,
        violations: [],
        warnings: [],
      },
    } as unknown as CutPlanSessionDto;
    savePlanSession(seriesSession);

    const res = await batchExportCompletedSessions({
      target: "mp4",
      outputDir: outputRoot,
      includeAuditBundle: false,
      items: [{ sessionId: seriesSession.sessionId, workflowKind: "series" }],
    });
    expect(res.totalCount).toBe(1);
    expect(res.results[0].ok).toBe(true);

    const call = seriesExportMock.calls.find((c) => c.sessionId === seriesSession.sessionId);
    expect(call).toBeDefined();
    const resolvedRoot = path.resolve(outputRoot);
    const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
    const resolvedOutDir = path.resolve(call!.outputDir);
    expect(resolvedOutDir.startsWith(rootPrefix)).toBe(true);
    // ".." 被净化为空后回退 sessionId，绝不会解析成 outputRoot 的父目录
    expect(path.basename(resolvedOutDir)).toBe(seriesSession.sessionId);
    expect(resolvedOutDir).not.toBe(path.dirname(resolvedRoot));
    expect(resolvedOutDir).not.toBe(path.resolve(batchRoot));
  });

  it("[M9] 同一秒连续两次批量交付汇总表生成两个独立文件，互不覆盖", async () => {
    const tmp = initDataDir();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 0, 2, 3, 4, 5));
    const outDir = path.join(tmp, "batch-mp4-out");

    const first = await batchExportCompletedSessions({ target: "mp4", outputDir: outDir, items: [] });
    const second = await batchExportCompletedSessions({ target: "mp4", outputDir: outDir, items: [] });

    expect(first.summaryReportPath).not.toBe(second.summaryReportPath);
    expect(path.basename(first.summaryReportPath)).toBe("批量交付总汇总表-0102-030405.md");
    expect(path.basename(second.summaryReportPath)).toBe("批量交付总汇总表-0102-030405-2.md");
    expect(fs.existsSync(first.summaryReportPath)).toBe(true);
    expect(fs.existsSync(second.summaryReportPath)).toBe(true);

    // 第三次同样递增到 -3，历史文件内容不被覆盖
    fs.writeFileSync(first.summaryReportPath, "FIRST-SNAPSHOT", "utf8");
    const third = await batchExportCompletedSessions({ target: "mp4", outputDir: outDir, items: [] });
    expect(path.basename(third.summaryReportPath)).toBe("批量交付总汇总表-0102-030405-3.md");
    expect(fs.readFileSync(first.summaryReportPath, "utf8")).toBe("FIRST-SNAPSHOT");
  });
});
