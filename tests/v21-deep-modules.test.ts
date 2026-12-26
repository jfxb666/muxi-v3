import { describe, expect, it } from "vitest";
import type {
  CutMutationDiffDto,
  MashupClipDto,
  MashupSourceItemDto,
} from "../src/shared/duanju-ipc";
import type { EpisodeAudioIndex } from "../src/main/duanju/audio-envelope";
import {
  buildBodyArcsForGroup,
  buildEndingPoolBySource,
  buildHookPoolForGroup,
  targetCanvasFor,
} from "../src/main/duanju/mashup-candidate-pools";
import {
  solveBestChainForPair,
  solveMashupMatrixForGroup,
} from "../src/main/duanju/mashup-chain-solver";
import {
  applyCriticReviewsToClips,
  applyScreenwriterAnnotationsToSources,
  formatSourceTranscriptForAi,
} from "../src/main/duanju/mashup-director-agents";
import { buildDedupRecipe } from "../src/main/duanju/mashup-policy";
import {
  buildVerifiedSplicePoints,
  verifyAndAlignSpliceAudio,
} from "../src/main/duanju/mashup-splice-aligner";
import type { SubtitleLine } from "../src/main/duanju/subtitle-extractor";

function makeSource(id: string, overrides: Partial<MashupSourceItemDto> = {}): MashupSourceItemDto {
  return {
    id,
    fileName: `${id}.mp4`,
    filePath: `/virtual/${id}.mp4`,
    fileSizeBytes: 12_000_000,
    durationSec: 210,
    width: 1080,
    height: 1920,
    fps: 30,
    bitrateKbps: 3400,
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
    hookText: "十六亿遗产现场宣读",
    ctaTrimStartSec: 210,
    ctaDetected: false,
    ctaText: "",
    bodyStartSec: 8,
    bodyEndSec: 208,
    usableBodySec: 200,
    isLongCompilation: false,
    relativeSpeedRatio: 1.0,
    ...overrides,
  };
}

