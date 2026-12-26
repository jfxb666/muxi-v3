import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CutMutationDiffDto,
  CutPlanSessionDto,
  CutRowDto,
  EpisodeItemDto,
  MashupClipDto,
  MashupMidSplicePointDto,
  MashupPlanSessionDto,
  MashupSourceItemDto,
} from "../src/shared/duanju-ipc";
import type { EpisodeAudioIndex } from "../src/main/duanju/audio-envelope";
import {
  assertNoBlockedClipsForExport,
  auditAndRepairMashupClips,
  auditAndRepairSeriesRows,
  detectTailBlackOrFreeze,
  summarizeBatchHealth,
} from "../src/main/duanju/clip-quality-oracle";
import { buildDedupRecipe, MASHUP_POLICY } from "../src/main/duanju/mashup-policy";
import {
  exportMashupSessionToJianyingDraft,
  repairMashupClipHealth,
  updateMashupClip,
  updateMashupSourceBoundary,
} from "../src/main/duanju/mashup-series";
import {
  deleteSessionClipRow,
  exportSessionToJianyingDraft,
  repairSeriesRowHealth,
  updateSessionClipRow,
} from "../src/main/duanju/cut-series";
import type { SubtitleLine } from "../src/main/duanju/subtitle-extractor";
import { resolveFfmpegPath } from "../src/main/media/bundled-paths";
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

function makeSyntheticWave(lenSteps: number, phaseShiftSec = 0, uncorrelated = false): Float32Array {
  const vec = new Float32Array(lenSteps);
  for (let i = 0; i < lenSteps; i++) {
    const t = i / 10 + phaseShiftSec;
    if (uncorrelated) {
      vec[i] = 0.05 + 0.12 * Math.abs(Math.sin(t * 7.7 + 1.3) * Math.cos(t * 11.3));
    } else {
      vec[i] =
        t % 4.0 < 3.0
          ? 0.06 + 0.16 * Math.abs(Math.sin(t * 2.1)) + 0.07 * Math.abs(Math.cos(t * 5.7))
          : 0.003;
    }
  }
  return vec;
}

function makeSource(
  id: string,
  overrides: Partial<MashupSourceItemDto> = {},
): MashupSourceItemDto {
  return {
    id,
    fileName: `${id}.mp4`,
    filePath: `/virtual/${id}.mp4`,
    fileSizeBytes: 10_000_000,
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
    hookText: "高能前贴台词",
    ctaTrimStartSec: 220,
    ctaDetected: false,
    ctaText: "",
    bodyStartSec: 8,
    bodyEndSec: 218,
    usableBodySec: 210,
    isLongCompilation: false,
    relativeSpeedRatio: 1.0,
    ...overrides,
  };
}

function makeMashupClip(overrides: Partial<MashupClipDto> = {}): MashupClipDto {
  return {
    no: 1,
    title: "测试混剪01",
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
        sourceId: "src_2",
        filePath: "/virtual/src_2.mp4",
        fileName: "src_2.mp4",
        trimStartSec: 8,
        trimEndSec: 145,
        durationSec: 137,
        sourceWidth: 1080,
        sourceHeight: 1920,
        gainDb: 0,
      },
    ],
    hookSourceId: "src_1",
    bodySourceIds: ["src_2"],
    outroId: null,
    outroFileName: null,
    totalDurationSec: 145,
    hookDurationSec: 8,
    midSpliceCount: 0,
    dedupRecipe: buildDedupRecipe(1, "hook_swap", false),
    originality: { totalScore: 92, level: "high", breakdown: [], warnings: [] },
    audioCheckOk: true,
    audioNote: "ok",
    hookText: "前贴台词",
    endText: "悬念结尾台词",
    ...overrides,
  };
}

