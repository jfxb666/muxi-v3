import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CutPlanSessionDto,
  CutRowDto,
  EpisodeItemDto,
  MashupClipDto,
  MashupPlanSessionDto,
  MashupSourceItemDto,
} from "../src/shared/duanju-ipc";
import type { EpisodeAudioIndex } from "../src/main/duanju/audio-envelope";
import {
  computeClipTrackingCode,
  computeHookGeneBoost,
  exportAnalyticsTemplateCsv,
  importAnalyticsPerformance,
  invalidateHookGeneCache,
  seedHookGenesFromLocalHistory,
} from "../src/main/duanju/analytics-flywheel";
import { auditAndRepairSeriesRows, summarizeBatchHealth } from "../src/main/duanju/clip-quality-oracle";
import { repairAllSeriesRowsHealth } from "../src/main/duanju/cut-series";
import {
  buildEndingPoolBySource,
  snapEndingToLastSpeechRun,
} from "../src/main/duanju/mashup-candidate-pools";
import { buildDedupRecipe } from "../src/main/duanju/mashup-policy";
import { repairAllMashupClipsHealth } from "../src/main/duanju/mashup-series";
import { exportPublishKit } from "../src/main/duanju/publish-kit";
import {
  closeAppStore,
  saveMashupSession,
  savePlanSession,
  setStoreDataDirForTests,
} from "../src/main/storage/app-store";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSource(id: string, overrides: Partial<MashupSourceItemDto> = {}): MashupSourceItemDto {
  return {
    id,
    fileName: `${id}.mp4`,
    filePath: `/virtual/${id}.mp4`,
    fileSizeBytes: 12_000_000,
    durationSec: 220,
    width: 1080,
    height: 1920,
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
    hookEndSec: 8,
    hookConfidence: 0.9,
    hasDistinctHook: true,
    hookText: "十六亿遗产现场宣读，全场傻眼！",
    ctaTrimStartSec: 220,
    ctaDetected: false,
    ctaText: "",
    bodyStartSec: 8,
    bodyEndSec: 215,
    usableBodySec: 207,
    isLongCompilation: false,
    relativeSpeedRatio: 1.0,
    ...overrides,
  };
}

function makeMashupClip(no: number, overrides: Partial<MashupClipDto> = {}): MashupClipDto {
  return {
    no,
    title: `测试混剪${no}`,
    orientation: "portrait",
    targetWidth: 1080,
    targetHeight: 1920,
    segments: [
      {
        role: "hook",
        sourceId: "src_1",
        filePath: "/virtual/src_1.mp4",
        fileName: "src_1.mp4",
        trimStartSec: 0,
        trimEndSec: 8,
        durationSec: 8,
        sourceWidth: 1080,
        sourceHeight: 1920,
        gainDb: 0,
      },
      {
        role: "body",
        sourceId: "src_1",
        filePath: "/virtual/src_1.mp4",
        fileName: "src_1.mp4",
        trimStartSec: 8,
        trimEndSec: 155,
        durationSec: 147,
        sourceWidth: 1080,
        sourceHeight: 1920,
        gainDb: 0,
      },
    ],
    hookSourceId: "src_1",
    bodySourceIds: ["src_1"],
    outroId: null,
    outroFileName: null,
    totalDurationSec: 155,
    hookDurationSec: 8,
    midSpliceCount: 0,
    dedupRecipe: buildDedupRecipe(no, "hook_swap", false),
    originality: { totalScore: 92, level: "high", breakdown: [], warnings: [] },
    audioCheckOk: true,
    audioNote: "ok",
    hookText: "你一个保姆女儿也配抢我十六亿遗产？",
    endText: "律师立刻宣读第二份遗嘱！",
    ...overrides,
  };
}