describe("v2.1 Stage D: Deep-Module Narrow Interface Unit Tests", () => {
  it("MashupSpliceAligner: aligns paired waveforms under speed scale and rejects >4.8s collapsed spans", () => {
    const vecA = new Float32Array(2000);
    const vecB = new Float32Array(2000);
    for (let i = 0; i < 2000; i++) {
      const t = i / 10;
      const val = t % 4 < 3 ? 0.08 + 0.14 * Math.abs(Math.sin(t * 2.3)) : 0.003;
      vecA[i] = val;
      vecB[i] = val;
    }
    const aligned = verifyAndAlignSpliceAudio(vecA, vecB, 60.0, 60.8, 1.0);
    expect(aligned).not.toBeNull();
    expect(aligned!.peakR).toBeGreaterThan(0.95);
    expect(Math.abs(aligned!.alignedB - 60.0)).toBeLessThanOrEqual(0.15);

    const srcA = makeSource("src_a");
    const srcB = makeSource("src_b");
    const linesA: SubtitleLine[] = [];
    const linesB: SubtitleLine[] = [];
    const runsA: EpisodeAudioIndex["runs"] = [];
    const runsB: EpisodeAudioIndex["runs"] = [];
    for (let t = 25; t <= 165; t += 15) {
      linesA.push({
        episodeNum: 1,
        localStartSec: t,
        localEndSec: t + 3.0,
        absStartSec: t,
        absEndSec: t + 3.0,
        text: `第${t}秒的关键冲突对白揭露真相`,
      });
      linesB.push({
        episodeNum: 2,
        localStartSec: t,
        localEndSec: t + 3.0,
        absStartSec: t,
        absEndSec: t + 3.0,
        text: `第${t}秒的关键冲突对白揭露真相`,
      });
      runsA.push({ episodeNum: 1, absStartSec: t, absEndSec: t + 3.0, peakDb: -12 });
      runsB.push({ episodeNum: 2, absStartSec: t, absEndSec: t + 3.0, peakDb: -12 });
    }
    // Inject collapsed 12s outlier line -> must be filtered!
    linesA.push({
      episodeNum: 1,
      localStartSec: 80,
      localEndSec: 92,
      absStartSec: 80,
      absEndSec: 92,
      text: "超长合并误识别句不应该产生换源点",
    });

    const { splicePoints } = buildVerifiedSplicePoints({
      activeSources: [srcA, srcB],
      subtitlesBySourceId: new Map([
        ["src_a", linesA],
        ["src_b", linesB],
      ]),
      audioBySourceId: new Map([
        ["src_a", { episodeNum: 1, noiseFloorDb: -34, runs: runsA }],
        ["src_b", { episodeNum: 2, noiseFloorDb: -34, runs: runsB }],
      ]),
      energyVecsBySourceId: new Map([
        ["src_a", vecA],
        ["src_b", vecB],
      ]),
    });
    expect(splicePoints.length).toBeGreaterThanOrEqual(4);
    expect(splicePoints.every((sp) => sp.compatible)).toBe(true);
    expect(splicePoints.some((sp) => sp.matchedText.includes("超长合并"))).toBe(false);
  });

  it("MashupDirectorAgents: formats transcripts preserving head+tail and applies screenwriter annotations cleanly", () => {
    const src = makeSource("src_1", { hookEndSec: 5.0, bodyStartSec: 5.0 });
    const lines: SubtitleLine[] = Array.from({ length: 80 }, (_, idx) => ({
      episodeNum: 1,
      localStartSec: idx * 2.5,
      localEndSec: idx * 2.5 + 2.0,
      absStartSec: idx * 2.5,
      absEndSec: idx * 2.5 + 2.0,
      text: `第 ${idx + 1} 句测试台词内容`,
    }));
    const formatted = formatSourceTranscriptForAi(src, lines, 50);
    expect(formatted).toContain("第 1 句测试台词内容");
    expect(formatted).toContain("第 80 句测试台词内容");

    const diffs: CutMutationDiffDto[] = [];
    applyScreenwriterAnnotationsToSources({
      screenwriter: {
        storyEntryGroups: [{ label: "律师宣读组", sourceIds: ["src_1"], description: "直接切入遗产冲突" }],
        sourceHooks: [
          {
            sourceId: "src_1",
            hasDistinctHook: true,
            hookEndSec: 9.2,
            hookCategory: "遗产暴击",
            quote: "十六亿全归女儿",
            reason: "前3秒高能",
          },
        ],
        ctaStrips: [{ sourceId: "src_1", ctaTrimStartSec: 198.0, ctaText: "点击下方看全集" }],
      },
      activeSources: [src],
      audioBySourceId: new Map(),
      diffs,
    });
    expect(src.storyEntryGroup).toBe("律师宣读组");
    expect(src.hookEndSec).toBe(9.2);
    expect(src.ctaDetected).toBe(true);
    expect(src.bodyEndSec).toBe(198);
    expect(diffs.length).toBeGreaterThanOrEqual(1);

    // Critic drop_mid_splice repair: cleanly removes broken body_splice and extends primary body within bounds
    const src2 = makeSource("src_2", { durationSec: 210, bodyEndSec: 205 });
    const clipWithSplice: MashupClipDto = {
      no: 1,
      title: "原换源混剪",
      orientation: "portrait",
      targetWidth: 1080,
      targetHeight: 1920,
      segments: [
        {
          role: "hook",
          sourceId: "src_2",
          filePath: src2.filePath,
          fileName: src2.fileName,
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
          trimStartSec: 9.2,
          trimEndSec: 70,
          durationSec: 60.8,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body_splice",
          sourceId: "src_2",
          filePath: src2.filePath,
          fileName: src2.fileName,
          trimStartSec: 70,
          trimEndSec: 150,
          durationSec: 80,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_2",
      bodySourceIds: ["src_1", "src_2"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 148.8,
      hookDurationSec: 8,
      midSpliceCount: 1,
      dedupRecipe: buildDedupRecipe(1, "hook_swap", false),
      originality: { totalScore: 93, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "ok",
      hookText: "前贴",
      endText: "原接力结尾",
      candidateEndings: [
        {
          sourceId: "src_1",
          endSec: 154,
          text: "主源单源高悬念收尾",
          score: 9.1,
          reason: "情绪顶点",
          resultingTotalSec: 152.8,
        },
      ],
    };
    const criticDiffs: CutMutationDiffDto[] = [];
    applyCriticReviewsToClips({
      reviews: [
        {
          clipNo: 1,
          title: "单源一气呵成",
          issueSeverity: "drop_mid_splice",
          criticNote: "中段换源逻辑跳戏",
        },
      ],
      clips: [clipWithSplice],
      sources: [src, src2],
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: criticDiffs,
    });
    expect(clipWithSplice.segments.some((s) => s.role === "body_splice")).toBe(false);
    expect(clipWithSplice.midSpliceCount).toBe(0);
    expect(clipWithSplice.bodySourceIds).toEqual(["src_1"]);
    expect(clipWithSplice.endText).toBe("主源单源高悬念收尾");
    expect(clipWithSplice.totalDurationSec).toBeGreaterThanOrEqual(120);
    expect(clipWithSplice.origin).toBe("critic_repaired");
    expect(criticDiffs.some((d) => d.round === "critic_repair" && d.field === "midSplice")).toBe(true);
  });

  it("MashupCandidatePools + MashupChainSolver: builds pools, enforces >10dB LUFS guardrail, and solves unique matrix", () => {
    const src1 = makeSource("src_1", { durationSec: 360, bodyEndSec: 356, usableBodySec: 348, loudnessLufs: -13.0 });
    const src2 = makeSource("src_2", { durationSec: 210, bodyEndSec: 206, usableBodySec: 198, loudnessLufs: -12.6 });
    const srcQuiet = makeSource("src_quiet", { durationSec: 200, bodyEndSec: 196, usableBodySec: 188, loudnessLufs: -25.0 });

    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_1",
        [
          { episodeNum: 1, localStartSec: 140, localEndSec: 143, absStartSec: 140, absEndSec: 143, text: "没想到当年真相竟是如此！" },
          { episodeNum: 1, localStartSec: 170, localEndSec: 173, absStartSec: 170, absEndSec: 173, text: "好戏才刚刚开始，你们等着后悔吧！" },
        ],
      ],
      [
        "src_2",
        [
          { episodeNum: 2, localStartSec: 145, localEndSec: 148, absStartSec: 145, absEndSec: 148, text: "律师立刻宣布最终遗产归属！" },
          { episodeNum: 2, localStartSec: 180, localEndSec: 183, absStartSec: 180, absEndSec: 183, text: "这笔钱你一分都别想拿走！" },
        ],
      ],
      ["src_quiet", []],
    ]);

    const { endingsBySource } = buildEndingPoolBySource({
      activeSources: [src1, src2, srcQuiet],
      screenwriter: null,
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });
    const canvas = targetCanvasFor("portrait", "auto_group");
    const { hookPool } = buildHookPoolForGroup({
      groupSources: [src1, src2, srcQuiet],
      groupOrientation: "portrait",
      canvas,
      grpTargetCount: 3,
      screenwriter: null,
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });
    const bodyArcs = buildBodyArcsForGroup({
      groupSources: [src1, src2],
      hardMinSec: 120,
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });

    // Long compilation (360s) should generate staggered arcs > 1
    expect(bodyArcs.filter((a) => a.body.id === "src_1").length).toBeGreaterThanOrEqual(2);

    // >10 dB raw LUFS clash should be rejected during primary unique-ending search
    const quietHook = hookPool.find((h) => h.source.id === "src_quiet")!;
    const rejectedClash = solveBestChainForPair({
      hook: quietHook,
      body: src2,
      arcStartSec: src2.bodyStartSec,
      outroDur: 0,
      recipe: buildDedupRecipe(1, "deep_remix", false),
      desiredDur: 150,
      requireUniqueEnding: true,
      groupSources: [src1, src2, srcQuiet],
      splicePoints: [],
      splicePolicy: "smart_compatible",
      endingsBySource,
      subtitlesBySourceId: subs,
      hardMinSec: 120,
      rawMaxSec: 200,
      softUpperSec: 220,
      usedComboKeys: new Set(),
      isEndingAlreadyUsed: () => false,
      hookUseCount: new Map(),
      bodyArcUseCount: new Map(),
      avoidFps: [],
    });
    expect(rejectedClash).toBeNull();

    // Matrix solver produces compliant unique-ending clips
    const solved = solveMashupMatrixForGroup({
      dramaTitle: "深模块测试剧",
      groupOrientation: "portrait",
      groupSources: [src1, src2],
      orientationMode: "auto_group",
      grpTargetCount: 3,
      startClipNo: 1,
      hookPool: hookPool.filter((h) => h.source.id !== "src_quiet"),
      bodyArcs,
      endingsBySource,
      splicePoints: [],
      splicePolicy: "smart_compatible",
      outros: [],
      outroSelectionMode: "auto",
      depthMode: "deep_remix",
      enableTransitionWhoosh: false,
      durationMode: "strict_range",
      hardMinSec: 120,
      rawMaxSec: 200,
      softUpperSec: 220,
      subtitlesBySourceId: subs,
      lufsBySourceId: new Map([
        ["src_1", -13.0],
        ["src_2", -12.6],
      ]),
      plannerUsed: "local_rules",
      isVisionUsed: false,
      usedComboKeys: new Set(),
      usedEndings: [],
      avoidFps: [],
      warnings: [],
    });
    expect(solved.clips.length).toBe(3);
    expect(solved.clips.every((c) => c.totalDurationSec >= 120)).toBe(true);
  });
});