afterEach(() => {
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

describe("v2.1 Independent Clip Quality Oracle (Stage B)", () => {
  it("Gate 1: auto-realigns drifted mid-splice (>0.35s) and blocks unfixable uncorrelated splice (r<0.62)", async () => {
    const srcA = makeSource("src_a", { durationSec: 200, bodyEndSec: 198, usableBodySec: 190 });
    const srcB = makeSource("src_b", { durationSec: 220, bodyEndSec: 218, usableBodySec: 210 });
    const vecA = makeSyntheticWave(2000, 0, false);
    const vecB = makeSyntheticWave(2200, 0, false); // exact same wave aligned at same timestamps

    // Case 1A: Drifted splice (trimStartSec off by +1.4s, audio matches strongly at 68.0s)
    const clipDrifted = makeMashupClip({
      no: 1,
      bodySourceIds: ["src_a", "src_b"],
      midSpliceCount: 1,
      segments: [
        {
          role: "hook",
          sourceId: "src_b",
          filePath: srcB.filePath,
          fileName: srcB.fileName,
          trimStartSec: 0,
          trimEndSec: 8,
          durationSec: 8,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_a",
          filePath: srcA.filePath,
          fileName: srcA.fileName,
          trimStartSec: 8,
          trimEndSec: 68,
          durationSec: 60,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body_splice",
          sourceId: "src_b",
          filePath: srcB.filePath,
          fileName: srcB.fileName,
          trimStartSec: 69.4, // drifted +1.4s!
          trimEndSec: 150,
          durationSec: 80.6,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      totalDurationSec: 148.6,
    });

    const diffs: CutMutationDiffDto[] = [];
    const res1 = await auditAndRepairMashupClips({
      clips: [clipDrifted],
      sources: [srcA, srcB],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      energyVecsBySourceId: new Map([
        ["src_a", vecA],
        ["src_b", vecB],
      ]),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs,
      checkVisualTail: false,
    });

    expect(res1.clips[0].health?.status).toBe("repaired_warn");
    expect(Math.abs(res1.clips[0].segments[2].trimStartSec - 68.0)).toBeLessThanOrEqual(0.25);
    expect(diffs.some((d) => d.round === "oracle_repair")).toBe(true);

    // Case 1B: Uncorrelated splice AND srcA too short to drop splice alone -> must BLOCK!
    const shortSrcA = makeSource("src_short", { durationSec: 85, bodyEndSec: 83, usableBodySec: 75 });
    const vecBadB = makeSyntheticWave(2200, 0, true);
    const clipUnfixable = makeMashupClip({
      no: 2,
      bodySourceIds: ["src_short", "src_b"],
      midSpliceCount: 1,
      segments: [
        {
          role: "hook",
          sourceId: "src_b",
          filePath: srcB.filePath,
          fileName: srcB.fileName,
          trimStartSec: 0,
          trimEndSec: 8,
          durationSec: 8,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_short",
          filePath: shortSrcA.filePath,
          fileName: shortSrcA.fileName,
          trimStartSec: 8,
          trimEndSec: 70,
          durationSec: 62,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body_splice",
          sourceId: "src_b",
          filePath: srcB.filePath,
          fileName: srcB.fileName,
          trimStartSec: 70,
          trimEndSec: 150,
          durationSec: 80,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      totalDurationSec: 150,
    });

    const res2 = await auditAndRepairMashupClips({
      clips: [clipUnfixable],
      sources: [shortSrcA, srcB],
      splicePoints: [] as MashupMidSplicePointDto[],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      energyVecsBySourceId: new Map([
        ["src_short", vecA.slice(0, 850)],
        ["src_b", vecBadB],
      ]),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });

    expect(res2.clips[0].health?.status).toBe("blocked");
    expect(res2.summary.blockedCount).toBe(1);
    expect(() => assertNoBlockedClipsForExport(res2.clips)).toThrow(/成片体检官拦截导出/);
  });

  it("Gate 2 & Gate 4: auto-advances cross-seam repeated sentences and auto-rebalances >2dB loudness jump (blocks >4.5dB unfixable)", async () => {
    const src1 = makeSource("src_1", { loudnessLufs: -16.5 });
    const src2 = makeSource("src_2", { loudnessLufs: -12.5 });
    const clip = makeMashupClip({
      no: 1,
      segments: [
        {
          role: "hook",
          sourceId: "src_1",
          filePath: src1.filePath,
          fileName: src1.fileName,
          trimStartSec: 0,
          trimEndSec: 8,
          durationSec: 8,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0, // raw delta = 4.0 dB!
        },
        {
          role: "body",
          sourceId: "src_2",
          filePath: src2.filePath,
          fileName: src2.fileName,
          trimStartSec: 8,
          trimEndSec: 150,
          durationSec: 142,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      totalDurationSec: 150,
    });

    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_1",
        [{ episodeNum: 1, localStartSec: 5.0, localEndSec: 7.6, absStartSec: 5.0, absEndSec: 7.6, text: "这十六亿遗产我一分都不会给你们" }],
      ],
      [
        "src_2",
        [
          { episodeNum: 2, localStartSec: 8.1, localEndSec: 10.2, absStartSec: 8.1, absEndSec: 10.2, text: "这十六亿遗产我一分都不会给你们" },
          { episodeNum: 2, localStartSec: 10.6, localEndSec: 13.0, absStartSec: 10.6, absEndSec: 13.0, text: "律师请立刻宣读第二份遗嘱" },
        ],
      ],
    ]);
    const audio = new Map<string, EpisodeAudioIndex>([
      [
        "src_2",
        {
          episodeNum: 2,
          noiseFloorDb: -34,
          runs: [
            { episodeNum: 2, absStartSec: 8.1, absEndSec: 10.2, peakDb: -12 },
            { episodeNum: 2, absStartSec: 10.6, absEndSec: 13.0, peakDb: -12 },
            { episodeNum: 2, absStartSec: 148.0, absEndSec: 149.7, peakDb: -12 },
          ],
        },
      ],
    ]);

    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [src1, src2],
      splicePoints: [],
      subtitlesBySourceId: subs,
      audioBySourceId: audio,
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });

    // Seam repeat should advance trimStartSec past 10.2s
    expect(res.clips[0].segments[1].trimStartSec).toBeGreaterThanOrEqual(10.2);
    expect(res.clips[0].health?.checks.find((c) => c.gate === "seam_repeat")?.autoRepaired).toBe(true);
    // Loudness delta should now be <= 2.0 dB after rebalance within [-2, +4] dB
    const eff0 = src1.loudnessLufs! + res.clips[0].segments[0].gainDb;
    const eff1 = src2.loudnessLufs! + res.clips[0].segments[1].gainDb;
    expect(Math.abs(eff0 - eff1)).toBeLessThanOrEqual(2.0);
    expect(res.clips[0].segments[0].gainDb).toBeGreaterThanOrEqual(MASHUP_POLICY.MAX_AUDIO_ATTENUATION_DB);
    expect(res.clips[0].segments[0].gainDb).toBeLessThanOrEqual(MASHUP_POLICY.MAX_AUDIO_BOOST_DB);
    expect(res.clips[0].health?.status).toBe("repaired_warn");

    // Extreme loudness delta (>11dB) cannot be fixed within [-2,+4] clamp -> must BLOCK!
    const quietSrc = makeSource("src_quiet", { loudnessLufs: -26.0 });
    const loudSrc = makeSource("src_loud", { loudnessLufs: -11.0 });
    const extremeClip = makeMashupClip({
      no: 2,
      segments: [
        {
          role: "hook",
          sourceId: "src_quiet",
          filePath: quietSrc.filePath,
          fileName: quietSrc.fileName,
          trimStartSec: 0,
          trimEndSec: 8,
          durationSec: 8,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_loud",
          filePath: loudSrc.filePath,
          fileName: loudSrc.fileName,
          trimStartSec: 8,
          trimEndSec: 145,
          durationSec: 137,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      totalDurationSec: 145,
    });
    const resExtreme = await auditAndRepairMashupClips({
      clips: [extremeClip],
      sources: [quietSrc, loudSrc],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });
    expect(resExtreme.clips[0].health?.status).toBe("blocked");
    expect(resExtreme.clips[0].health?.checks.find((c) => c.gate === "loudness_jump")?.status).toBe("blocked");
  });

  it("Gate 3: detects and auto-trims real FFmpeg black tail on MP4 and tightens trailing dead silence", async () => {
    const tmp = makeTempDir("muxi-oracle-black-");
    const mp4Path = path.join(tmp, "tail_black.mp4");
    const ffmpeg = resolveFfmpegPath();

    // Create a 3.0s video: 2.0s bright color bars + 1.0s pure black tail
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=2.0:size=320x180:rate=25",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:duration=1.0:size=320x180:rate=25",
        "-filter_complex",
        "[0:v][1:v]concat=n=2:v=1:a=0[v]",
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        mp4Path,
      ],
      { stdio: "ignore", windowsHide: true },
    );

    const visual = await detectTailBlackOrFreeze(mp4Path, 3.0);
    expect(visual.scanned).toBe(true);
    expect(visual.blackDurationSec).toBeGreaterThanOrEqual(0.8);
    expect(visual.blackStartSec).not.toBeNull();

    // Verify oracle auto-tightens dead audio trailing silence > 0.6s
    const src = makeSource("src_tail", { filePath: "/virtual/nofile.mp4", durationSec: 180, bodyEndSec: 175 });
    const clip = makeMashupClip({
      no: 1,
      segments: [
        {
          role: "hook",
          sourceId: "src_tail",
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
          sourceId: "src_tail",
          filePath: src.filePath,
          fileName: src.fileName,
          trimStartSec: 8,
          trimEndSec: 155,
          durationSec: 147,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      totalDurationSec: 155,
    });
    const audioMap = new Map<string, EpisodeAudioIndex>([
      [
        "src_tail",
        {
          episodeNum: 1,
          noiseFloorDb: -34,
          runs: [{ episodeNum: 1, absStartSec: 140, absEndSec: 153.2, peakDb: -11 }], // 1.8s dead air!
        },
      ],
    ]);
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [src],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: audioMap,
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });

    expect(res.clips[0].segments[1].trimEndSec).toBeCloseTo(153.48, 1);
    expect(res.clips[0].health?.checks.find((c) => c.gate === "tail_silence_black")?.autoRepaired).toBe(true);
  });

  it("blocks export on blocked clips and supports one-click repairMashupClipHealth & repairSeriesRowHealth", async () => {
    const tmp = makeTempDir("muxi-oracle-store-");
    setStoreDataDirForTests(tmp);

    const src = makeSource("src_1", { durationSec: 220, bodyEndSec: 215, usableBodySec: 207 });
    const shortBlockedClip = makeMashupClip({
      no: 1,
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
          trimEndSec: 90, // only 90s total -> blocked (<120s)!
          durationSec: 82,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      totalDurationSec: 90,
      durationCompliant: false,
      candidateEndings: [
        {
          sourceId: "src_1",
          endSec: 155,
          text: "达标悬念尾台词",
          score: 8.8,
          reason: "高悬念收尾",
          resultingTotalSec: 155,
        },
      ],
      health: {
        status: "blocked",
        score: 65,
        checks: [
          {
            gate: "duration_bounds",
            label: "时长红线",
            status: "blocked",
            message: "低于 120s 下限",
          },
        ],
        repairedCount: 0,
        blockedReasons: ["时长红线：低于 120s 下限"],
        warnings: [],
        checkedAt: new Date().toISOString(),
      },
    });

    const mashupSession: MashupPlanSessionDto = {
      sessionId: "msh_oracle_test",
      workflowKind: "mashup",
      createdAt: new Date().toISOString(),
      dramaTitle: "体检拦截测试剧",
      sourcesDir: tmp,
      outrosDir: null,
      draftName: "体检拦截测试",
      depthMode: "hook_swap",
      orientationMode: "auto_group",
      targetClipCount: 1,
      minDurationSec: 120,
      maxDurationSec: 200,
      plannerUsed: "local_rules",
      sources: [src],
      splicePoints: [],
      outros: [],
      clips: [shortBlockedClip],
      orientationGroups: [{ orientation: "portrait", count: 1 }],
      validation: {
        passed: false,
        clipCount: 1,
        uniqueCombos: 1,
        duplicateSourcesSkipped: 0,
        blackBarSourcesFixed: 0,
        ctaStrippedCount: 0,
        avgOriginalityScore: 90,
        audioPassCount: 1,
        violations: [],
        warnings: [],
      },
    };
    saveMashupSession(mashupSession);

    await expect(
      exportMashupSessionToJianyingDraft({ sessionId: mashupSession.sessionId, draftsRoot: tmp }),
    ).rejects.toThrow(/成片体检官拦截导出/);

    // One-click repair switches to compliant candidateEnding (155s) and clears block!
    const repairedMashup = await repairMashupClipHealth(mashupSession.sessionId, 1);
    expect(repairedMashup.clips[0].totalDurationSec).toBeGreaterThanOrEqual(120);
    expect(repairedMashup.clips[0].health?.status).not.toBe("blocked");
    expect(repairedMashup.healthSummary?.blockedCount).toBe(0);

    // Series oracle + export guard + one-click repair
    const eps: EpisodeItemDto[] = [
      {
        episodeNum: 1,
        fileName: "1.mp4",
        filePath: "/virtual/ep1.mp4",
        durationSec: 220,
        absStartSec: 0,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudio: true,
      },
    ];
    const badRow: CutRowDto = {
      no: 1,
      title: "切片01",
      startAbsSec: 5,
      endAbsSec: 60, // 55s -> blocked (<120s)
      bodyDurationSec: 55,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 55,
      startEpisodeNum: 1,
      startLocalSec: 5,
      endEpisodeNum: 1,
      endLocalSec: 60,
      openText: "开头句",
      endText: "短结尾",
      startAnchorId: "a1",
      endAnchorId: "a2",
      postSpeechGapSec: 0.4,
      startLeadSec: 0.06,
      audioCheckOk: true,
      audioNote: "ok",
    };

    const seriesAudit = await auditAndRepairSeriesRows({
      rows: [badRow],
      episodes: eps,
      audioIndex: [],
      minTotalSec: 120,
      maxTotalSec: 200,
      diffs: [],
      checkVisualTail: false,
    });
    expect(seriesAudit.summary.blockedCount).toBe(1);

    const seriesSession: CutPlanSessionDto = {
      sessionId: "ses_oracle_test",
      createdAt: new Date().toISOString(),
      dramaTitle: "短剧体检测试",
      episodesDir: tmp,
      templatePngPath: null,
      outrosDir: null,
      draftName: "短剧体检测试",
      clipCountTarget: 1,
      minDurationSec: 120,
      maxDurationSec: 200,
      plannerUsed: "local_rules",
      subtitleSource: "audio_only",
      inspection: {
        episodesDir: tmp,
        dramaTitle: "短剧体检测试",
        episodes: eps,
        totalDurationSec: 220,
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
          id: "a1",
          episodeNum: 1,
          absStartSec: 5,
          absEndSec: 8,
          postSilenceSec: 0.5,
          nextVoiceAbsSec: 8.5,
          text: "开头句",
          hookScore: 8.5,
          cliffhangerScore: 6.0,
        },
        {
          id: "a3",
          episodeNum: 1,
          absStartSec: 150,
          absEndSec: 154,
          postSilenceSec: 0.55,
          nextVoiceAbsSec: 154.8,
          text: "合规悬念大反转",
          hookScore: 7.0,
          cliffhangerScore: 9.2,
        },
      ],
      rows: seriesAudit.rows,
      healthSummary: seriesAudit.summary,
      validation: {
        passed: false,
        clipCount: 1,
        minTotalSec: 55,
        maxTotalSec: 55,
        uniqueOpenings: 1,
        uniqueEndings: 1,
        maxOpeningReuse: 1,
        peakSecondCoverage: 1,
        audioPassCount: 1,
        violations: [],
        warnings: [],
      },
    };
    savePlanSession(seriesSession);

    await expect(
      exportSessionToJianyingDraft({ sessionId: seriesSession.sessionId, draftsRoot: tmp }),
    ).rejects.toThrow(/成片体检官拦截导出/);

    const repairedSeries = await repairSeriesRowHealth(seriesSession.sessionId, 1);
    expect(repairedSeries.rows[0].totalDurationSec).toBeGreaterThanOrEqual(120);
    expect(repairedSeries.healthSummary?.blockedCount).toBe(0);
  });

  it("refreshes healthSummary & row.health across Step 2 user edits/deletes and updates cross-episode locator in repairSeriesRowHealth", async () => {
    const tmp = makeTempDir("muxi-oracle-mutations-");
    setStoreDataDirForTests(tmp);

    // 1. Series: 2 episodes (ep1: 0..100s, ep2: 100..250s)
    const eps: EpisodeItemDto[] = [
      {
        episodeNum: 1,
        fileName: "1.mp4",
        filePath: "/virtual/ep1.mp4",
        durationSec: 100,
        absStartSec: 0,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudio: true,
      },
      {
        episodeNum: 2,
        fileName: "2.mp4",
        filePath: "/virtual/ep2.mp4",
        durationSec: 150,
        absStartSec: 100,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudio: true,
      },
    ];

    const row1: CutRowDto = {
      no: 1,
      title: "跨集待修条",
      startAbsSec: 5,
      endAbsSec: 55, // 50s -> blocked (<120s)
      bodyDurationSec: 50,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 50,
      startEpisodeNum: 1,
      startLocalSec: 5,
      endEpisodeNum: 1,
      endLocalSec: 55,
      openText: "开场句",
      endText: "过短句尾",
      startAnchorId: "a1",
      endAnchorId: "a_short",
      postSpeechGapSec: 0.4,
      startLeadSec: 0.06,
      audioCheckOk: true,
      audioNote: "ok",
    };
    const row2: CutRowDto = {
      no: 2,
      title: "合规第二条",
      startAbsSec: 12,
      endAbsSec: 175, // 163s -> pass
      bodyDurationSec: 163,
      outroId: null,
      outroFileName: null,
      outroDurationSec: 0,
      totalDurationSec: 163,
      startEpisodeNum: 1,
      startLocalSec: 12,
      endEpisodeNum: 2,
      endLocalSec: 75,
      openText: "第二条开场",
      endText: "第二条结尾",
      startAnchorId: "a2",
      endAnchorId: "a_end2",
      postSpeechGapSec: 0.42,
      startLeadSec: 0.06,
      audioCheckOk: true,
      audioNote: "ok",
    };

    const initialAudit = await auditAndRepairSeriesRows({
      rows: [row1, row2],
      episodes: eps,
      audioIndex: [],
      minTotalSec: 120,
      maxTotalSec: 200,
      diffs: [],
      checkVisualTail: false,
    });
    expect(initialAudit.summary.blockedCount).toBe(1);

    const ses: CutPlanSessionDto = {
      sessionId: "ses_mut_test",
      createdAt: new Date().toISOString(),
      dramaTitle: "微调健康刷新测试",
      episodesDir: tmp,
      templatePngPath: null,
      outrosDir: null,
      draftName: "微调健康刷新测试",
      clipCountTarget: 2,
      minDurationSec: 120,
      maxDurationSec: 200,
      plannerUsed: "local_rules",
      subtitleSource: "audio_only",
      inspection: {
        episodesDir: tmp,
        dramaTitle: "微调健康刷新测试",
        episodes: eps,
        totalDurationSec: 250,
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
          id: "a1",
          episodeNum: 1,
          absStartSec: 5,
          absEndSec: 8,
          postSilenceSec: 0.5,
          nextVoiceAbsSec: 8.5,
          text: "开场句",
          hookScore: 8.5,
          cliffhangerScore: 6.0,
        },
        {
          id: "a_ep2_clean",
          episodeNum: 2,
          absStartSec: 155,
          absEndSec: 160,
          postSilenceSec: 0.55,
          nextVoiceAbsSec: 160.8,
          text: "第二集高能悬念句",
          hookScore: 7.2,
          cliffhangerScore: 9.4,
        },
        {
          id: "a_end2",
          episodeNum: 2,
          absStartSec: 171,
          absEndSec: 174.62,
          postSilenceSec: 0.48,
          nextVoiceAbsSec: 175.2,
          text: "第二条结尾",
          hookScore: 6.8,
          cliffhangerScore: 8.6,
        },
      ],
      rows: initialAudit.rows,
      healthSummary: initialAudit.summary,
      validation: {
        passed: false,
        clipCount: 2,
        minTotalSec: 50,
        maxTotalSec: 163,
        uniqueOpenings: 2,
        uniqueEndings: 2,
        maxOpeningReuse: 1,
        peakSecondCoverage: 2,
        audioPassCount: 2,
        violations: [],
        warnings: [],
      },
    };
    savePlanSession(ses);

    // Cross-episode repair must update endEpisodeNum=2 & endLocalSec=~60.38s!
    const repaired = await repairSeriesRowHealth(ses.sessionId, 1);
    expect(repaired.rows[0].endEpisodeNum).toBe(2);
    expect(repaired.rows[0].endLocalSec).toBeCloseTo(60.38, 1);
    expect(repaired.healthSummary?.blockedCount).toBe(0);

    // User trims Row #2 below minDurationSec (45 - 12 = 33s < 120s) -> must flip to blocked!
    const afterBadTrim = updateSessionClipRow({
      sessionId: ses.sessionId,
      clipNo: 2,
      endAbsSec: 45,
    });
    expect(afterBadTrim.rows[1].health?.status).toBe("blocked");
    expect(afterBadTrim.healthSummary?.blockedCount).toBe(1);
    expect(() => assertNoBlockedClipsForExport(afterBadTrim.rows)).toThrow(/成片体检官拦截导出/);

    // Deleting blocked Row #2 must immediately clear blockedCount back to 0!
    const afterDeleteRow = deleteSessionClipRow({ sessionId: ses.sessionId, clipNo: 2 });
    expect(afterDeleteRow.rows.length).toBe(1);
    expect(afterDeleteRow.healthSummary?.blockedCount).toBe(0);
    expect(() => assertNoBlockedClipsForExport(afterDeleteRow.rows)).not.toThrow();

    // 2. Mashup: deleteClip, cosmetic updateMashupClip, and updateMashupSourceBoundary
    const mSrc1 = makeSource("src_1", { durationSec: 210, bodyEndSec: 205, usableBodySec: 197 });
    const mSrc2 = makeSource("src_2", { durationSec: 210, bodyEndSec: 205, usableBodySec: 197 });
    const passClip = makeMashupClip({
      no: 1,
      hookSourceId: "src_1",
      bodySourceIds: ["src_2"],
      totalDurationSec: 145,
      durationCompliant: true,
      health: {
        status: "pass",
        score: 100,
        checks: [
          { gate: "splice_continuity", label: "换源连续性", status: "pass", message: "r=0.92" },
          { gate: "duration_bounds", label: "时长红线", status: "pass", message: "145s" },
        ],
        repairedCount: 0,
        blockedReasons: [],
        warnings: [],
        checkedAt: new Date().toISOString(),
      },
    });
    const blockedClip = makeMashupClip({
      no: 2,
      totalDurationSec: 75,
      durationCompliant: false,
      health: {
        status: "blocked",
        score: 65,
        checks: [{ gate: "duration_bounds", label: "时长红线", status: "blocked", message: "75s < 120s" }],
        repairedCount: 0,
        blockedReasons: ["时长红线：75s < 120s"],
        warnings: [],
        checkedAt: new Date().toISOString(),
      },
    });

    const mSession: MashupPlanSessionDto = {
      sessionId: "msh_mut_test",
      workflowKind: "mashup",
      createdAt: new Date().toISOString(),
      dramaTitle: "混剪微调健康测试",
      sourcesDir: tmp,
      outrosDir: null,
      draftName: "混剪微调健康测试",
      depthMode: "hook_swap",
      orientationMode: "auto_group",
      targetClipCount: 2,
      minDurationSec: 120,
      maxDurationSec: 200,
      plannerUsed: "local_rules",
      sources: [mSrc1, mSrc2],
      splicePoints: [],
      outros: [],
      clips: [passClip, blockedClip],
      healthSummary: summarizeBatchHealth([passClip, blockedClip]),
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
    saveMashupSession(mSession);

    const afterDelMashup = await updateMashupClip({
      sessionId: mSession.sessionId,
      clipNo: 2,
      deleteClip: true,
    });
    expect(afterDelMashup.clips.length).toBe(1);
    expect(afterDelMashup.healthSummary?.blockedCount).toBe(0);

    // Cosmetic edit (title + userVolumeGainDb) must preserve existing pass health without clobbering
    const afterCosmetic = await updateMashupClip({
      sessionId: mSession.sessionId,
      clipNo: 1,
      title: "仅修改标题与增益",
      userVolumeGainDb: 1.5,
    });
    expect(afterCosmetic.clips[0].title).toBe("仅修改标题与增益");
    expect(afterCosmetic.clips[0].userVolumeGainDb).toBe(1.5);
    expect(afterCosmetic.clips[0].health?.status).toBe("pass");

    // Source boundary trim shrinking body below 120s must mark clip blocked & update healthSummary
    const afterBoundary = await updateMashupSourceBoundary({
      sessionId: mSession.sessionId,
      sourceId: "src_2",
      ctaTrimStartSec: 80,
    });
    expect(afterBoundary.clips[0].durationCompliant).toBe(false);
    expect(afterBoundary.clips[0].health?.status).toBe("blocked");
    expect(afterBoundary.healthSummary?.blockedCount).toBe(1);
  });
});