afterEach(() => {
  invalidateHookGeneCache();
  closeAppStore();
  setStoreDataDirForTests(null);
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("v2.1.0 Option B: Upstream Silence Snap, Data Flywheel Loop, PublishKit Guard & Batch Repair", () => {
  it("snaps trailing dead silence (7.8s) back to last speech run +0.28s directly inside buildEndingPoolBySource", () => {
    const audioEp: EpisodeAudioIndex = {
      episodeNum: 1,
      noiseFloorDb: -34,
      runs: [
        { episodeNum: 1, absStartSec: 120.0, absEndSec: 123.5, peakDb: -11 },
        { episodeNum: 1, absStartSec: 190.0, absEndSec: 207.2, peakDb: -11 }, // 7.8s dead air before bodyEndSec=215!
      ],
    };

    expect(snapEndingToLastSpeechRun(215.0, 33, 215.0, audioEp)).toBeCloseTo(207.48, 2);

    const src = makeSource("src_1", { bodyEndSec: 215.0 });
    const { endingsBySource } = buildEndingPoolBySource({
      activeSources: [src],
      screenwriter: null,
      subtitlesBySourceId: new Map([
        [
          "src_1",
          [
            {
              episodeNum: 1,
              localStartSec: 190.0,
              localEndSec: 213.8, // Whisper lagging timestamp
              absStartSec: 190.0,
              absEndSec: 213.8,
              text: "真相马上揭晓，你们全都别想逃！",
            },
          ],
        ],
      ]),
      audioBySourceId: new Map([["src_1", audioEp]]),
    });

    const endings = endingsBySource.get("src_1") ?? [];
    expect(endings.length).toBeGreaterThan(0);
    // Every generated ending must snap tightly to <= 207.6s (zero 7.8s dead tail!)
    expect(endings.every((e) => e.endSec <= 207.6)).toBe(true);
  });

  it("blocks blocked clips in exportPublishKit, embeds MX tracking codes, matches renamed Douyin CSV, seeds history, exports template, and boosts local hooks", async () => {
    const tmp = makeTempDir("muxi-flywheel-v21-");
    setStoreDataDirForTests(tmp);

    const src = makeSource("src_1");
    const blockedClip = makeMashupClip(1, {
      totalDurationSec: 70,
      durationCompliant: false,
      health: {
        status: "blocked",
        score: 60,
        checks: [{ gate: "duration_bounds", label: "时长红线", status: "blocked", message: "低于 120s" }],
        repairedCount: 0,
        blockedReasons: ["时长红线：低于 120s"],
        warnings: [],
        checkedAt: new Date().toISOString(),
      },
    });
    const cleanClip = makeMashupClip(1, {
      locked: true,
      health: {
        status: "pass",
        score: 100,
        checks: [{ gate: "duration_bounds", label: "时长红线", status: "pass", message: "155s" }],
        repairedCount: 0,
        blockedReasons: [],
        warnings: [],
        checkedAt: new Date().toISOString(),
      },
    });

    const baseSession: MashupPlanSessionDto = {
      sessionId: "msh_flywheel_01",
      workflowKind: "mashup",
      createdAt: new Date().toISOString(),
      dramaTitle: "豪门遗产大反转",
      sourcesDir: tmp,
      outrosDir: null,
      draftName: "豪门遗产大反转",
      depthMode: "hook_swap",
      orientationMode: "auto_group",
      targetClipCount: 1,
      minDurationSec: 120,
      maxDurationSec: 200,
      plannerUsed: "local_rules",
      sources: [src],
      splicePoints: [],
      outros: [],
      clips: [blockedClip],
      healthSummary: summarizeBatchHealth([blockedClip]),
      orientationGroups: [{ orientation: "portrait", count: 1 }],
      validation: {
        passed: false,
        clipCount: 1,
        uniqueCombos: 1,
        duplicateSourcesSkipped: 0,
        blackBarSourcesFixed: 0,
        ctaStrippedCount: 0,
        avgOriginalityScore: 92,
        audioPassCount: 1,
        violations: [],
        warnings: [],
      },
    };
    saveMashupSession(baseSession);

    // 1. PublishKit must refuse blocked sessions
    await expect(
      exportPublishKit({ sessionId: baseSession.sessionId, workflowKind: "mashup", outputDir: path.join(tmp, "kit1") }),
    ).rejects.toThrow(/成片体检官拦截导出/);

    // 2. Clean session exports PublishKit with MX tracking code
    const cleanSession: MashupPlanSessionDto = {
      ...baseSession,
      clips: [cleanClip],
      healthSummary: summarizeBatchHealth([cleanClip]),
    };
    saveMashupSession(cleanSession);

    const kit = await exportPublishKit({
      sessionId: cleanSession.sessionId,
      workflowKind: "mashup",
      outputDir: path.join(tmp, "kit2"),
    });
    const expectedCode = computeClipTrackingCode("豪门遗产大反转", cleanClip.hookText, 1);
    expect(kit.items[0].trackingCode).toBe(expectedCode);
    const csvContent = fs.readFileSync(kit.csvPath, "utf8");
    expect(csvContent).toContain("追踪码(回填勿删)");
    expect(csvContent).toContain(expectedCode);

    // 3. Export template CSV contains real tracking code & UTF-8 BOM
    const tpl = exportAnalyticsTemplateCsv(path.join(tmp, "tpl.csv"));
    expect(tpl.rowCount).toBe(1);
    expect(fs.readFileSync(tpl.filePath, "utf8")).toContain(expectedCode);

    // 4. Import Douyin CSV where operator completely renamed the video title, keeping ONLY tracking code -> 100% match!
    const renamedCsv = [
      "追踪码,视频名称,3秒留存率,完播率,点击率,播放量",
      `${expectedCode},今晚热榜完全改了新名字的爆款视频,64.2%,31.5%,7.9%,58万`,
      ",平淡无聊的普通开场,大家好今天天气真不错我们来聊天吧,14.0%,4.2%,0.9%,800",
    ].join("\n");
    const imported = importAnalyticsPerformance({ csvText: renamedCsv });
    expect(imported.matchedHooksCount).toBeGreaterThanOrEqual(1);
    expect(imported.topGenes.some((g) => g.hookText === cleanClip.hookText && g.score > 80)).toBe(true);

    // 5. Local rule boost rewards winner-like hooks and penalizes loser-like hooks
    const winBoost = computeHookGeneBoost("你一个保姆女儿也配抢我十六亿遗产？");
    const flatBoost = computeHookGeneBoost("大家好今天天气真不错我们来聊天吧");
    expect(winBoost).toBeGreaterThan(0.5);
    expect(flatBoost).toBeLessThanOrEqual(0);

    // 6. Cold-start seed extraction from local history works
    const seeded = seedHookGenesFromLocalHistory();
    expect(seeded.importedCount).toBeGreaterThanOrEqual(1);
  });

  it("repairs all blocked/repaired clips in one batch via repairAllSeriesRowsHealth and repairAllMashupClipsHealth", async () => {
    const tmp = makeTempDir("muxi-batch-repair-");
    setStoreDataDirForTests(tmp);

    // Mashup batch repair (2 blocked clips -> 0 blocked in 1 call)
    const src = makeSource("src_1");
    const makeBlockedMashup = (no: number, endSec: number) =>
      makeMashupClip(no, {
        segments: [
          {
            role: "hook",
            sourceId: "src_1",
            filePath: src.filePath,
            fileName: src.fileName,
            trimStartSec: 0,
            trimEndSec: 8,
            durationSec: 8,
            sourceWidth: 1080,
            sourceHeight: 1920,
            gainDb: 0,
          },
          {
            role: "body",
            sourceId: "src_1",
            filePath: src.filePath,
            fileName: src.fileName,
            trimStartSec: 8,
            trimEndSec: 78, // too short (<120s)
            durationSec: 70,
            sourceWidth: 1080,
            sourceHeight: 1920,
            gainDb: 0,
          },
        ],
        totalDurationSec: 78,
        durationCompliant: false,
        candidateEndings: [
          {
            sourceId: "src_1",
            endSec,
            text: `达标悬念尾_${no}`,
            score: 8.9,
            reason: "达标",
            resultingTotalSec: endSec,
          },
        ],
        health: {
          status: "blocked",
          score: 65,
          checks: [{ gate: "duration_bounds", label: "时长红线", status: "blocked", message: "过短" }],
          repairedCount: 0,
          blockedReasons: ["时长红线：过短"],
          warnings: [],
          checkedAt: new Date().toISOString(),
        },
      });

    const mSes: MashupPlanSessionDto = {
      sessionId: "msh_batch_rep",
      workflowKind: "mashup",
      createdAt: new Date().toISOString(),
      dramaTitle: "混剪批量修复测试",
      sourcesDir: tmp,
      outrosDir: null,
      draftName: "混剪批量修复测试",
      depthMode: "hook_swap",
      orientationMode: "auto_group",
      targetClipCount: 2,
      minDurationSec: 120,
      maxDurationSec: 200,
      plannerUsed: "local_rules",
      sources: [src],
      splicePoints: [],
      outros: [],
      clips: [makeBlockedMashup(1, 150), makeBlockedMashup(2, 168)],
      healthSummary: summarizeBatchHealth([makeBlockedMashup(1, 150), makeBlockedMashup(2, 168)]),
      orientationGroups: [{ orientation: "portrait", count: 2 }],
      validation: {
        passed: false,
        clipCount: 2,
        uniqueCombos: 2,
        duplicateSourcesSkipped: 0,
        blackBarSourcesFixed: 0,
        ctaStrippedCount: 0,
        avgOriginalityScore: 92,
        audioPassCount: 2,
        violations: [],
        warnings: [],
      },
    };
    saveMashupSession(mSes);

    const fixedMashup = await repairAllMashupClipsHealth(mSes.sessionId);
    expect(fixedMashup.healthSummary?.blockedCount).toBe(0);
    expect(fixedMashup.clips.every((c) => c.totalDurationSec >= 120)).toBe(true);

    // Series batch repair (2 blocked rows -> 0 blocked in 1 call)
    const eps: EpisodeItemDto[] = [
      {
        episodeNum: 1,
        fileName: "1.mp4",
        filePath: "/virtual/ep1.mp4",
        durationSec: 230,
        absStartSec: 0,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudio: true,
      },
    ];
    const mkRow = (no: number, startSec: number): CutRowDto => ({
      no,
      title: `短条${no}`,
      startAbsSec: startSec,
      endAbsSec: startSec + 50,
      bodyDurationSec: 50,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 50,
      startEpisodeNum: 1,
      startLocalSec: startSec,
      endEpisodeNum: 1,
      endLocalSec: startSec + 50,
      openText: `开头${no}`,
      endText: `短尾${no}`,
      startAnchorId: `s${no}`,
      endAnchorId: `e_bad_${no}`,
      postSpeechGapSec: 0.4,
      startLeadSec: 0.06,
      audioCheckOk: true,
      audioNote: "ok",
    });
    const audited = await auditAndRepairSeriesRows({
      rows: [mkRow(1, 5), mkRow(2, 12)],
      episodes: eps,
      audioIndex: [],
      minTotalSec: 120,
      maxTotalSec: 200,
      diffs: [],
      checkVisualTail: false,
    });
    expect(audited.summary.blockedCount).toBe(2);

    const sSes: CutPlanSessionDto = {
      sessionId: "ses_batch_rep",
      createdAt: new Date().toISOString(),
      dramaTitle: "短剧批量修复测试",
      episodesDir: tmp,
      templatePngPath: null,
      outrosDir: null,
      draftName: "短剧批量修复测试",
      clipCountTarget: 2,
      minDurationSec: 120,
      maxDurationSec: 200,
      plannerUsed: "local_rules",
      subtitleSource: "audio_only",
      inspection: {
        episodesDir: tmp,
        dramaTitle: "短剧批量修复测试",
        episodes: eps,
        totalDurationSec: 230,
        dominantWidth: 1080,
        dominantHeight: 1920,
        dominantFps: 30,
        missingEpisodes: [],
        resolutionWarnings: [],
        outrosDir: null,
        outros: [],
      },
      overlay: null,
      anchors: [
        {
          id: "e_ok_1",
          episodeNum: 1,
          absStartSec: 145,
          absEndSec: 149,
          postSilenceSec: 0.55,
          nextVoiceAbsSec: 150,
          text: "干净悬念尾一",
          hookScore: 7.5,
          cliffhangerScore: 9.3,
        },
        {
          id: "e_ok_2",
          episodeNum: 1,
          absStartSec: 165,
          absEndSec: 169,
          postSilenceSec: 0.55,
          nextVoiceAbsSec: 170,
          text: "干净悬念尾二",
          hookScore: 7.5,
          cliffhangerScore: 9.1,
        },
      ],
      rows: audited.rows,
      healthSummary: audited.summary,
      validation: {
        passed: false,
        clipCount: 2,
        minTotalSec: 50,
        maxTotalSec: 50,
        uniqueOpenings: 2,
        uniqueEndings: 2,
        maxOpeningReuse: 1,
        peakSecondCoverage: 2,
        audioPassCount: 2,
        violations: [],
        warnings: [],
      },
    };
    savePlanSession(sSes);

    const fixedSeries = await repairAllSeriesRowsHealth(sSes.sessionId);
    expect(fixedSeries.healthSummary?.blockedCount).toBe(0);
    expect(fixedSeries.rows[0].endAnchorId).not.toBe(fixedSeries.rows[1].endAnchorId);
  });
});
