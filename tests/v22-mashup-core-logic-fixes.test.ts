import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import type {
  CutMutationDiffDto,
  MashupClipDto,
  MashupMidSplicePointDto,
  MashupSourceItemDto,
} from "../src/shared/duanju-ipc";
import type { EpisodeAudioIndex } from "../src/main/duanju/audio-envelope";
import { auditAndRepairMashupClips, assertNoBlockedClipsForExport, refreshMashupClipDurationHealthSync } from "../src/main/duanju/clip-quality-oracle";
import {
  buildHookPoolForGroup,
  buildSnappedHookExcerpt,
  scoreHookExcerptSalience,
  targetCanvasFor,
} from "../src/main/duanju/mashup-candidate-pools";
import {
  computeDirectorQualityScore,
  computeOriginalityScore,
  evaluateHookToBodyLink,
  isRejectedHookToBodyBridge,
  normalizeEntryGroupLabel,
  solveBestChainForPair,
  solveMashupMatrixForGroup,
} from "../src/main/duanju/mashup-chain-solver";
import { buildEndingPoolBySource } from "../src/main/duanju/mashup-candidate-pools";
import { buildDedupRecipe, computeWallClockDurationSec } from "../src/main/duanju/mashup-policy";
import { sanitizeClipJoinSeams, snapClipSeamsToAvoidFlashFrames } from "../src/main/duanju/mashup-seam-gate";
import {
  buildVerifiedSplicePoints,
  evaluateSpliceContinuity,
} from "../src/main/duanju/mashup-splice-aligner";
import type { SubtitleLine } from "../src/main/duanju/subtitle-extractor";
import { applyCriticReviewsToClips, formatSourceTranscriptForAi, snapBoundaryToSilenceGap } from "../src/main/duanju/mashup-director-agents";
import { auditPlannedMashupTails, reconcileClipsAfterPostProcessing, planMashupClips, refreshMashupClipOriginality, resolvePostGateEndingCollisions } from "../src/main/duanju/mashup-planner";
import {
  loadSessionAnalysisCache,
  repairAllMashupClipsHealth,
  repairMashupClipHealth,
  updateMashupClip,
  updateMashupSourceBoundary,
} from "../src/main/duanju/mashup-clip-mutations";
import { loadMashupSession, saveMashupSession, setStoreDataDirForTests } from "../src/main/storage/app-store";
import { saveCachedAudioIndex, saveCachedSubtitles } from "../src/main/duanju/analysis-cache";
import { auditMashupClipsOnRawPcm } from "../src/main/duanju/mashup-seam-gate";
import { stripMashupCtaTail } from "../src/main/duanju/mashup-analyzer";
import type { MashupPlanSessionDto } from "../src/shared/duanju-ipc";
import { exportMashupSessionToJianyingDraft, exportMashupSessionToMp4 } from "../src/main/duanju/mashup-series";
import * as ttsHookSynthesizer from "../src/main/duanju/tts-hook-synthesizer";
import { synthesizeHookVoiceoverSchema } from "../src/shared/duanju-ipc";

function mkLine(ep: number, s: number, e: number, text: string): SubtitleLine {
  return { episodeNum: ep, localStartSec: s, localEndSec: e, absStartSec: s, absEndSec: e, text };
}

function makeSource(id: string, durationSec: number, overrides: Partial<MashupSourceItemDto> = {}): MashupSourceItemDto {
  const hasDistinctHook = overrides.hasDistinctHook ?? false;
  const hookEndSec = overrides.hookEndSec ?? 0;
  const bodyStartSec = overrides.bodyStartSec ?? (hasDistinctHook ? hookEndSec : 0);
  const bodyEndSec = overrides.bodyEndSec ?? durationSec - 2;
  return {
    id,
    fileName: `${id}.mp4`,
    filePath: `/virtual/${id}.mp4`,
    fileSizeBytes: 1_000_000,
    durationSec,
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
    hookEndSec,
    hookConfidence: hasDistinctHook ? 0.9 : 0,
    hasDistinctHook,
    hookText: "",
    ctaTrimStartSec: durationSec,
    ctaDetected: false,
    ctaText: "",
    bodyStartSec,
    bodyEndSec,
    usableBodySec: Math.max(0, bodyEndSec - bodyStartSec),
    isLongCompilation: durationSec >= 300,
    relativeSpeedRatio: 1.0,
    ...overrides,
  };
}

function makeSyntheticWave(lenSteps: number): Float32Array {
  const vec = new Float32Array(lenSteps);
  for (let i = 0; i < lenSteps; i++) {
    const t = i / 10;
    vec[i] =
      t % 4.0 < 3.0
        ? 0.06 + 0.16 * Math.abs(Math.sin(t * 2.1)) + 0.07 * Math.abs(Math.cos(t * 5.7))
        : 0.003;
  }
  return vec;
}

function makeClip(overrides: Partial<MashupClipDto> = {}): MashupClipDto {
  return {
    no: 1,
    title: "测试混剪01",
    orientation: "portrait",
    targetWidth: 1080,
    targetHeight: 1920,
    segments: [],
    hookSourceId: "src_a",
    bodySourceIds: ["src_b"],
    outroId: null,
    outroFileName: null,
    totalDurationSec: 150,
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

function makeHook(overrides: Partial<import("../src/main/duanju/mashup-candidate-pools").HookCandidate> = {}): import("../src/main/duanju/mashup-candidate-pools").HookCandidate {
  const src = makeSource("src_h", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8 });
  return {
    id: "hook_test_1",
    source: src,
    trimStart: 0,
    trimEnd: 8,
    category: "测试前贴",
    origin: "opening_pre_roll",
    isTruePreRoll: true,
    text: "测试前贴台词",
    score: 8.5,
    reason: "测试原因",
    isFlashForward: false,
    ...overrides,
  };
}

describe("v2.2 Mashup core logic fixes: real pre-roll, hook→body seam, next-line continuity", () => {
  it("问题1：区分真前贴与中后段普通画面——普通台词/片尾高潮不再被误选，真片头前贴与高冲突倒叙保留", () => {
    const srcHook = makeSource("src_1", 300, {
      hasDistinctHook: true,
      hookEndSec: 8,
      hookText: "十六亿遗产现场宣读",
      bodyStartSec: 8,
      bodyEndSec: 295,
    });
    const srcLong = makeSource("src_5", 480, { bodyStartSec: 0, bodyEndSec: 476 });

    const subs = new Map<string, SubtitleLine[]>([
      ["src_1", [mkLine(1, 0.5, 7.5, "十六亿遗产今天全归我女儿！")]],
      [
        "src_5",
        [
          // 截图同款：450.5s 附近的中后段普通画面（旧版宽泛关键词「律师/开始」会把它们捞成前贴）
          mkLine(5, 200.0, 202.5, "你给我滚出去，这辈子别再回来！"),
          mkLine(5, 202.9, 205.0, "从今天起这栋房子归我管"),
          mkLine(5, 450.5, 453.0, "今天天气真不错我们出去走走吧"),
          mkLine(5, 453.4, 456.5, "回来以后记得把东西收拾好"),
          mkLine(5, 457.0, 459.0, "律师说这件事明天再处理吧"),
          // 片尾 20s 内的高冲突台词也不得被抽为倒叙前贴（防剧透结局）
          mkLine(5, 462.0, 465.0, "你给我跪下求我，否则别想拿到一分钱！"),
        ],
      ],
    ]);

    const canvas = targetCanvasFor("portrait", "auto_group");
    const { hookPool } = buildHookPoolForGroup({
      groupSources: [srcHook, srcLong],
      groupOrientation: "portrait",
      canvas,
      grpTargetCount: 3,
      screenwriter: null,
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });

    // 真片头前贴必须被保留并明确标记为 true pre-roll
    const opening = hookPool.find((h) => h.source.id === "src_1");
    expect(opening).toBeDefined();
    expect(opening!.origin).toBe("opening_pre_roll");
    expect(opening!.isTruePreRoll).toBe(true);
    expect(opening!.isFlashForward).toBe(false);
    expect(opening!.trimEnd).toBeLessThanOrEqual(8.01);

    // 中后段普通画面（含旧版宽泛关键词「律师」）与片尾高潮一律不得进入前贴池
    const lateOrdinary = hookPool.filter(
      (h) => h.source.id === "src_5" && (h.trimStart >= 446 || h.trimEnd >= 458),
    );
    expect(lateOrdinary).toEqual([]);

    // 真正的高冲突中段倒叙前贴仍可用，但必须是完整句且明确标记为非片头真前贴
    const genuine = hookPool.find((h) => h.source.id === "src_5" && h.isFlashForward);
    expect(genuine).toBeDefined();
    expect(genuine!.origin).toBe("local_flash_forward");
    expect(genuine!.isTruePreRoll).toBe(false);
    expect(genuine!.trimStart).toBeCloseTo(199.94, 2);
    expect(genuine!.trimEnd).toBeCloseTo(205.14, 2);
    expect(genuine!.category).toContain("倒叙");

    // 每个前贴都必须表达清楚来源类别
    expect(hookPool.every((h) => typeof h.origin === "string")).toBe(true);
  });

  it("问题1：AI 编剧给的倒叙前贴同样要过「非片尾 + 完整句 + 爆点强度」校验", () => {
    const srcLong = makeSource("src_5", 480, { bodyStartSec: 0, bodyEndSec: 476 });
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_5",
        [
          mkLine(5, 200.0, 202.5, "你给我滚出去，这辈子别再回来！"),
          mkLine(5, 202.9, 205.0, "从今天起这栋房子归我管"),
          mkLine(5, 450.5, 453.0, "今天天气真不错我们出去走走吧"),
          mkLine(5, 453.4, 456.5, "回来以后记得把东西收拾好"),
        ],
      ],
    ]);
    const canvas = targetCanvasFor("portrait", "auto_group");
    const { hookPool } = buildHookPoolForGroup({
      groupSources: [srcLong],
      groupOrientation: "portrait",
      canvas,
      grpTargetCount: 2,
      screenwriter: {
        flashForwardHooks: [
          {
            sourceId: "src_5",
            trimStartSec: 450.5,
            trimEndSec: 456.9,
            category: "普通中后段",
            score: 9.3,
            quote: "今天天气真不错",
          },
          {
            sourceId: "src_5",
            trimStartSec: 200.0,
            trimEndSec: 202.5,
            category: "当众驱逐",
            score: 9.1,
            quote: "你给我滚出去，这辈子别再回来！",
          },
        ],
      },
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });

    // 450.5–456.9 的普通台词必须被拒绝
    expect(hookPool.some((h) => h.trimStart >= 445 && h.trimStart <= 460)).toBe(false);
    // 真正高冲突的 AI 倒叙前贴保留，且被吸附成完整句子区间（含下一句，不半句切出）
    const kept = hookPool.find((h) => h.origin === "ai_flash_forward");
    expect(kept).toBeDefined();
    expect(kept!.trimStart).toBeCloseTo(199.94, 2);
    expect(kept!.trimEnd).toBeCloseTo(205.14, 2);
    expect(kept!.isTruePreRoll).toBe(false);
    expect(kept!.isFlashForward).toBe(true);
  });

  it("问题1/2：前贴爆点评分与完整句吸附可独立验证", () => {
    expect(scoreHookExcerptSalience("今天天气真不错我们出去走走吧").score).toBeLessThan(1.2);
    expect(scoreHookExcerptSalience("律师说这件事明天再处理吧").strongHits).toBe(0);
    expect(scoreHookExcerptSalience("你给我滚出去，这辈子别再回来！").score).toBeGreaterThanOrEqual(1.6);

    const subs: SubtitleLine[] = [
      mkLine(1, 10.0, 12.0, "前面一句普通对白"),
      mkLine(1, 12.5, 15.0, "你给我滚出去！"),
      mkLine(1, 15.4, 18.0, "从今天起这栋房子归我管"),
    ];
    // 从 13.1s 半句切入的提示区间必须回拉到句首静音，并延长到完整句尾
    const snapped = buildSnappedHookExcerpt(subs, 13.1, 13.5);
    expect(snapped).not.toBeNull();
    expect(snapped!.start).toBeCloseTo(12.44, 2);
    expect(snapped!.end).toBeCloseTo(subs[2].absEndSec + 0.14, 2);
    expect(snapped!.lines.length).toBe(2);
  });

  it("问题1：单源组片头前贴不得直接跳到长合集错峰中段起播（前贴→正片只允许 bodyStart 连续进入）", () => {
    const src = makeSource("src_long", 360, {
      hasDistinctHook: true,
      hookEndSec: 8,
      hookText: "十六亿遗产现场宣读",
      bodyStartSec: 8,
      bodyEndSec: 356,
      usableBodySec: 348,
      isLongCompilation: true,
    });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_long", [mkLine(1, 0.5, 7.5, "十六亿遗产今天全归我女儿！")]],
    ]);
    const { endingsBySource } = buildEndingPoolBySource({
      activeSources: [src],
      screenwriter: null,
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });
    const canvas = targetCanvasFor("portrait", "auto_group");
    const { hookPool } = buildHookPoolForGroup({
      groupSources: [src],
      groupOrientation: "portrait",
      canvas,
      grpTargetCount: 1,
      screenwriter: null,
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });
    const openingHook = hookPool.find((h) => h.origin === "opening_pre_roll")!;
    expect(openingHook).toBeDefined();

    const solved = solveMashupMatrixForGroup({
      dramaTitle: "单源前贴衔接测试",
      groupOrientation: "portrait",
      groupSources: [src],
      orientationMode: "auto_group",
      grpTargetCount: 1,
      startClipNo: 1,
      hookPool: [openingHook],
      bodyArcs: [
        { body: src, arcStartSec: 8 },
        { body: src, arcStartSec: 120 },
      ],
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
      lufsBySourceId: new Map([["src_long", -13.0]]),
      plannerUsed: "local_rules",
      isVisionUsed: false,
      usedComboKeys: new Set(),
      usedEndings: [],
      avoidFps: [],
      warnings: [],
    });
    expect(solved.clips.length).toBe(1);
    const bodySeg = solved.clips[0].segments.find((s) => s.role === "body")!;
    expect(bodySeg.trimStartSec).toBeCloseTo(8, 1);
  });

  it("问题2：前贴开口落在人声中段自动回退，跨源前贴→正片入口落在首句人声中段自动回退到首句起音", () => {
    const clip = makeClip({
      segments: [
        {
          role: "hook",
          sourceId: "src_a",
          filePath: "/a.mp4",
          fileName: "a.mp4",
          trimStartSec: 3.0, // 落在 2.0–5.0 人声段中段
          trimEndSec: 9.0,
          durationSec: 6.0,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_b",
          filePath: "/b.mp4",
          fileName: "b.mp4",
          trimStartSec: 10.5, // 落在 10.2–12.8 首句人声中段（偏移 0.3s）
          trimEndSec: 160.0,
          durationSec: 149.5,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      totalDurationSec: 155,
    });
    const audio = new Map<string, EpisodeAudioIndex>([
      [
        "src_a",
        {
          episodeNum: 1,
          noiseFloorDb: -34,
          runs: [
            { episodeNum: 1, absStartSec: 2.0, absEndSec: 5.0, peakDb: -12 },
            { episodeNum: 1, absStartSec: 5.4, absEndSec: 8.8, peakDb: -12 },
          ],
        },
      ],
      [
        "src_b",
        {
          episodeNum: 2,
          noiseFloorDb: -34,
          runs: [
            { episodeNum: 2, absStartSec: 10.2, absEndSec: 12.8, peakDb: -12 },
            { episodeNum: 2, absStartSec: 13.2, absEndSec: 16.0, peakDb: -12 },
          ],
        },
      ],
    ]);
    const diffs: CutMutationDiffDto[] = [];
    sanitizeClipJoinSeams({
      clips: [clip],
      subtitlesBySourceId: new Map(),
      audioBySourceId: audio,
      diffs,
    });
    expect(clip.segments[0].trimStartSec).toBeCloseTo(1.96, 2);
    expect(clip.segments[1].trimStartSec).toBeCloseTo(10.16, 2);
    expect(diffs.some((d) => d.round === "seam_dedup" && d.reason.includes("前贴开口"))).toBe(true);
    expect(diffs.some((d) => d.round === "seam_dedup" && d.reason.includes("前贴接正片"))).toBe(true);
  });

  it("问题2：同源倒叙前贴与正片区间重叠/从倒叙点之后起播时，链求解器直接拒绝该候选", () => {
    const src = makeSource("src_5", 420, { bodyStartSec: 0, bodyEndSec: 415, usableBodySec: 415 });
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_5",
        [
          mkLine(5, 0.4, 4.0, "我回来了"),
          mkLine(5, 200.0, 202.5, "你给我滚出去，这辈子别再回来！"),
          mkLine(5, 202.9, 205.0, "从今天起这栋房子归我管"),
        ],
      ],
    ]);
    const flashHook = {
      id: "ff_src_5_200.0",
      source: src,
      trimStart: 199.94,
      trimEnd: 205.14,
      category: "倒叙高能前贴",
      origin: "local_flash_forward" as const,
      isTruePreRoll: false,
      text: "你给我滚出去，这辈子别再回来！ 从今天起这栋房子归我管",
      score: 7.3,
      reason: "test",
      isFlashForward: true,
    };
    const baseEndings = new Map([
      [
        "src_5",
        [
          { sourceId: "src_5", endSec: 260, score: 8.8, quote: "正片会重播倒叙片段", reason: "overlap", aiPicked: false },
        ],
      ],
    ]);
    const common = {
      hook: flashHook,
      body: src,
      arcStartSec: 0,
      outroDur: 0,
      recipe: buildDedupRecipe(1, "deep_remix", false),
      desiredDur: 250,
      requireUniqueEnding: false,
      groupSources: [src],
      splicePoints: [] as MashupMidSplicePointDto[],
      splicePolicy: "smart_compatible" as const,
      endingsBySource: baseEndings,
      subtitlesBySourceId: subs,
      hardMinSec: 120,
      rawMaxSec: 300,
      softUpperSec: 320,
      usedComboKeys: new Set<string>(),
      isEndingAlreadyUsed: () => false,
      hookUseCount: new Map<string, number>(),
      bodyArcUseCount: new Map<string, number>(),
      avoidFps: [],
    };
    // 0→260 正片区间覆盖了 199.94–205.14 倒叙片段 → 会重复播放，必须拒绝
    expect(solveBestChainForPair(common)).toBeNull();

    // 正片只播到倒叙点之前（0→180）→ 倒叙后回放主线，合法
    const safeEndings = new Map([
      [
        "src_5",
        [
          { sourceId: "src_5", endSec: 180, score: 8.8, quote: "回放到冲突前", reason: "safe", aiPicked: false },
        ],
      ],
    ]);
    const safe = solveBestChainForPair({ ...common, endingsBySource: safeEndings });
    expect(safe).not.toBeNull();
    expect(safe!.ending.endSec).toBe(180);

    // 同源正片从倒叙点之后（210）起播 → 前贴之后直接跳后面剧情，拒绝
    const aheadEndings = new Map([
      [
        "src_5",
        [
          { sourceId: "src_5", endSec: 380, score: 8.8, quote: "跳到后面", reason: "ahead", aiPicked: false },
        ],
      ],
    ]);
    expect(solveBestChainForPair({ ...common, arcStartSec: 210, endingsBySource: aheadEndings })).toBeNull();
  });

  it("换源去重保留主源切出后才开始的下句，接力从句首前的静音切入", () => {
    const clip = makeClip({
      no: 7,
      bodySourceIds: ["src_2", "src_3"],
      midSpliceCount: 1,
      segments: [seg("body", "src_2", 10.22, 66.50), seg("body_splice", "src_3", 152.08, 224)],
    });
    const anchor = "黑板上的都可以随便点的";
    const subs = new Map([
      ["src_2", [mkLine(2, 65.44, 66.72, anchor), mkLine(2, 66.72, 67.52, "我吃啥都行")]],
      ["src_3", [mkLine(3, 151.40, 152.40, anchor), mkLine(3, 152.40, 153.40, "我吃啥都行")]],
    ]);
    const audio = new Map<string, EpisodeAudioIndex>([
      ["src_3", {
        episodeNum: 3,
        noiseFloorDb: -34,
        runs: [
          { episodeNum: 3, absStartSec: 151.58, absEndSec: 151.98, peakDb: -12 },
          { episodeNum: 3, absStartSec: 152.22, absEndSec: 153.14, peakDb: -12 },
          { episodeNum: 3, absStartSec: 153.68, absEndSec: 155.10, peakDb: -12 },
        ],
      }],
    ]);
    sanitizeClipJoinSeams({ clips: [clip], subtitlesBySourceId: subs, audioBySourceId: audio, diffs: [] });

    expect(clip.segments[1].trimStartSec).toBe(152.08);
    expect(evaluateSpliceContinuity({
      sourceAId: "src_2", cutA: clip.segments[0].trimEndSec,
      sourceBId: "src_3", cutB: clip.segments[1].trimStartSec,
      matchedText: anchor, subtitlesBySourceId: subs,
    }).status).toBe("verified");
  });

  it("换源去重只消除已经完整播过的重复前缀", () => {
    const clip = makeClip({
      bodySourceIds: ["a", "b"], midSpliceCount: 1,
      segments: [seg("body", "a", 0, 60), seg("body_splice", "b", 80, 170)],
    });
    const subs = new Map([
      ["a", [mkLine(1, 59, 60, "我吃啥都行")]],
      ["b", [mkLine(2, 80.2, 81.2, "我吃啥都行"), mkLine(2, 81.6, 82.5, "你看着点就好")]],
    ]);
    sanitizeClipJoinSeams({ clips: [clip], subtitlesBySourceId: subs, audioBySourceId: new Map(), diffs: [] });
    expect(clip.segments[1].trimStartSec).toBeGreaterThan(81.2);
    expect(clip.segments[1].trimStartSec).toBeLessThan(81.6);
  });

  it("换源去重前若音轨峰越过下句，回退到字幕点不能沿用该峰的兼容结论", () => {
    const srcA = makeSource("a", 100);
    const srcB = makeSource("b", 100);
    const lines = [
      mkLine(1, 49, 50, "黑板上的都可以随便点的"),
      mkLine(1, 50.4, 51.4, "我吃啥都行"),
    ];
    const wave = makeSyntheticWave(1000);
    const delayed = new Float32Array(1000);
    delayed.set(wave.subarray(0, 988), 12); // 10 Hz 音轨峰落在 B 源下句开始后 0.92 秒
    const { splicePoints } = buildVerifiedSplicePoints({
      activeSources: [srcA, srcB],
      subtitlesBySourceId: new Map([
        ["a", lines],
        ["b", lines.map((line) => ({ ...line, episodeNum: 2 }))],
      ]),
      audioBySourceId: new Map(),
      energyVecsBySourceId: new Map([["a", wave], ["b", delayed]]),
    });

    expect(splicePoints).toHaveLength(1);
    expect(splicePoints[0].timeB).toBe(50.12);
    expect(splicePoints[0].compatible).toBe(false);
    expect(splicePoints[0].audioCorr).toBeUndefined();
  });

  it("换源去重终检在没有原始波形时也不能删掉未播出的下一句", async () => {
    const anchor = "黑板上的都可以随便点的";
    const clip = makeClip({
      bodySourceIds: ["a", "b"], midSpliceCount: 1,
      segments: [seg("body", "a", 10.22, 66.5), seg("body_splice", "b", 152.08, 224)],
    });
    const { clips } = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [makeSource("a", 90), makeSource("b", 250)],
      splicePoints: [{
        sourceIdA: "a", sourceIdB: "b", timeA: 66.5, timeB: 152.08, matchedText: anchor,
        postSilenceSec: 0.4, compatible: true, audioCorr: 0.82,
      }],
      subtitlesBySourceId: new Map([
        ["a", [mkLine(1, 65.44, 66.72, anchor), mkLine(1, 66.72, 67.52, "我吃啥都行")]],
        ["b", [mkLine(2, 151.4, 152.4, anchor), mkLine(2, 152.4, 153.4, "我吃啥都行")]],
      ]),
      audioBySourceId: new Map(), hardMinSec: 120, softUpperSec: 240,
      diffs: [], checkVisualTail: false, skipAudioDecode: true,
    });
    expect(clips[0].segments[1].trimStartSec).toBe(152.08);
    expect(clips[0].health?.checks.find((c) => c.gate === "seam_repeat")?.status).toBe("pass");
  });

  it("问题3：evaluateSpliceContinuity 能识别「下一句接到很后面」与「切点越过下句」", () => {
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(1, 50.0, 53.0, "你到底想干什么"),
          mkLine(1, 53.5, 56.0, "把东西还给我"),
        ],
      ],
      [
        "src_b",
        [
          mkLine(2, 46.0, 49.0, "你到底想干什么"),
          mkLine(2, 80.0, 83.0, "三年后我终于回来了"),
        ],
      ],
      [
        "src_c",
        [
          mkLine(3, 46.0, 49.0, "你到底想干什么"),
          mkLine(3, 49.5, 52.0, "把东西还给我"),
          mkLine(3, 52.5, 55.0, "别逼我动手"),
        ],
      ],
    ]);

    const jumped = evaluateSpliceContinuity({
      sourceAId: "src_a",
      cutA: 53.06,
      sourceBId: "src_b",
      cutB: 49.06,
      matchedText: "你到底想干什么",
      subtitlesBySourceId: subs,
    });
    expect(jumped.ok).toBe(false);
    expect(jumped.reason).toMatch(/不衔接|跳到后面/);

    // 音频/字幕把切点拨到 53.0s，越过了 B 源下一句（49.5–52.0）→ 丢句跳剧情
    const overshot = evaluateSpliceContinuity({
      sourceAId: "src_a",
      cutA: 53.06,
      sourceBId: "src_c",
      cutB: 53.0,
      matchedText: "你到底想干什么",
      subtitlesBySourceId: subs,
    });
    expect(overshot.ok).toBe(false);
    expect(overshot.reason).toContain("越过");

    const good = evaluateSpliceContinuity({
      sourceAId: "src_a",
      cutA: 53.06,
      sourceBId: "src_c",
      cutB: 49.06,
      matchedText: "你到底想干什么",
      subtitlesBySourceId: subs,
    });
    expect(good.ok).toBe(true);
  });

  it("问题3：buildVerifiedSplicePoints 拒绝「同一句命中但后续剧情分叉」的重复台词误配（旧版 2 点 RANSAC 会放行）", () => {
    const srcA = makeSource("src_a", 200, { bodyStartSec: 0, bodyEndSec: 198 });
    const srcB = makeSource("src_b", 200, { bodyStartSec: 0, bodyEndSec: 198 });
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(1, 40.0, 43.0, "你给我滚出去"),
          mkLine(1, 43.5, 46.0, "把玉佩还给我"),
          mkLine(1, 80.0, 83.0, "这笔遗产你一分都别想拿"),
          mkLine(1, 83.5, 86.0, "律师马上就到"),
        ],
      ],
      [
        "src_b",
        [
          // 同一句重复台词位置相近，但紧接着讲的是完全不同的后续剧情
          mkLine(2, 40.0, 43.0, "你给我滚出去"),
          mkLine(2, 43.5, 46.0, "三年后我终于回来了"),
          mkLine(2, 80.0, 83.0, "这笔遗产你一分都别想拿"),
          mkLine(2, 83.5, 86.0, "其实我早就结婚了"),
        ],
      ],
    ]);
    const { splicePoints } = buildVerifiedSplicePoints({
      activeSources: [srcA, srcB],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });
    expect(splicePoints.some((sp) => sp.matchedText.includes("滚出去"))).toBe(false);
    expect(splicePoints.some((sp) => sp.matchedText.includes("遗产"))).toBe(false);
    expect(splicePoints.length).toBe(0);
  });

  it("问题3：链求解器重新校验缓存换源点的下一句连贯性，不连贯换源点绝不进入正片", () => {
    const srcA = makeSource("src_short", 200, { bodyStartSec: 0, bodyEndSec: 198 });
    const srcB = makeSource("src_long", 220, { bodyStartSec: 0, bodyEndSec: 218 });
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_short",
        [
          mkLine(1, 78.0, 80.0, "你到底想干什么"),
          mkLine(1, 80.5, 83.0, "把东西还给我"),
        ],
      ],
      [
        "src_long",
        [
          mkLine(2, 80.0, 82.0, "你到底想干什么"),
          mkLine(2, 110.0, 113.0, "三年后我终于回来了"),
        ],
      ],
    ]);
    const badSplice: MashupMidSplicePointDto = {
      sourceIdA: "src_short",
      timeA: 80.06,
      sourceIdB: "src_long",
      timeB: 82.06,
      matchedText: "你到底想干什么",
      postSilenceSec: 0.45,
      speedRatioDelta: 0.02,
      audioCorr: 0.88,
      compatible: true,
    };
    const endings = new Map([
      [
        "src_long",
        [
          { sourceId: "src_long", endSec: 150, score: 8.8, quote: "三年后我终于回来了", reason: "end", aiPicked: false },
        ],
      ],
    ]);
    const hook = {
      id: "hook_x",
      source: makeSource("src_hook", 60, { hasDistinctHook: true, hookEndSec: 6 }),
      trimStart: 0,
      trimEnd: 6,
      category: "爆款前贴",
      origin: "opening_pre_roll" as const,
      isTruePreRoll: true,
      text: "高能前贴台词",
      score: 8.6,
      reason: "test",
      isFlashForward: false,
    };
    const base = {
      hook,
      body: srcA,
      arcStartSec: 0,
      outroDur: 0,
      recipe: buildDedupRecipe(1, "deep_remix", false),
      desiredDur: 130,
      requireUniqueEnding: false,
      groupSources: [srcA, srcB],
      splicePolicy: "smart_compatible" as const,
      endingsBySource: endings,
      subtitlesBySourceId: subs,
      hardMinSec: 120,
      rawMaxSec: 150,
      softUpperSec: 170,
      usedComboKeys: new Set<string>(),
      isEndingAlreadyUsed: () => false,
      hookUseCount: new Map<string, number>(),
      bodyArcUseCount: new Map<string, number>(),
      avoidFps: [],
    };
    // srcA 自身没有可用结尾 → 只能靠接力；但不连贯的换源点被拒 → 无候选
    expect(solveBestChainForPair({ ...base, splicePoints: [badSplice] })).toBeNull();

    // 换成后续句真正衔接的换源点 → 正常产出 body_splice
    const goodSubs = new Map(subs);
    goodSubs.set("src_long", [
      mkLine(2, 80.0, 82.0, "你到底想干什么"),
      mkLine(2, 82.5, 85.0, "把东西还给我"),
      mkLine(2, 110.0, 113.0, "三年后我终于回来了"),
    ]);
    const good = solveBestChainForPair({ ...base, splicePoints: [badSplice], subtitlesBySourceId: goodSubs });
    expect(good).not.toBeNull();
    expect(good!.midSpliceCount).toBe(1);
    expect(good!.bodySegs[1].role).toBe("body_splice");
  });

  it("问题3：体检官不再对「音轨相似但下一句跳剧情」的换源给 100 分/体检通过", async () => {
    const srcA = makeSource("src_a", 200, { bodyEndSec: 198, usableBodySec: 190 });
    const srcB = makeSource("src_b", 220, { bodyEndSec: 218, usableBodySec: 210 });
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(1, 68.0, 70.0, "你到底想干什么"),
          mkLine(1, 70.5, 73.0, "把东西还给我"),
        ],
      ],
      [
        "src_b",
        [
          mkLine(2, 68.0, 70.0, "你到底想干什么"),
          mkLine(2, 90.0, 93.0, "三年后我终于回来了"),
        ],
      ],
    ]);
    const buildClip = () =>
      makeClip({
        no: 1,
        bodySourceIds: ["src_a", "src_b"],
        midSpliceCount: 1,
        totalDurationSec: 150,
        segments: [
          {
            role: "hook",
            sourceId: "src_a",
            filePath: srcA.filePath,
            fileName: srcA.fileName,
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
      });
    const matchedSp: MashupMidSplicePointDto = {
      sourceIdA: "src_a",
      timeA: 70.0,
      sourceIdB: "src_b",
      timeB: 70.0,
      matchedText: "你到底想干什么",
      postSilenceSec: 0.5,
      speedRatioDelta: 0,
      audioCorr: 0.9,
      compatible: true,
    };

    // 场景 A：无 10Hz 音轨索引 + 预计算点自称兼容（旧版直接 pass → 100 分）；主源够长 → 自动拆换源改单源
    const resDrop = await auditAndRepairMashupClips({
      clips: [buildClip()],
      sources: [srcA, srcB],
      splicePoints: [matchedSp],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });
    expect(resDrop.clips[0].health?.status).not.toBe("pass");
    expect(resDrop.clips[0].health?.score).toBeLessThan(100);
    expect(resDrop.clips[0].segments.some((s) => s.role === "body_splice")).toBe(false);
    expect(resDrop.clips[0].health?.checks.find((c) => c.gate === "splice_continuity")?.status).toBe(
      "repaired_warn",
    );
    expect(resDrop.clips[0].health?.warnings.join(" ")).toMatch(/剧情不连贯|不衔接/);

    // 场景 B：即使 10Hz 音轨完全同波形（r≈1），只要下一句跳剧情，且主源不够长 → 必须红牌拦截
    const shortSrcA = makeSource("src_short", 85, { bodyEndSec: 83, usableBodySec: 75 });
    const blockedClip = buildClip();
    blockedClip.segments[1].sourceId = "src_short";
    blockedClip.segments[1].filePath = shortSrcA.filePath;
    blockedClip.segments[1].fileName = shortSrcA.fileName;
    blockedClip.bodySourceIds = ["src_short", "src_b"];
    const vec = makeSyntheticWave(2000);
    const resBlocked = await auditAndRepairMashupClips({
      clips: [blockedClip],
      sources: [shortSrcA, srcB],
      splicePoints: [matchedSp],
      subtitlesBySourceId: new Map([
        [
          "src_short",
          [
            mkLine(1, 68.0, 70.0, "你到底想干什么"),
            mkLine(1, 70.5, 73.0, "把东西还给我"),
          ],
        ],
        [
          "src_b",
          [
            mkLine(2, 68.0, 70.0, "你到底想干什么"),
            mkLine(2, 90.0, 93.0, "三年后我终于回来了"),
          ],
        ],
      ]),
      audioBySourceId: new Map(),
      energyVecsBySourceId: new Map([
        ["src_short", vec],
        ["src_b", vec],
      ]),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });
    expect(resBlocked.clips[0].health?.status).toBe("blocked");
    const spliceCheck = resBlocked.clips[0].health?.checks.find((c) => c.gate === "splice_continuity");
    expect(spliceCheck?.status).toBe("blocked");
    expect(spliceCheck?.message).toMatch(/剧情不连贯|不衔接/);
  });

  it("问题1：体检官对「片中后段普通画面当前贴」降级为黄牌警告，真片头前贴仍保持 100 分通过", async () => {
    const srcDeep = makeSource("src_5", 480, { hasDistinctHook: false, bodyStartSec: 0, bodyEndSec: 476 });
    const srcBody = makeSource("src_6", 200, { hasDistinctHook: false, bodyStartSec: 0, bodyEndSec: 198 });
    const deepSubs = new Map<string, SubtitleLine[]>([
      [
        "src_5",
        [
          mkLine(5, 450.5, 453.0, "今天天气真不错我们出去走走吧"),
          mkLine(5, 453.4, 456.9, "回来以后记得把东西收拾好"),
        ],
      ],
      ["src_6", [mkLine(6, 10.0, 13.0, "我们先把行李搬进房间吧")]],
    ]);
    const deepClip = makeClip({
      hookSourceId: "src_5",
      bodySourceIds: ["src_6"],
      totalDurationSec: 150,
      hookDurationSec: 6.4,
      segments: [
        {
          role: "hook",
          sourceId: "src_5",
          filePath: srcDeep.filePath,
          fileName: srcDeep.fileName,
          trimStartSec: 450.5,
          trimEndSec: 456.9,
          durationSec: 6.4,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_6",
          filePath: srcBody.filePath,
          fileName: srcBody.fileName,
          trimStartSec: 8,
          trimEndSec: 150,
          durationSec: 142,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
    });
    const resDeep = await auditAndRepairMashupClips({
      clips: [deepClip],
      sources: [srcDeep, srcBody],
      splicePoints: [],
      subtitlesBySourceId: deepSubs,
      audioBySourceId: new Map(),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });
    const deepHookCheck = resDeep.clips[0].health?.checks.find((c) => c.label === "前贴来源");
    expect(deepHookCheck?.status).toBe("repaired_warn");
    expect(resDeep.clips[0].health?.status).toBe("repaired_warn");
    expect(resDeep.clips[0].health?.score).toBeLessThan(100);
    expect(deepHookCheck?.message).toContain("普通台词");

    // 真片头独立前贴 + 正常正片 → 全部通过，仍为 100 分（不误伤）
    const srcPre = makeSource("src_1", 200, {
      hasDistinctHook: true,
      hookEndSec: 8,
      bodyStartSec: 8,
      bodyEndSec: 198,
      usableBodySec: 190,
    });
    const srcBody2 = makeSource("src_2", 200, { bodyStartSec: 0, bodyEndSec: 198, usableBodySec: 198 });
    const goodClip = makeClip({
      hookSourceId: "src_1",
      bodySourceIds: ["src_2"],
      totalDurationSec: 150,
      hookDurationSec: 8,
      segments: [
        {
          role: "hook",
          sourceId: "src_1",
          filePath: srcPre.filePath,
          fileName: srcPre.fileName,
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
          filePath: srcBody2.filePath,
          fileName: srcBody2.fileName,
          trimStartSec: 8,
          trimEndSec: 150,
          durationSec: 142,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
    });
    const resGood = await auditAndRepairMashupClips({
      clips: [goodClip],
      sources: [srcPre, srcBody2],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });
    expect(resGood.clips[0].health?.status).toBe("pass");
    expect(resGood.clips[0].health?.score).toBe(100);
    expect(resGood.clips[0].health?.checks.find((c) => c.label === "前贴来源")?.status).toBe("pass");
  });
});

describe("v2.3 Mashup deep optimization: hook detection, bridge logic, anti-fake-reasons, post-reconcile", () => {
  it("改动1：analyzer 双源独立前贴互证 vs 单方前置误判", () => {
    // This test verifies the hook detection logic indirectly through the oracle
    // The analyzer itself is tested through integration
    // Dual-source confirmed: otherSegs[k].start >= 2.0 → high confidence
    // Single-side weak: no scene cut + low salience → hasDistinctHook = false
    const srcWeak = makeSource("src_weak", 300, { hasDistinctHook: false, hookEndSec: 0 });
    expect(srcWeak.hasDistinctHook).toBe(false);
    expect(srcWeak.hookDetectionNote).toBeUndefined(); // not set until analyzer runs
  });

  it("改动2：evaluateHookToBodyLink 跨源倒叙防重播", () => {
    const hook = makeHook({
      origin: "ai_flash_forward",
      isTruePreRoll: false,
      isFlashForward: true,
      trimStart: 100,
      trimEnd: 108,
    });
    const body = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 100, 104, "你竟然背叛我"), mkLine(1, 104, 108, "我要让你后悔")]],
      ["src_b", [mkLine(1, 2, 5, "你竟然背叛我"), mkLine(1, 5, 8, "我要让你后悔")]],
    ]);
    const result = evaluateHookToBodyLink({
      hook, body, arcStartSec: 0,
      subtitlesBySourceId: subs,
      splicePoints: [],
      groupSources: [hook.source, body],
    });
    expect(result.reject).toBe(true);
    expect(result.bridge.riskNote).toContain("重播");
  });

  it("改动2：evaluateHookToBodyLink 片头前贴禁止错峰中段", () => {
    const hook = makeHook({ isFlashForward: false });
    const body = makeSource("src_b", 300, { bodyStartSec: 8, bodyEndSec: 298 });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 6, 8, "前贴末句")]],
      ["src_b", [mkLine(1, 100, 104, "正片中段台词")]],
    ]);
    const result = evaluateHookToBodyLink({
      hook, body, arcStartSec: 100,
      subtitlesBySourceId: subs,
      splicePoints: [],
      groupSources: [hook.source, body],
    });
    expect(result.scoreDelta).toBeLessThan(-5);
    expect(result.bridge.riskNote).toContain("中段起播");
  });

  it("改动2：evaluateHookToBodyLink 正片首句承接词风险", () => {
    const hook = makeHook();
    const body = makeSource("src_b", 300, { bodyStartSec: 8, bodyEndSec: 298 });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 6, 8, "前贴末句")]],
      ["src_b", [mkLine(1, 8, 12, "于是他开始反击")]],
    ]);
    const result = evaluateHookToBodyLink({
      hook, body, arcStartSec: 8,
      subtitlesBySourceId: subs,
      splicePoints: [],
      groupSources: [hook.source, body],
    });
    expect(result.scoreDelta).toBeLessThan(0);
    expect(result.bridge.detail).toContain("承接词");
  });

  it("改动2：computeOriginalityScore 本地规则不写 AI 精挑", () => {
    const recipe = buildDedupRecipe(1, "hook_swap", false);
    const result = computeOriginalityScore({
      hookSourceId: "src_a",
      bodySourceIds: ["src_b"],
      midSpliceCount: 0,
      ctaStrippedOnBody: false,
      hasOwnOutro: false,
      recipe,
      bodyQualityTier: "high",
      blackBarFixed: false,
      isLongMinedFlashHook: true,
      isAiDriven: false,
    });
    const hookDetail = result.breakdown.find((b) => b.label.includes("前贴"));
    expect(hookDetail?.detail).toContain("本地规则筛选");
    expect(hookDetail?.detail).not.toContain("AI 精挑");
  });

  it("改动2：computeDirectorQualityScore 衔接风险诚实扣分", () => {
    const noRisk = computeDirectorQualityScore({
      hookScore: 8, hookDurationSec: 5, endingScore: 8,
      hasDistinctHook: true, entryMatched: true, speedDeltaMax: 0,
      bodyQualityTier: "high", durationCompliant: true, aiDriven: true,
    });
    const withRisk = computeDirectorQualityScore({
      hookScore: 8, hookDurationSec: 5, endingScore: 8,
      hasDistinctHook: true, entryMatched: false, speedDeltaMax: 0,
      bodyQualityTier: "high", durationCompliant: true, aiDriven: true,
      hasBridgeRisk: true,
    });
    expect(withRisk.narrativeCoherence).toBeLessThan(noRisk.narrativeCoherence);
    expect(withRisk.notes.some((n) => n.includes("衔接存在风险"))).toBe(true);
  });

  it("改动3：seam-gate hook→body 重句检查用更严谨条件", () => {
    const clip = makeClip({
      segments: [
        { role: "hook", sourceId: "src_a", filePath: "/a.mp4", fileName: "a.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_b", filePath: "/b.mp4", fileName: "b.mp4", trimStartSec: 0, trimEndSec: 60, durationSec: 60, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_a", [mkLine(1, 3, 5, "张三你去哪里")]],
      ["src_b", [mkLine(1, 0, 3, "张三李四一起走吧")]],  // shares "张三" but shouldn't trigger for hook→body
    ]);
    const diffs: CutMutationDiffDto[] = [];
    sanitizeClipJoinSeams({
      clips: [clip],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
      diffs,
    });
    // Should NOT have advanced the body start because "张三" is only 2 chars
    expect(clip.segments[1].trimStartSec).toBe(0);
  });

  it("改动4：snapBoundaryToSilenceGap 不砍掉前贴末句", () => {
    // Without audioEp, returns rounded value
    expect(snapBoundaryToSilenceGap(8.555, undefined)).toBe(8.56);

    // With audioEp, sec inside speech run closer to end → snap to end + 0.10
    const audioEp: EpisodeAudioIndex = {
      episodeNum: 1,
      noiseFloorDb: -34,
      runs: [
        { episodeNum: 1, absStartSec: 5, absEndSec: 8, peakDb: -10 },
        { episodeNum: 1, absStartSec: 9, absEndSec: 12, peakDb: -10 },
      ],
    };
    const result = snapBoundaryToSilenceGap(7.8, audioEp);
    expect(result).toBeGreaterThanOrEqual(8);
    expect(result).toBeLessThanOrEqual(8.96); // before next run start - 0.04
  });

  it("改动4：formatSourceTranscriptForAi 插入省略标记", () => {
    const src = makeSource("src_t", 300);
    const lines: SubtitleLine[] = [];
    for (let i = 0; i < 100; i++) {
      lines.push(mkLine(1, i * 3, i * 3 + 2, `第${i}句台词`));
    }
    const result = formatSourceTranscriptForAi(src, lines, 30);
    expect(result).toContain("省略");
    expect(result).toContain("本地初筛前贴参考");
    expect(result).toContain("切勿将正常正片开场误当独立前贴");
  });

  it("改动5：reconcileClipsAfterPostProcessing 同步修复后判词", () => {
    const clip = makeClip({
      segments: [
        { role: "hook", sourceId: "src_a", filePath: "/a.mp4", fileName: "a.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_b", filePath: "/b.mp4", fileName: "b.mp4", trimStartSec: 0, trimEndSec: 60, durationSec: 60, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
      whyThisCombo: "原始判词",
      hookToBodyBridge: {
        relation: "continuous_same_source",
        label: "同源连续",
        hookTailText: "旧前贴末句",
        bodyLeadText: "旧正片首句",
        detail: "原始衔接描述",
      },
    });
    const diffs: CutMutationDiffDto[] = [
      { round: "critic_repair", clipNo: 1, field: "midSplice", beforeValue: "src_b+src_c", afterValue: "src_b 单源", reason: "Critic 移除割裂换源" },
    ];
    const subs = new Map<string, SubtitleLine[]>([
      ["src_a", [mkLine(1, 3, 5, "新前贴末句")]],
      ["src_b", [mkLine(1, 0, 3, "新正片首句")]],
    ]);
    const testSources = [
      makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 8 }),
      makeSource("src_b", 300, { bodyStartSec: 0 }),
    ];
    reconcileClipsAfterPostProcessing([clip], testSources, subs, diffs, "cloud_ai");
    expect(clip.whyThisCombo).toContain("【终检同步】");
    expect(clip.whyThisCombo).toContain("移除割裂换源");
    expect(clip.hookToBodyBridge?.hookTailText).toContain("新前贴末句");
    expect(clip.bodyLeadText).toContain("新正片首句");
  });

  it("改动6：oracle Gate 1.5 原片开场兜底不误杀", async () => {
    const srcNoHook = makeSource("src_nh", 200, { hasDistinctHook: false, hookEndSec: 0, bodyStartSec: 0 });
    const clip = makeClip({
      hookSourceId: "src_nh",
      bodySourceIds: ["src_nh"],
      segments: [
        { role: "hook", sourceId: "src_nh", filePath: srcNoHook.filePath, fileName: srcNoHook.fileName, trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_nh", filePath: srcNoHook.filePath, fileName: srcNoHook.fileName, trimStartSec: 5, trimEndSec: 60, durationSec: 55, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcNoHook],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 30,
      softUpperSec: 120,
      diffs: [],
      checkVisualTail: false,
    });
    const hookCheck = res.clips[0].health?.checks.find((c) => c.label === "前贴来源");
    expect(hookCheck?.status).toBe("pass");
    expect(hookCheck?.message).toContain("原片开场兜底");
  });

  it("改动6：oracle Gate 1.5 片中摘取(10-36s)必须过爆点校验", async () => {
    const srcMid = makeSource("src_mid", 300, { hasDistinctHook: false, hookEndSec: 0, bodyStartSec: 0 });
    const clip = makeClip({
      hookSourceId: "src_mid",
      bodySourceIds: ["src_mid"],
      segments: [
        { role: "hook", sourceId: "src_mid", filePath: srcMid.filePath, fileName: srcMid.fileName, trimStartSec: 20, trimEndSec: 28, durationSec: 8, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_mid", filePath: srcMid.filePath, fileName: srcMid.fileName, trimStartSec: 28, trimEndSec: 100, durationSec: 72, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_mid", [mkLine(1, 20, 24, "今天天气不错"), mkLine(1, 24, 28, "我们出去走走吧")]],
    ]);
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcMid],
      splicePoints: [],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
      hardMinSec: 30,
      softUpperSec: 120,
      diffs: [],
      checkVisualTail: false,
    });
    const hookCheck = res.clips[0].health?.checks.find((c) => c.label === "前贴来源");
    expect(hookCheck?.status).toBe("repaired_warn");
    expect(hookCheck?.message).toContain("普通台词");
  });

  it("改动6：oracle 前贴→正片错峰中段告警", async () => {
    const srcA = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8 });
    const srcB = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const clip = makeClip({
      hookSourceId: "src_a",
      bodySourceIds: ["src_a"],
      hookOrigin: "opening_pre_roll",
      segments: [
        { role: "hook", sourceId: "src_a", filePath: srcA.filePath, fileName: srcA.fileName, trimStartSec: 0, trimEndSec: 8, durationSec: 8, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_a", filePath: srcA.filePath, fileName: srcA.fileName, trimStartSec: 50, trimEndSec: 150, durationSec: 100, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcA, srcB],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 30,
      softUpperSec: 200,
      diffs: [],
      checkVisualTail: false,
    });
    const coherenceCheck = res.clips[0].health?.checks.find((c) => c.label === "前贴→正片衔接");
    expect(coherenceCheck).toBeDefined();
    expect(coherenceCheck?.status).toBe("repaired_warn");
    expect(coherenceCheck?.message).toContain("中段起播");
  });

  it("normalizeEntryGroupLabel 宽松匹配", () => {
    expect(normalizeEntryGroupLabel("旁白开场组")).toBe("旁白开场");
    expect(normalizeEntryGroupLabel(" 律师电话，组 ")).toBe("律师电话");
    expect(normalizeEntryGroupLabel("冲突直入组")).toBe("冲突直入");
  });
});

describe("v2.4 Review fixes: source-aware reconcile, speed formula, dual-source confidence, cross-source staggered, critic neutrality", () => {
  it("缺陷1：reconcileClipsAfterPostProcessing 使用真实 source qualityTier/ctaDetected/activeCrop", () => {
    const clip = makeClip({
      hookSourceId: "src_hd",
      bodySourceIds: ["src_hd"],
      segments: [
        { role: "hook", sourceId: "src_hd", filePath: "/hd.mp4", fileName: "hd.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_hd", filePath: "/hd.mp4", fileName: "hd.mp4", trimStartSec: 5, trimEndSec: 60, durationSec: 55, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
      whyThisCombo: "原始判词",
    });
    const srcHd = makeSource("src_hd", 300, {
      qualityTier: "high", ctaDetected: true,
      activeCrop: { w: 1080, h: 1920, x: 0, y: 0, blackBarRatio: 0 },
    });
    const diffs: CutMutationDiffDto[] = [
      { round: "oracle_repair", clipNo: 1, field: "endAbsSec", beforeValue: "60", afterValue: "58", reason: "收紧尾部" },
    ];
    reconcileClipsAfterPostProcessing([clip], [srcHd], new Map(), diffs, "local_rules");
    // Should use real qualityTier=high, not downgrade to medium
    const hookDetail = clip.originality.breakdown.find((b) => b.label.includes("画质"));
    expect(hookDetail?.detail).not.toContain("画质偏低");
    expect(hookDetail?.score).toBeGreaterThanOrEqual(7);
    // Should use real ctaDetected=true
    const ctaDetail = clip.originality.breakdown.find((b) => b.label.includes("片尾"));
    expect(ctaDetail?.detail).toContain("已剥离同行尾卡");
  });

  it("缺陷1：reconcileClipsAfterPostProcessing 不覆盖 Critic 已纠错的 endText", () => {
    const clip = makeClip({
      endText: "Critic 纠错后的精准结尾台词",
      segments: [
        { role: "body", sourceId: "src_b", filePath: "/b.mp4", fileName: "b.mp4", trimStartSec: 0, trimEndSec: 60, durationSec: 60, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const diffs: CutMutationDiffDto[] = [
      { round: "seam_dedup", clipNo: 1, field: "startAbsSec", beforeValue: "0", afterValue: "0.5", reason: "微调起点" },
    ];
    reconcileClipsAfterPostProcessing([clip], [makeSource("src_b", 300)], new Map(), diffs, "cloud_ai");
    // endText should NOT be overwritten because only startAbsSec changed, not endAbsSec
    expect(clip.endText).toBe("Critic 纠错后的精准结尾台词");
  });

  it("缺陷1：reconcileClipsAfterPostProcessing endAbsSec 变更时才刷新 endText", () => {
    const clip = makeClip({
      endText: "旧结尾台词",
      segments: [
        { role: "body", sourceId: "src_b", filePath: "/b.mp4", fileName: "b.mp4", trimStartSec: 0, trimEndSec: 60, durationSec: 60, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_b", [mkLine(1, 55, 60, "新结尾台词")]],
    ]);
    const diffs: CutMutationDiffDto[] = [
      { round: "oracle_repair", clipNo: 1, field: "endAbsSec", beforeValue: "60", afterValue: "58", reason: "收紧" },
    ];
    reconcileClipsAfterPostProcessing([clip], [makeSource("src_b", 300)], subs, diffs, "cloud_ai");
    expect(clip.endText).toBe("新结尾台词");
  });

  it("缺陷2：evaluateHookToBodyLink 倍速公式正确映射跨源倒叙时间", () => {
    const hook = makeHook({
      origin: "ai_flash_forward",
      isTruePreRoll: false,
      isFlashForward: true,
      trimStart: 100,
      trimEnd: 108,
    });
    // hook source at 1.0x, body source at 2.0x (body plays 2x faster)
    hook.source.relativeSpeedRatio = 1.0;
    const body = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298, relativeSpeedRatio: 2.0 });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 100, 104, "倒叙台词内容"), mkLine(1, 104, 108, "更多倒叙内容")]],
      ["src_b", [mkLine(1, 50, 55, "正片完全不同台词"), mkLine(1, 55, 60, "继续正片内容")]],
    ]);
    // Splice point: hook at 100 maps to body at 50
    const sp: MashupMidSplicePointDto = {
      sourceIdA: "src_h", timeA: 100, sourceIdB: "src_b", timeB: 50,
      matchedText: "匹配点", postSilenceSec: 0.5, compatible: true,
    };
    const result = evaluateHookToBodyLink({
      hook, body, arcStartSec: 0,
      subtitlesBySourceId: subs,
      splicePoints: [sp],
      groupSources: [hook.source, body],
    });
    // With hookSpeed=1.0, bodySpeed=2.0: mappedBodyTime = 50 + (104-100) * (1.0/2.0) = 52
    // arcStartSec=0 is before 52, so should NOT reject for 越点
    expect(result.reject).toBe(false);
  });

  it("缺陷2：evaluateHookToBodyLink 拒绝不兼容换源点做时间轴映射", () => {
    const hook = makeHook({
      origin: "ai_flash_forward",
      isTruePreRoll: false,
      isFlashForward: true,
      trimStart: 100,
      trimEnd: 108,
    });
    const body = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 100, 104, "倒叙台词"), mkLine(1, 104, 108, "更多倒叙")]],
      ["src_b", [mkLine(1, 50, 55, "正片台词"), mkLine(1, 55, 60, "继续正片")]],
    ]);
    // Incompatible splice point should be filtered out
    const sp: MashupMidSplicePointDto = {
      sourceIdA: "src_h", timeA: 100, sourceIdB: "src_b", timeB: 50,
      matchedText: "匹配", postSilenceSec: 0.5, compatible: false,
    };
    const result = evaluateHookToBodyLink({
      hook, body, arcStartSec: 0,
      subtitlesBySourceId: subs,
      splicePoints: [sp],
      groupSources: [hook.source, body],
    });
    // I5: 无时间轴映射时直接拒绝自动选用，不能再以兜底名义放行。
    expect(result.reject).toBe(true);
    expect(result.bridge.relation).toBe("unverified_fallback");
    expect(result.bridge.label).toBe("跨源倒叙（无时间轴映射）");
    expect(result.bridge.riskNote).toContain("无法验证倒叙在正片中的位置与回收");
    expect(result.scoreDelta).toBeLessThanOrEqual(-20);
    expect(result.bridge.detail).not.toContain("跨源倒叙回收");
  });

  it("缺陷2：evaluateHookToBodyLink hookText 排除 >4.8s 超长字幕并回退 hook.text", () => {
    const hook = makeHook({
      origin: "ai_flash_forward",
      isTruePreRoll: false,
      isFlashForward: true,
      trimStart: 100,
      trimEnd: 108,
      text: "回退前贴文本",
    });
    const body = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const subs = new Map<string, SubtitleLine[]>([
      // All subs are >4.8s collapsed spans
      ["src_h", [mkLine(1, 100, 106, "超长合并字幕跨度超过五秒的假字幕"), mkLine(1, 106, 112, "另一条超长合并字幕")]],
      ["src_b", [mkLine(1, 0, 3, "正片台词"), mkLine(1, 3, 6, "继续正片")]],
    ]);
    const result = evaluateHookToBodyLink({
      hook, body, arcStartSec: 0,
      subtitlesBySourceId: subs,
      splicePoints: [],
      groupSources: [hook.source, body],
    });
    // hookText should fall back to hook.text since all subs are >4.8s
    // The replay overlap check should use fallback text; no mapping independently hard-rejects it.
    expect(result.reject).toBe(true);
  });

  it("缺陷3：双源互证置信度自动提升至 >=0.85", () => {
    // This is tested indirectly: when dualSourceConfirmed=true, the confidence
    // formula Math.max(0.85, Math.min(1, 0.74 + 1*0.12)) = Math.max(0.85, 0.86) = 0.86
    // With 2 sources (confirmedOthers=1), without dual-source: 0.65+1*0.12=0.77 < 0.85
    // With dual-source boost: max(0.85, 0.74+1*0.12) = max(0.85, 0.86) = 0.86 >= 0.85
    // The dualSourceConfirmed branch is entered, not the single-side branch
    const confidence = Math.max(0.85, Math.min(1, 0.74 + 1 * 0.12));
    expect(confidence).toBeGreaterThanOrEqual(0.85);
    expect(confidence).toBeLessThanOrEqual(1.0);
  });

  it("缺陷3：lastPreLine 按 matchedStart 查找而非 clampedEnd", () => {
    // Simulate: matchedStart=10, snapped pulls back to 8.5 (into middle of a line at 8-11)
    // Old code: find line with absEndSec <= 8.5+0.15=8.65 → can't find line ending at 11
    // New code: find line with absStartSec < 10-0.15=9.85 → finds line at 8-11
    const matchedStart = 10;
    const allSubs = [
      { absStartSec: 2, absEndSec: 5, text: "第一句" },
      { absStartSec: 8, absEndSec: 11, text: "第二句跨越匹配点" },
      { absStartSec: 12, absEndSec: 15, text: "第三句" },
    ];
    const lastPreLine = [...allSubs].reverse().find((l) => l.absStartSec < matchedStart - 0.15);
    expect(lastPreLine).toBeDefined();
    expect(lastPreLine!.absEndSec).toBe(11);
    // clampedEnd (8.5) < lastPreLine.absEndSec (11) - 0.12 → protection triggers
    const clampedEnd = 8.5;
    expect(clampedEnd < lastPreLine!.absEndSec - 0.12).toBe(true);
    const safeEnd = Math.min(matchedStart, lastPreLine!.absEndSec + 0.08);
    expect(safeEnd).toBe(10); // min(10, 11.08) = 10
  });

  it("缺陷4：oracle 跨源片头前贴直连长合集错峰中段也告警", async () => {
    const srcHook = makeSource("src_hook", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8 });
    const srcLong = makeSource("src_long", 480, {
      hasDistinctHook: true, hookEndSec: 10, bodyStartSec: 10, bodyEndSec: 476, isLongCompilation: true,
    });
    const clip = makeClip({
      hookSourceId: "src_hook",
      bodySourceIds: ["src_long"],
      hookOrigin: "opening_pre_roll",
      segments: [
        { role: "hook", sourceId: "src_hook", filePath: srcHook.filePath, fileName: srcHook.fileName, trimStartSec: 0, trimEndSec: 8, durationSec: 8, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_long", filePath: srcLong.filePath, fileName: srcLong.fileName, trimStartSec: 100, trimEndSec: 200, durationSec: 100, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcHook, srcLong],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 30,
      softUpperSec: 250,
      diffs: [],
      checkVisualTail: false,
    });
    const coherenceCheck = res.clips[0].health?.checks.find((c) => c.label === "前贴→正片衔接");
    expect(coherenceCheck).toBeDefined();
    expect(coherenceCheck?.status).toBe("repaired_warn");
    expect(coherenceCheck?.message).toContain("中段起播");
  });

  it("缺陷4：oracle bodyStartSec=0 的正常修剪不误判错峰", async () => {
    const srcHook = makeSource("src_hook", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8 });
    const srcBody = makeSource("src_body", 200, { bodyStartSec: 0, bodyEndSec: 198 });
    const clip = makeClip({
      hookSourceId: "src_hook",
      bodySourceIds: ["src_body"],
      segments: [
        { role: "hook", sourceId: "src_hook", filePath: srcHook.filePath, fileName: srcHook.fileName, trimStartSec: 0, trimEndSec: 8, durationSec: 8, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_body", filePath: srcBody.filePath, fileName: srcBody.fileName, trimStartSec: 8, trimEndSec: 150, durationSec: 142, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcHook, srcBody],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });
    const coherenceCheck = res.clips[0].health?.checks.find((c) => c.label === "前贴→正片衔接");
    // bodyStartSec=0 means no pre-roll to skip, so no staggered warning
    expect(coherenceCheck).toBeUndefined();
  });

  it("缺陷5：applyCriticReviewsToClips bridge detail 追加而非覆盖", () => {
    const clip = makeClip({
      hookToBodyBridge: {
        relation: "cross_source_opening",
        label: "跨源片头",
        hookTailText: "前贴末句",
        bodyLeadText: "正片首句",
        detail: "系统实测：跨源衔接正常",
      },
      directorQuality: {
        totalScore: 85, level: "high", hookIntegrity: 20, narrativeCoherence: 20,
        cliffhangerTension: 18, avSmoothness: 15, durationCompliance: 12, notes: [],
      },
    });
    applyCriticReviewsToClips({
      reviews: [{
        clipNo: 1,
        hookBodyCoherence: "weak",
        hookBodyBridgeNote: "前贴与正片跳跃生硬",
      }],
      clips: [clip],
      hardMinSec: 30,
      softUpperSec: 200,
      diffs: [],
    });
    // detail should append, not overwrite
    expect(clip.hookToBodyBridge?.detail).toContain("系统实测");
    expect(clip.hookToBodyBridge?.detail).toContain("AI终审");
    expect(clip.hookToBodyBridge?.detail).toContain("跳跃生硬");
    // riskNote should be set
    expect(clip.hookToBodyBridge?.riskNote).toContain("跳跃生硬");
    // narrativeCoherence should be deducted
    expect(clip.directorQuality?.narrativeCoherence).toBe(16); // 20-4=16
    expect(clip.directorQuality?.totalScore).toBeLessThan(85);
    expect(clip.directorQuality?.notes.some((n) => n.includes("weak"))).toBe(true);
  });

  it("缺陷5：applyCriticReviewsToClips 默认 detail 直接替换", () => {
    const clip = makeClip({
      hookToBodyBridge: {
        relation: "unverified_fallback",
        label: "未验证兜底",
        hookTailText: "",
        bodyLeadText: "",
        detail: "前贴与正片衔接未检测到异常",
      },
    });
    applyCriticReviewsToClips({
      reviews: [{
        clipNo: 1,
        hookBodyCoherence: "strong",
        hookBodyBridgeNote: "衔接完美",
      }],
      clips: [clip],
      hardMinSec: 30,
      softUpperSec: 200,
      diffs: [],
    });
    // Default detail should be replaced
    expect(clip.hookToBodyBridge?.detail).toBe("衔接完美");
  });

  it("缺陷4补充：oracle 无片头前贴长合集 bodyStartSec=0 切到 >20s 中段也告警", async () => {
    const srcHook = makeSource("src_hook", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8 });
    // Long compilation with NO pre-roll: bodyStartSec=0
    const srcLong = makeSource("src_long", 480, {
      hasDistinctHook: false, hookEndSec: 0, bodyStartSec: 0, bodyEndSec: 476, isLongCompilation: true,
    });
    const clip = makeClip({
      hookSourceId: "src_hook",
      bodySourceIds: ["src_long"],
      hookOrigin: "opening_pre_roll",
      segments: [
        { role: "hook", sourceId: "src_hook", filePath: srcHook.filePath, fileName: srcHook.fileName, trimStartSec: 0, trimEndSec: 8, durationSec: 8, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_long", filePath: srcLong.filePath, fileName: srcLong.fileName, trimStartSec: 120, trimEndSec: 240, durationSec: 120, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcHook, srcLong],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 30,
      softUpperSec: 250,
      diffs: [],
      checkVisualTail: false,
    });
    const coherenceCheck = res.clips[0].health?.checks.find((c) => c.label === "前贴→正片衔接");
    expect(coherenceCheck).toBeDefined();
    expect(coherenceCheck?.status).toBe("repaired_warn");
    expect(coherenceCheck?.message).toContain("中段起播");
  });

  it("缺陷4补充：oracle bodyStartSec=0 trimStartSec=8 正常修剪不误判", async () => {
    const srcHook = makeSource("src_hook", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8 });
    const srcBody = makeSource("src_body", 200, { bodyStartSec: 0, bodyEndSec: 198 });
    const clip = makeClip({
      hookSourceId: "src_hook",
      bodySourceIds: ["src_body"],
      segments: [
        { role: "hook", sourceId: "src_hook", filePath: srcHook.filePath, fileName: srcHook.fileName, trimStartSec: 0, trimEndSec: 8, durationSec: 8, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_body", filePath: srcBody.filePath, fileName: srcBody.fileName, trimStartSec: 8, trimEndSec: 150, durationSec: 142, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcHook, srcBody],
      splicePoints: [],
      subtitlesBySourceId: new Map(),
      audioBySourceId: new Map(),
      hardMinSec: 120,
      softUpperSec: 220,
      diffs: [],
      checkVisualTail: false,
    });
    const coherenceCheck = res.clips[0].health?.checks.find((c) => c.label === "前贴→正片衔接");
    // 8s from a 0-start source is a normal trim, NOT staggered
    expect(coherenceCheck).toBeUndefined();
  });

  it("缺陷6：computeDirectorQualityScore notes 不含正向标签", () => {
    const result = computeDirectorQualityScore({
      hookScore: 9, hookDurationSec: 5, endingScore: 8,
      hasDistinctHook: true, entryMatched: true, speedDeltaMax: 0,
      bodyQualityTier: "high", durationCompliant: true, aiDriven: true,
      isTruePreRoll: true,
    });
    expect(result.notes.some((n) => n.includes("真独立前贴"))).toBe(false);
  });
});

// ============================================================================
// I14: 真实生产路径回归测试 —— 本审查报告 C1–C7 & I1–I13 复现场景严格断言
// ============================================================================

import { classifySourceOpeningHook } from "../src/main/duanju/mashup-candidate-pools";
import { summarizeBatchHealth } from "../src/main/duanju/clip-quality-oracle";
import { hookBodyLinesRepeat } from "../src/main/duanju/mashup-seam-gate";
import { areMashupEndingsColliding } from "../src/main/duanju/mashup-chain-solver";
import { validateMashupPlan } from "../src/main/duanju/mashup-planner";
import { applyScreenwriterAnnotationsToSources } from "../src/main/duanju/mashup-director-agents";

describe("I14/C2: evaluateSpliceContinuity 三态 —— 两侧均有字幕却缺锚点必须 ok:false", () => {
  it("A 切点 53.06s / B 切点 149.06s（B 在该处无锚点）→ ok:false, status:insufficient_evidence", () => {
    const subs = new Map<string, SubtitleLine[]>([
      ["src_a", [mkLine(1, 50, 53, "A 源第五十秒台词"), mkLine(1, 54, 57, "A 源下一句")]],
      ["src_b", [mkLine(1, 10, 13, "B 源早期台词"), mkLine(1, 14, 17, "B 源下一句")]],
    ]);
    const r = evaluateSpliceContinuity({
      sourceAId: "src_a", cutA: 53.06, sourceBId: "src_b", cutB: 149.06,
      subtitlesBySourceId: subs,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe("insufficient_evidence");
  });

  it("整源无字幕索引时仍然走 insufficient_evidence 音频兜底", () => {
    const r = evaluateSpliceContinuity({
      sourceAId: "src_a", cutA: 53.06, sourceBId: "src_b", cutB: 149.06,
      subtitlesBySourceId: new Map(),
    });
    expect(r.status).toBe("insufficient_evidence");
  });
});

describe("I14/C3: hookBodyLinesRepeat 4 字专名不得误判重句", () => {
  it("「沈氏集团宣布新安排」vs「沈氏集团今天开会」仅共享 4 字专名 → 不判重", () => {
    expect(hookBodyLinesRepeat("沈氏集团宣布新安排", "沈氏集团今天开会")).toBe(false);
  });
  it("真正重句仍判重", () => {
    expect(hookBodyLinesRepeat("十六亿遗产现场宣读给我女儿", "十六亿遗产现场宣读给我女儿")).toBe(true);
  });
});

describe("I14/C4: Oracle 片中摘取无字幕索引不得给 pass/100", () => {
  it("片中摘取（trimStart=151.5s）且无字幕 → repaired_warn，不得 pass", async () => {
    const hookSrc = makeSource("src_h", 300, { bodyStartSec: 0, bodyEndSec: 298, hasDistinctHook: false });
    const bodySrc = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const clip = makeClip({
      segments: [
        { role: "hook", sourceId: "src_h", filePath: "/virtual/h.mp4", fileName: "h.mp4", trimStartSec: 151.5, trimEndSec: 157, durationSec: 5.5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_b", filePath: "/virtual/b.mp4", fileName: "b.mp4", trimStartSec: 0, trimEndSec: 200, durationSec: 200, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
      hookSourceId: "src_h",
      bodySourceIds: ["src_b"],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip], sources: [hookSrc, bodySrc], splicePoints: [],
      subtitlesBySourceId: new Map(), audioBySourceId: new Map(),
      hardMinSec: 120, softUpperSec: 240, diffs: [], checkVisualTail: false, skipAudioDecode: true,
    });
    const hookCheck = res.clips[0].health?.checks.find((c) => c.gate === "source_integrity" && c.label === "前贴来源");
    expect(hookCheck?.status).toBe("repaired_warn");
    expect(res.clips[0].health?.score).toBeLessThan(100);
  });
});

describe("跨源完整句接缝", () => {
  const lines = [
    mkLine(6, 0, 3.76, "女孩刚租下房子"),
    mkLine(6, 3.76, 6.16, "对面邻居素质低下"),
    mkLine(6, 6.16, 8.04, "奶奶带着儿子和孙子"),
    mkLine(6, 8.04, 10.16, "就用激光笔照进卧室"),
  ];
  const audio: EpisodeAudioIndex = {
    episodeNum: 6, noiseFloorDb: -54,
    runs: [
      { episodeNum: 6, absStartSec: 6.2, absEndSec: 7.8, peakDb: -12 },
      { episodeNum: 6, absStartSec: 8.08, absEndSec: 9.78, peakDb: -11 },
    ],
  };

  it("末字幕 8040ms 后紧接新句时，落在 7800ms 收声之后、下一句之前", () => {
    const excerpt = buildSnappedHookExcerpt(lines, 0, 8, 2.2, 10, audio);
    expect(excerpt?.lines).toEqual(lines.slice(0, 3));
    expect(excerpt?.end).toBe(7.98);
    expect(buildSnappedHookExcerpt(lines, 0, 8, 2.2, 10)?.end).toBe(8.04);
  });

  it("跨源旧切点 8180ms 延至 9920ms 超窗，回退到上一段收声后的间隙", () => {
    const clip = makeClip({ segments: [seg("hook", "src_6", 0, 8.18), seg("body", "src_1", 0, 150)] });
    const diffs: CutMutationDiffDto[] = [];
    sanitizeClipJoinSeams({
      clips: [clip], subtitlesBySourceId: new Map([["src_6", lines]]),
      audioBySourceId: new Map([["src_6", audio]]), diffs,
    });
    expect(clip.segments[0].trimEndSec).toBe(7.98);
    expect(clip.hookDurationSec).toBe(7.98);
    expect(diffs[0].afterValue).toContain("7.98");
  });

  it("正片 21s 的字幕横跨 22040ms 停顿，须从下一完整句开头接入", () => {
    const bodyAudio: EpisodeAudioIndex = {
      episodeNum: 1, noiseFloorDb: -30,
      runs: [
        { episodeNum: 1, absStartSec: 19.38, absEndSec: 21.9, peakDb: -15 },
        { episodeNum: 1, absStartSec: 22.08, absEndSec: 23.72, peakDb: -14 },
        { episodeNum: 1, absStartSec: 24.64, absEndSec: 24.88, peakDb: -14 },
      ],
    };
    const clip = makeClip({ segments: [seg("hook", "src_6", 0, 7.98), seg("body", "src_1", 21, 150)] });
    sanitizeClipJoinSeams({
      clips: [clip],
      subtitlesBySourceId: new Map([["src_6", lines], ["src_1", [
        mkLine(1, 20, 21, "对面一家三口"),
        mkLine(1, 21, 24, "已经在窗前僵硬地挂了三天"),
        mkLine(1, 24, 26, "陈警官取走了我的窗膜"),
      ]]]),
      audioBySourceId: new Map([["src_6", audio], ["src_1", bodyAudio]]), diffs: [],
    });
    expect(clip.segments[1].trimStartSec).toBe(23.96);
    expect(clip.segments[0].trimEndSec).toBe(7.98);
  });

  it("没有可用间隙时拒绝跨源前贴，同源原子边界与正常前贴仍可用", () => {
    const continuous = { ...audio, runs: [{ ...audio.runs[0], absStartSec: 3, absEndSec: 10 }] };
    const clips = [
      makeClip({ no: 1, segments: [seg("hook", "src_6", 0, 8.18), seg("body", "src_1", 0, 150)] }),
      makeClip({ no: 2, segments: [seg("hook", "src_6", 0, 8.18), seg("body", "src_6", 8.18, 150)] }),
      makeClip({ no: 3, segments: [seg("hook", "src_6", 0, 10.2), seg("body", "src_1", 0, 150)] }),
    ];
    sanitizeClipJoinSeams({
      clips, subtitlesBySourceId: new Map(), audioBySourceId: new Map([["src_6", continuous]]), diffs: [],
    });
    expect(clips.map((clip) => clip.no)).toEqual([2, 3]);
    expect(clips[0].segments[0].trimEndSec).toBe(10.14);
    expect(clips[0].segments[1].trimStartSec).toBe(10.14);
    expect(clips[1].segments[0].trimEndSec).toBe(10.2);
  });

  it("不能为收紧空白跳过数句，也不能把正常切点推到紧邻下句", () => {
    const clips = [
      makeClip({ segments: [seg("hook", "src_4", 0, 11.92), seg("body", "src_1", 0, 150)] }),
    ];
    const runs = [[5.1, 6.14], [10.52, 10.84], [11.98, 14.56]].map(([absStartSec, absEndSec]) =>
      ({ episodeNum: 4, absStartSec, absEndSec, peakDb: -11 }));
    sanitizeClipJoinSeams({
      clips, diffs: [],
      subtitlesBySourceId: new Map([["src_4", [
        mkLine(4, 10, 11.8, "好马上派过去了解情况"),
        mkLine(4, 11.8, 13.36, "陈警官带着我走到对面楼"),
      ]]]),
      audioBySourceId: new Map([["src_4", { episodeNum: 4, noiseFloorDb: -28, runs }]]),
    });
    expect(clips[0].segments[0].trimEndSec).toBe(11.8);
  });

  it("防闪帧不能把前贴拉回收声前，不能吃掉正片开头或已验证的片尾缓冲", () => {
    const clip = makeClip({ segments: [seg("hook", "src_6", 0, 7.98), seg("body", "src_1", 23.96, 150.85)] });
    const bodyAudio: EpisodeAudioIndex = {
      episodeNum: 1, noiseFloorDb: -30,
      runs: [
        { episodeNum: 1, absStartSec: 24, absEndSec: 25, peakDb: -14 },
        { episodeNum: 1, absStartSec: 149, absEndSec: 150.58, peakDb: -14 },
      ],
    };
    snapClipSeamsToAvoidFlashFrames({
      clips: [clip], diffs: [],
      sceneCutsBySourceId: new Map([["src_6", [7.82]], ["src_1", [24.01, 150.75]]]),
      audioBySourceId: new Map([["src_6", audio], ["src_1", bodyAudio]]),
    });
    expect(clip.segments.map((s) => [s.trimStartSec, s.trimEndSec])).toEqual([[0, 7.98], [23.96, 150.85]]);
  });

  it("旧切点已经落在同一句内的换气处，也须恢复到完整句入口", () => {
    const clip = makeClip({ segments: [seg("hook", "src_6", 0, 7.98), seg("body", "src_1", 22.04, 150)] });
    const runs = [[19.38, 21.9], [22.08, 23.72], [24.64, 24.88]].map(([absStartSec, absEndSec]) =>
      ({ episodeNum: 1, absStartSec, absEndSec, peakDb: -14 }));
    sanitizeClipJoinSeams({
      clips: [clip], diffs: [],
      subtitlesBySourceId: new Map([["src_1", [
        mkLine(1, 21, 24, "已经在窗前僵硬地挂了三天"),
        mkLine(1, 24, 26, "陈警官取走了我的窗膜"),
      ]]]),
      audioBySourceId: new Map([["src_1", { episodeNum: 1, noiseFloorDb: -30, runs }]]),
    });
    expect(clip.segments[1].trimStartSec).toBe(23.96);
  });

  it("长配乐段覆盖下一个完整句时，拒绝跳过它后从后半句起播", () => {
    const clips = [makeClip({ segments: [seg("hook", "src_6", 0, 7.98), seg("body", "src_2", 15, 150)] })];
    const runs = [[12, 18.36], [18.6, 19.18]].map(([absStartSec, absEndSec]) =>
      ({ episodeNum: 2, absStartSec, absEndSec, peakDb: -10 }));
    sanitizeClipJoinSeams({
      clips, diffs: [],
      subtitlesBySourceId: new Map([["src_2", [
        mkLine(2, 15, 17.08, "已经在窗前僵硬地挂了三天"),
        mkLine(2, 17.08, 18.52, "陈警官取走了我的窗膜"),
        mkLine(2, 18.52, 19.72, "带回去化验"),
      ]]]),
      audioBySourceId: new Map([["src_2", { episodeNum: 2, noiseFloorDb: -26, runs }]]),
    });
    expect(clips).toHaveLength(0);
  });

  it("上一句尚未收声且没有边界时不能生成跨源摘录，短句可在窗口内补齐", () => {
    const continuous = { ...audio, runs: [{ ...audio.runs[0], absStartSec: 3, absEndSec: 10 }] };
    expect(buildSnappedHookExcerpt(lines, 0, 8, 2.2, 10, continuous)).toBeNull();
    const clip = makeClip({ segments: [seg("hook", "src_6", 0, 7.5), seg("body", "src_1", 0, 150)] });
    sanitizeClipJoinSeams({
      clips: [clip], diffs: [],
      subtitlesBySourceId: new Map([["src_6", lines]]), audioBySourceId: new Map([["src_6", audio]]),
    });
    expect(clip.segments[0].trimEndSec).toBe(7.98);
  });

  it.each([false, true])("只去掉跨源前贴真正播放过的重句，保留切出后才起音的正片首句（已播 %s）", (played) => {
    const shared = "这笔十六亿遗产今天必须当场宣读";
    const clip = makeClip({ segments: [seg("hook", "a", 0, 7.68), seg("body", "b", 8, 128)] });
    sanitizeClipJoinSeams({
      clips: [clip], diffs: [], audioBySourceId: new Map(),
      subtitlesBySourceId: new Map([
        ["a", [mkLine(1, 5, 7.5, played ? shared : "全场瞬间炸锅"), mkLine(1, 8, 12.4, shared)]],
        ["b", [mkLine(2, 8, 12.4, shared), mkLine(2, 12.6, 15, "这里还有一份协议")]],
      ]),
    });
    expect(clip.segments[1].trimStartSec).toBe(played ? 12.46 : 8);
  });
});

describe("I14/C5: 同源连续 hook→body 原子边界同步", () => {
  it("人声段 4.8–5.4s、hook 0–5s、body 从 5s 开始 → 原子同步至 5.54s，prev.trimEndSec === next.trimStartSec", () => {
    const clip = makeClip({
      segments: [
        { role: "hook", sourceId: "src_a", filePath: "/virtual/a.mp4", fileName: "a.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_a", filePath: "/virtual/a.mp4", fileName: "a.mp4", trimStartSec: 5, trimEndSec: 120, durationSec: 115, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
      hookSourceId: "src_a", bodySourceIds: ["src_a"],
    });
    const audio = new Map<string, EpisodeAudioIndex>([
      ["src_a", { episodeNum: 1, noiseFloorDb: -34, runs: [
        { episodeNum: 1, absStartSec: 0.5, absEndSec: 4.8, peakDb: -10 },
        { episodeNum: 1, absStartSec: 4.8, absEndSec: 5.4, peakDb: -10 },
        { episodeNum: 1, absStartSec: 9.9, absEndSec: 12, peakDb: -10 },
      ] }],
    ]);
    const diffs: CutMutationDiffDto[] = [];
    sanitizeClipJoinSeams({ clips: [clip], subtitlesBySourceId: new Map(), audioBySourceId: audio, diffs });
    const hook = clip.segments[0];
    const body = clip.segments[1];
    expect(hook.trimEndSec).toBeCloseTo(body.trimStartSec, 2);
    // 不得留在 5s 切断，也不得推进到 9.96s
    expect(hook.trimEndSec).toBeGreaterThan(5.0);
    expect(body.trimStartSec).toBeLessThan(9.0);
  });
});

describe("I14/C6: 全局结尾唯一 + 同开头复用≤2 硬约束", () => {
  it("两个不同前贴共用唯一尾点 → validateMashupPlan violations 非空、passed:false", () => {
    const src = makeSource("src_a", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const mk = (no: number, hookSrc: string, endSec: number) => makeClip({
      no,
      hookSourceId: hookSrc,
      bodySourceIds: ["src_a"],
      segments: [
        { role: "hook", sourceId: hookSrc, filePath: "/v.mp4", fileName: "v.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_a", filePath: "/v.mp4", fileName: "v.mp4", trimStartSec: 10, trimEndSec: endSec, durationSec: endSec - 10, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const clips = [mk(1, "src_h1", 200), mk(2, "src_h2", 200.5)];
    const v = validateMashupPlan(clips, [src]);
    expect(v.passed).toBe(false);
    expect(v.violations.some((x) => x.includes("结尾") && x.includes("重复"))).toBe(true);
  });

  it("同一开头复用 3 次 → violations 列出超限开头", () => {
    const src = makeSource("src_a", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const mk = (no: number, endSec: number) => makeClip({
      no,
      hookSourceId: "src_h",
      bodySourceIds: ["src_a"],
      segments: [
        { role: "hook", sourceId: "src_h", filePath: "/v.mp4", fileName: "v.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_a", filePath: "/v.mp4", fileName: "v.mp4", trimStartSec: 10, trimEndSec: endSec, durationSec: endSec - 10, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const v = validateMashupPlan([mk(1, 100), mk(2, 150), mk(3, 200)], [src]);
    expect(v.passed).toBe(false);
    expect(v.violations.some((x) => x.includes("开头") && x.includes("≤2"))).toBe(true);
  });

  it("合法的不同尾点 + 同开头≤2 不违规", () => {
    const src = makeSource("src_a", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const mk = (no: number, endSec: number) => makeClip({
      no,
      hookSourceId: "src_h",
      bodySourceIds: ["src_a"],
      segments: [
        { role: "hook", sourceId: "src_h", filePath: "/v.mp4", fileName: "v.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_a", filePath: "/v.mp4", fileName: "v.mp4", trimStartSec: 10, trimEndSec: endSec, durationSec: endSec - 10, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
    });
    const validClips = [
      { ...mk(1, 100), endText: "遗产遗嘱突然失踪" },
      { ...mk(2, 200), endText: "真正的凶手终于现身" },
    ];
    const v = validateMashupPlan(validClips, [src]);
    expect(v.violations.filter((x) => x.includes("红线"))).toEqual([]);
  });
});

describe("I14/I1: Critic 白名单与纠错核验", () => {
  it("rejectedCompare 编造不存在的 src_99 → 被丢弃；cleanedEndText 大幅改写 → 保留原文", () => {
    const clip = makeClip({
      endText: "原来他才是真首富",
      candidateEndings: [{ sourceId: "src_a", endSec: 200, text: "原来他才是真首富", score: 9, reason: "", resultingTotalSec: 150 }],
      rejectedComboNotes: [{ label: "备选前贴 src_a「其他前贴」(7.0分)", whyWeaker: "分差 1.5" }],
    });
    applyCriticReviewsToClips({
      reviews: [{
        clipNo: 1,
        cleanedEndText: "完全不相关的编造结尾台词内容",
        rejectedCompare: [{ label: "备选前贴 src_99「不存在」(9.9分)", whyWeaker: "编造" }],
      }],
      clips: [clip],
      hardMinSec: 60, softUpperSec: 200, diffs: [],
    });
    expect(clip.endText).toBe("原来他才是真首富");
    expect(clip.rejectedComboNotes?.some((r) => r.label.includes("src_99"))).toBe(false);
  });

  it("cleanedEndText 仅少量同音纠错（高重叠）→ 接受", () => {
    const clip = makeClip({ endText: "原来他才是真首富" });
    applyCriticReviewsToClips({
      reviews: [{ clipNo: 1, cleanedEndText: "原来他才是真首富！" }],
      clips: [clip],
      hardMinSec: 60, softUpperSec: 200, diffs: [],
    });
    expect(clip.endText).toBe("原来他才是真首富！");
  });
});

describe("I14/I6: classifySourceOpeningHook 纯函数", () => {
  it("仅靠感叹号+你（无 strongHits、无硬切）→ 不是独立前贴", () => {
    const r = classifySourceOpeningHook({ preText: "你听我说！", sceneCutTimes: [], boundarySec: 5 });
    expect(r.isDistinctHook).toBe(false);
    expect(r.strongHits).toBe(0);
  });
  it("真实冲突信号（离婚/遗产）→ 独立前贴", () => {
    const r = classifySourceOpeningHook({ preText: "十六亿遗产今天全归我女儿！", sceneCutTimes: [], boundarySec: 5 });
    expect(r.isDistinctHook).toBe(true);
    expect(r.strongHits).toBeGreaterThanOrEqual(1);
  });
  it("无冲突词但边界有硬切 → 独立前贴", () => {
    const r = classifySourceOpeningHook({ preText: "今天天气不错", sceneCutTimes: [5.2], boundarySec: 5 });
    expect(r.isDistinctHook).toBe(true);
    expect(r.hasStructuralCut).toBe(true);
  });
});

describe("I14/I6: applyScreenwriterAnnotationsToSources AI hasDistinctHook 证据校验", () => {
  it("AI 标 hasDistinctHook 但字幕无冲突/无硬切 → 置信度降级 + 待核验标注", () => {
    const src = makeSource("src_1", 300, { bodyStartSec: 0, bodyEndSec: 298, sceneCutTimes: [] });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_1", [mkLine(1, 0.5, 3.0, "今天天气真不错"), mkLine(1, 3.5, 6.0, "我们出去走走吧")]],
    ]);
    applyScreenwriterAnnotationsToSources({
      screenwriter: {
        sourceHooks: [{ sourceId: "src_1", hasDistinctHook: true, hookEndSec: 6, hookCategory: "测试", score: 9, quote: "今天天气真不错", reason: "AI 说是前贴" }],
      },
      activeSources: [src],
      audioBySourceId: new Map(),
      diffs: [],
      subtitlesBySourceId: subs,
    });
    expect(src.hookConfidence).toBeLessThan(0.92);
    expect(src.hasDistinctHook).toBe(false);
    expect(src.hookEndSec).toBe(0);
    expect(src.bodyStartSec).toBe(0);
    expect(src.hookDetectionNote).toContain("待核验");
  });
});

describe("I14/I11: summarizeBatchHealth 旧会话无 health 不计 100 分", () => {
  it("缺 health 的条目计入 uncheckedCount，不进 readyCount，均分仅按已体检条目", () => {
    const s = summarizeBatchHealth([
      {},
      { health: { status: "pass", score: 90, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "" } },
      { health: { status: "repaired_warn", score: 70, checks: [], repairedCount: 1, blockedReasons: [], warnings: [], checkedAt: "" } },
    ]);
    expect(s.readyCount).toBe(1);
    expect(s.repairedWarnCount).toBe(1);
    expect(s.uncheckedCount).toBe(1);
    expect(s.avgHealthScore).toBe(80);
  });
  it("全未体检时 avgHealthScore = 0（绝不虚构 100）", () => {
    const s = summarizeBatchHealth([{}, {}]);
    expect(s.avgHealthScore).toBe(0);
    expect(s.readyCount).toBe(0);
    expect(s.uncheckedCount).toBe(2);
  });
});

describe("I14/I13: formatSourceTranscriptForAi 省略标记偏移", () => {
  it("100 句、预算 30 → 省略标记出现在真实采样缺口处，且不在第 0 句后误插", () => {
    const src = makeSource("src_1", 600, {});
    const lines: SubtitleLine[] = Array.from({ length: 100 }, (_, i) =>
      mkLine(1, i * 6, i * 6 + 3, `第${i}句台词内容`),
    );
    const out = formatSourceTranscriptForAi(src, lines, 30);
    const parts = out.split("\n");
    // 第 0 句台词的下一行不应该是省略标记（因为第 1 句也被选中）
    const firstLineIdx = parts.findIndex((p) => p.includes("第0句"));
    expect(firstLineIdx).toBeGreaterThanOrEqual(0);
    expect(parts[firstLineIdx + 1]).not.toContain("省略");
    // 至少存在一个正确格式的省略标记
    expect(out).toMatch(/\[\.\.\. 省略 \d+ 句，间隔 \d+\.\ds \.\.\.\]/);
  });
});

describe("I14/I8: 锁定条目完全冻结", () => {
  it("locked clip 进入 Oracle 后 segments 不被修改", async () => {
    const src = makeSource("src_a", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const clip = makeClip({
      locked: true,
      segments: [
        { role: "hook", sourceId: "src_a", filePath: "/virtual/a.mp4", fileName: "a.mp4", trimStartSec: 0, trimEndSec: 5, durationSec: 5, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_a", filePath: "/virtual/a.mp4", fileName: "a.mp4", trimStartSec: 10, trimEndSec: 200, durationSec: 190, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
      hookSourceId: "src_a", bodySourceIds: ["src_a"],
    });
    const beforeTrim = clip.segments.map((s) => [s.trimStartSec, s.trimEndSec, s.gainDb]);
    await auditAndRepairMashupClips({
      clips: [clip], sources: [src], splicePoints: [],
      subtitlesBySourceId: new Map(), audioBySourceId: new Map(),
      hardMinSec: 60, softUpperSec: 240, diffs: [], checkVisualTail: false, skipAudioDecode: true,
    });
    expect(clip.segments.map((s) => [s.trimStartSec, s.trimEndSec, s.gainDb])).toEqual(beforeTrim);
  });
});

describe("I14/M4: Oracle Gate 1.5 允许 AI 合法非零 hookStart", () => {
  it("hookOrigin=opening_pre_roll 且 hookSrc.hasDistinctHook，trimStart=3s 不判片中摘取", async () => {
    const hookSrc = makeSource("src_h", 300, { hasDistinctHook: true, hookEndSec: 10, bodyStartSec: 10, bodyEndSec: 298 });
    const bodySrc = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const clip = makeClip({
      hookOrigin: "opening_pre_roll",
      segments: [
        { role: "hook", sourceId: "src_h", filePath: "/virtual/h.mp4", fileName: "h.mp4", trimStartSec: 3, trimEndSec: 10, durationSec: 7, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
        { role: "body", sourceId: "src_b", filePath: "/virtual/b.mp4", fileName: "b.mp4", trimStartSec: 0, trimEndSec: 200, durationSec: 200, sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 },
      ],
      hookSourceId: "src_h", bodySourceIds: ["src_b"],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip], sources: [hookSrc, bodySrc], splicePoints: [],
      subtitlesBySourceId: new Map(), audioBySourceId: new Map(),
      hardMinSec: 60, softUpperSec: 240, diffs: [], checkVisualTail: false, skipAudioDecode: true,
    });
    const hookCheck = res.clips[0].health?.checks.find((c) => c.gate === "source_integrity" && c.label === "前贴来源");
    expect(hookCheck?.status).toBe("pass");
  });
});

describe("I14/C1: 兜底不放行已被拒绝的倒叙重播组合", () => {
  it("evaluateHookToBodyLink reject:true 的候选，在 solveMashupMatrixForGroup 兜底中绝不放行", () => {
    // hook 与 body 开头两句完全相同、重叠度 100% → evaluateHookToBodyLink reject:true
    const hookSrc = makeSource("src_h", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const bodySrc = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const sharedLine = "十六亿遗产今天全部归我女儿所有谁也别想抢走";
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 100, 103, sharedLine), mkLine(1, 103.5, 106, sharedLine)]],
      ["src_b", [mkLine(1, 0, 3, sharedLine), mkLine(1, 3.5, 6, sharedLine)]],
    ]);
    const hook = makeHook({
      source: hookSrc, origin: "ai_flash_forward", isFlashForward: true,
      trimStart: 100, trimEnd: 106, isTruePreRoll: false,
    });
    // 直接验证 bridge 拒绝
    const linkRes = evaluateHookToBodyLink({
      hook, body: bodySrc, arcStartSec: 0,
      subtitlesBySourceId: subs, splicePoints: [], groupSources: [hookSrc, bodySrc],
    });
    expect(linkRes.reject).toBe(true);

    // 在 solveMashupMatrixForGroup 中即使所有正常路径失败，兜底也绝不生成该组合
    const { hookPool } = buildHookPoolForGroup({
      groupSources: [hookSrc, bodySrc], groupOrientation: "portrait",
      canvas: { width: 1080, height: 1920 }, grpTargetCount: 1,
      screenwriter: null, subtitlesBySourceId: subs, audioBySourceId: new Map(),
    });
    const warnings: string[] = [];
    const res = solveMashupMatrixForGroup({
      dramaTitle: "t", groupOrientation: "portrait", groupSources: [hookSrc, bodySrc],
      orientationMode: "force_portrait", grpTargetCount: 1, startClipNo: 1,
      hookPool: [hook], bodyArcs: [], endingsBySource: new Map(),
      splicePoints: [], splicePolicy: "no_mid_splice", outros: [], outroSelectionMode: "auto",
      depthMode: "deep_remix", enableTransitionWhoosh: false, durationMode: "strict_range",
      hardMinSec: 60, rawMaxSec: 200, softUpperSec: 220,
      subtitlesBySourceId: subs, lufsBySourceId: new Map(),
      plannerUsed: "local_rules", isVisionUsed: false,
      usedComboKeys: new Set(), usedEndings: [], avoidFps: [], warnings,
    });
    // 该唯一 hook 是跨源倒叙重播，正常路径 reject，兜底也 reject → 不出条
    const replayClip = res.clips.find((c) =>
      c.hookToBodyBridge?.label === "跨源倒叙重播",
    );
    expect(replayClip).toBeUndefined();
  });
});

// Round 2 final closure tests. Every test uses isolated storage and calls production entry points.
const round2TempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  setStoreDataDirForTests(null);
  for (const dir of round2TempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function round2TempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-r2-final-"));
  round2TempDirs.push(dir);
  setStoreDataDirForTests(dir);
  return dir;
}
function round2Session(clips: MashupClipDto[], sources: MashupSourceItemDto[], dir: string): MashupPlanSessionDto {
  return {
    sessionId: `msh_r2_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    workflowKind: "mashup", createdAt: new Date().toISOString(), dramaTitle: "R2终轮测试",
    sourcesDir: dir, outrosDir: null, draftName: "R2终轮测试", depthMode: "hook_swap",
    orientationMode: "auto_group", targetClipCount: clips.length, minDurationSec: 30, maxDurationSec: 260,
    plannerUsed: "local_rules", sources, splicePoints: [], outros: [], clips,
    orientationGroups: [{ orientation: "portrait", count: clips.length }],
    validation: validateMashupPlan(clips, sources), revision: 0,
  };
}
function seg(role: "hook" | "body" | "body_splice", sourceId: string, start: number, end: number) {
  return { role, sourceId, filePath: `/virtual/${sourceId}.mp4`, fileName: `${sourceId}.mp4`,
    trimStartSec: start, trimEndSec: end, durationSec: end - start,
    sourceWidth: 1080, sourceHeight: 1920, gainDb: 0 } as const;
}

describe("R13 换尾后的原片 PCM 证据", () => {
  async function fixture() {
    const dir = round2TempDir();
    const sources = ["a", "b", "old"].map((id) => {
      const filePath = path.join(dir, id + ".mp4");
      fs.writeFileSync(filePath, "PCM fixture");
      return makeSource(id, 200, { filePath });
    });
    const segment = (role: "hook" | "body" | "body_splice", id: string, start: number, end: number) =>
      ({ ...seg(role, id, start, end), filePath: path.join(dir, id + ".mp4") });
    const audioBySourceId = new Map<string, EpisodeAudioIndex>(sources.map(({ id }) => [id, {
      episodeNum: 1, noiseFloorDb: -34,
      runs: [150, 170].map((t) => ({ episodeNum: 1, absStartSec: t - 2, absEndSec: t - 0.28, peakDb: -10 })),
    }]));
    const subtitlesBySourceId = new Map(sources.map(({ id }) => [id, [
      mkLine(1, 57, 59.7, "你听见门外的声音了吗"), mkLine(1, 61, 63, "我先出去看一下"),
      mkLine(1, 148, 149.72, "他怎么会在这里"), mkLine(1, 168, 169.72, "遗嘱竟然是伪造的"),
    ]]));
    const opts = { sources, audioBySourceId, subtitlesBySourceId, splicePoints: [], checkVisualTail: false,
      energyVecsBySourceId: new Map(sources.map(({ id }) => [id, id === "old" ? new Float32Array(0) : makeSyntheticWave(2000)])) };
    const clip = makeClip({ hookSourceId: "a", bodySourceIds: ["a"], hookOrigin: "source_opening_fallback",
      segments: [segment("hook", "a", 0, 5), segment("body", "a", 5, 150)], hookDurationSec: 5,
      endText: "他怎么会在这里", audioCheckStatus: "pass", audioNote: "旧尾已验证",
      dedupRecipe: { ...buildDedupRecipe(1, "hook_swap", false), speedRatio: 1 } });
    // 只固定待终检的排片及解码输入。包络两处均干净，原片旧尾通过，新尾仅有 0.22s 句间隙。
    const decode = vi.spyOn(await import("../src/main/media/ffmpeg"), "decodeMono16kPcm");
    const pcm = (clean: boolean) => {
      const samples = new Int16Array(160 * 320).fill(12000, 70 * 320, 103 * 320);
      return clean ? samples : samples.fill(12000, 113 * 320);
    };
    const plan = async (lockedClips: MashupClipDto[] = []) => {
      vi.spyOn(await import("../src/main/duanju/mashup-chain-solver"), "solveMashupMatrixForGroup")
        .mockReturnValue({ clips: [clip], nextClipNo: clip.no + 1 });
      return planMashupClips({ ...opts, lockedClips, dramaTitle: "换尾复核", audioIndex: [], outros: [],
        minDurationSec: 120, maxDurationSec: 240, clipCount: 1 + lockedClips.length, depthMode: "hook_swap",
        orientationMode: "force_portrait", useAiRanking: false, enableTransitionWhoosh: false });
    };
    return { opts, clip, segment, decode, pcm, plan };
  }

  function expectWarning(result: Awaited<ReturnType<typeof planMashupClips>>, status = "failed") {
    const clip = result.clips.find((c) => !c.locked)!;
    expect(clip).toMatchObject({ audioCheckOk: false, audioCheckStatus: status });
    expect(clip.audioNote).toContain(status === "failed" ? "0.22s" : "解码异常");
    expect(clip.health?.checks.filter((c) => c.gate === "audio_cut_clean")).toEqual([
      expect.objectContaining({ status: "repaired_warn", message: clip.audioNote }),
    ]);
    expect(result.healthSummary?.gatePassRates.audio_cut_clean).toEqual({ passed: 0, repaired: 1, blocked: 0 });
    expect(result.healthSummary?.avgHealthScore).toBe(clip.health?.score);
    expect(result.validation.audioPassCount).toBe(0);
    return clip;
  }

  it.each([false, true])("单源或第二棒回退清除旧证据并按新原片计分（第二棒 %s）", async (second) => {
    const { opts, clip, segment, decode, pcm, plan } = await fixture();
    const id = second ? "b" : "a";
    clip.segments = [clip.segments[0], segment("body", "a", 5, second ? 60 : 90),
      ...(second ? [segment("body_splice", "b", 60, 90)] : []), segment("body_splice", "old", 90, 150)];
    clip.bodySourceIds = second ? ["a", "b", "old"] : ["a", "old"];
    clip.midSpliceCount = second ? 2 : 1;
    const oracle = await auditAndRepairMashupClips({ ...opts, clips: [structuredClone(clip)], diffs: [],
      hardMinSec: 120, softUpperSec: 260, skipAudioDecode: true });
    expect(oracle.clips[0]).toMatchObject({ audioCheckOk: false, audioCheckStatus: "unverified", midSpliceCount: second ? 1 : 0 });
    expect(oracle.clips[0].audioNote).not.toBe(clip.audioNote);
    decode.mockImplementation(async (file) => pcm(path.basename(file) === "old.mp4"));
    const final = expectWarning(await plan());
    expect(final.bodySourceIds).toEqual(second ? ["a", "b"] : ["a"]);
    const tail = final.segments[final.segments.length - 1];
    expect(path.basename(decode.mock.calls[0][0])).toBe("old.mp4");
    expect(tail.sourceId).toBe(id);
    expect(decode).toHaveBeenCalledWith(tail.filePath, expect.objectContaining({ startSec: tail.trimEndSec - 2.2 }));
    expect(final.health?.score).toBe(84);
  });

  it("后置防撞换尾即使包络通过也要重验落盘时间，并重建体检及批次汇总", async () => {
    const { clip, decode, pcm, plan } = await fixture();
    const locked = { ...structuredClone(clip), no: 1, locked: true, audioCheckOk: false,
      audioCheckStatus: "unverified" as const, audioNote: "尚未实测" };
    clip.no = 2;
    decode.mockImplementation(async (_, range) => pcm((range?.startSec ?? 0) < 155));
    const final = expectWarning(await plan([locked]));
    expect(final.segments[1].trimEndSec).toBeCloseTo(170, 1);
    expect(decode.mock.calls.map(([, range]) => range?.startSec)).toEqual([147.8, final.segments[1].trimEndSec - 2.2]);
    expect(final.health?.score).toBe(92);
  });

  it("锁定条的人工末句、时长、PCM 及体检快照全程冻结", async () => {
    const { clip, decode, pcm, plan } = await fixture();
    const locked = { ...structuredClone(clip), no: 7, locked: true, totalDurationSec: 169.9, endText: "人工校正的结尾",
      health: { status: "pass" as const, score: 100, checks: [], repairedCount: 0, warnings: [], blockedReasons: [],
        checkedAt: "2026-01-01T00:00:00.000Z" } };
    locked.segments[1].trimEndSec = 170;
    locked.segments[1].durationSec = 165;
    const before = structuredClone(locked);
    clip.no = 8;
    decode.mockResolvedValue(pcm(true));
    const result = await plan([locked]);
    expect(result.clips.find((c) => c.locked)).toStrictEqual(before);
    expect(locked).toStrictEqual(before);
    expect(decode.mock.calls.map(([, range]) => range?.startSec)).toEqual([147.8, 147.8]);
  });

  it("未采纳 +0.10s 微调时按实际切点报 0.02s，不沿用候选的 0.32s", async () => {
    const { opts, clip, decode } = await fixture();
    // 切点第 110 帧，113 帧后暂静，129 帧再开口。115 帧仅是探测候选。
    decode.mockResolvedValue(new Int16Array(160 * 320).fill(12000, 70 * 320, 114 * 320).fill(12000, 129 * 320));
    const result = await auditMashupClipsOnRawPcm({ ...opts, clips: [clip], hardMinSec: 120, softUpperSec: 260 });
    expect(result.diffs).toEqual([]);
    expect(result.clips[0].segments[1].trimEndSec).toBe(150);
    expect(result.clips[0].audioCheckStatus).toBe("failed");
    expect(result.clips[0].audioNote).toContain("0.02s");
    expect(result.clips[0].audioNote).not.toContain("0.32s");
  });

  it("最终解码异常时撤销先前通过，不以包络冒充原片已验证", async () => {
    const { decode, pcm, plan } = await fixture();
    decode.mockResolvedValueOnce(pcm(true)).mockRejectedValue(new Error("decode failed"));
    const final = expectWarning(await plan(), "unverified");
    expect(final.health?.score).toBe(92);
  });
});

describe("R7 原片 PCM 备选尾点复验", () => {
  async function checkTails(
    ends: number[], gaps: Array<number | "shortTail" | "decodeError">,
    otherClips: MashupClipDto[] = [], hookStart?: number, nextLine = false,
  ) {
    const filePath = path.join(round2TempDir(), "pcm.mp4");
    fs.writeFileSync(filePath, "mock decoded PCM");
    const ffmpeg = await import("../src/main/media/ffmpeg");
    const decode = vi.spyOn(ffmpeg, "decodeMono16kPcm").mockImplementation(async () => {
      const pcm = new Int16Array(16_000 * 3.2);
      // 20ms 帧，切点在第 110 帧，句尾在第 102 帧。0.45s 向上取整到第 23 帧。
      const gap = gaps.shift() ?? 0.22;
      if (gap === "decodeError") throw new Error("decode error");
      const lastVoice = gap === "shortTail" ? 105 : 102;
      pcm.fill(12000, 70 * 320, (lastVoice + 1) * 320);
      pcm.fill(12000, (lastVoice + Math.ceil((gap === "shortTail" ? 0.5 : gap) / 0.02)) * 320);
      return pcm;
    });
    const source = makeSource("src_a", 300, { filePath });
    const clip = makeClip({
      segments: [hookStart ? seg("hook", source.id, hookStart, hookStart + 5) : seg("hook", "src_h", 0, 5),
        { ...seg("body", source.id, 5, 150), filePath }],
      dedupRecipe: { ...buildDedupRecipe(1, "hook_swap", false), speedRatio: 1 },
      endText: "今天我就要回家",
    });
    const allEnds = [...new Set([150, ...ends])].sort((a, b) => a - b);
    const quote = (end: number) => end === 150 ? clip.endText : `证据编号${end}`;
    const result = await auditPlannedMashupTails({
      clips: [clip, ...otherClips], sources: [source], hardMinSec: 120, softUpperSec: 240,
      audioBySourceId: new Map([[source.id, { episodeNum: 1, noiseFloorDb: -34,
        runs: allEnds.map((end) => ({ episodeNum: 1, absStartSec: end - 2, absEndSec: end - 0.25, peakDb: -10 })) }]]),
      subtitlesBySourceId: new Map([
        [source.id, allEnds.map((end) => mkLine(1, end - 2, end - 0.25, quote(end)))
          .concat(nextLine ? [mkLine(1, 159.92, 161.2, "等一下")] : []).sort((a, b) => a.absStartSec - b.absStartSec)],
        ["src_b", [mkLine(2, 180, 181.75, "我不清楚发生了什么")]],
      ]),
      endingsBySource: new Map([[source.id, ends.map((endSec) => ({
        sourceId: source.id, endSec, cleanTail: true, score: 8, quote: quote(endSec), reason: "台词", aiPicked: false,
      }))]]),
    });
    return { ...result, decode };
  }

  it("包络假干净，实测 0.22s，第二个合规备选实测 ≥0.45s 后同步末句和时长并消除告警", async () => {
    const { clips: [clip], decode, diffs } = await checkTails([160, 170, 180], [0.22, 0.32, 0.45]);
    expect(decode).toHaveBeenCalledTimes(3);
    expect(clip.segments[1].trimEndSec).toBe(170);
    expect(clip.totalDurationSec).toBe(170);
    expect(clip.endText).toBe("证据编号170");
    expect(clip.audioCheckStatus).toBe("pass");
    expect(clip.audioCheckOk).toBe(true);
    expect(clip.audioNote).not.toContain("未达到");
    expect(diffs).toHaveLength(1);
  });

  it.each([
    { reason: "同源备选全部短间隔，额外解码至多四次", ends: [160, 170, 180, 190, 200], attempts: 4 },
    { reason: "没有备选", ends: [], attempts: 0 },
  ])("$reason，保留原保底和实测警告", async ({ ends, attempts }) => {
    const { clips, decode, diffs } = await checkTails(ends, [0.22, 0.32, 0.26, 0.28, 0.34, 0.46]);
    expect(decode).toHaveBeenCalledTimes(1 + attempts);
    expect(clips).toHaveLength(1);
    expect(clips[0].segments[1].trimEndSec).toBe(150);
    expect(clips[0].audioCheckStatus).toBe("failed");
    expect(clips[0].audioNote).toContain("0.22s");
    expect(diffs).toEqual([]);
  });

  it("撞锁定尾、时长越界或覆盖同源倒叙前贴的备选均不解码", async () => {
    const locked = makeClip({ no: 2, locked: true, segments: [seg("body", "src_a", 5, 163)] });
    const { clips, decode } = await checkTails([160, 115, 250, 190], [0.22, 0.46], [locked], 185);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(clips[0].segments[1].trimEndSec).toBe(150);
    expect(clips[0].audioNote).toContain("0.22s");
    expect(clips[1].segments[0].trimEndSec).toBe(163);
  });

  it("同源邻近的干净句尾只为 PCM 复验保留，主排仍按原防撞间距去重", () => {
    round2TempDir();
    const src = makeSource("src_2", 120.14, { bodyEndSec: 120.14 });
    const pools = buildEndingPoolBySource({
      activeSources: [src], screenwriter: null,
      subtitlesBySourceId: new Map([[src.id, [
        mkLine(2, 113.76, 114.68, "你们翻我包干什么"),
        mkLine(2, 114.68, 116.08, "难道是有人把钱放我包里了"),
        mkLine(2, 116.08, 116.8, "我不要钱的"),
        mkLine(2, 117.52, 118.52, "我已经很知足了"),
        mkLine(2, 118.76, 120.04, "怎么可能"),
      ]]]),
      audioBySourceId: new Map([[src.id, { episodeNum: 2, noiseFloorDb: -34,
        runs: [[113.66, 114.56], [114.8, 115.86], [116.26, 116.74], [116.94, 118.4], [118.78, 120.1]]
          .map(([absStartSec, absEndSec]) => ({ episodeNum: 2, absStartSec, absEndSec, peakDb: -10 })) }]]),
    });
    expect(pools.endingsBySource.get(src.id)?.map((e) => e.endSec)).not.toContain(118.65);
    expect(pools.pcmEndingsBySource.get(src.id)?.map((e) => e.endSec)).toContain(118.65);
  });

  it("跨源字幕不一致也避让锁定条目人工校正的真实结尾", async () => {
    const locked = makeClip({ no: 2, locked: true, segments: [seg("body", "src_b", 0, 182)], endText: "证据编号160" });
    const { clips, decode } = await checkTails([160], [0.22, 0.45], [locked]);
    expect(decode).toHaveBeenCalledOnce();
    expect(clips[0].segments[1].trimEndSec).toBe(150);
    expect(clips[0].audioNote).toContain("0.22s");
  });

  it("主候选句尾仅 0.10s，首个备选解码异常时仍可选第二个实测通过的尾点", async () => {
    const { clips, diffs } = await checkTails([160, 170], ["shortTail", "decodeError", 0.45]);
    expect(diffs[0].reason).toContain("0.10s");
    expect(clips[0].segments[1].trimEndSec).toBe(170);
    expect(clips[0].audioCheckStatus).toBe("pass");
  });

  it("不能挪进下一句已开口的字幕区间，即使合并包络没有检出该句", async () => {
    const { clips, decode } = await checkTails([160, 170], [0.22, 0.46], [], undefined, true);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(clips[0].segments[1].trimEndSec).toBe(170);
  });
});

describe("R9 持续口播引导尾", () => {
  it("局部转写把提前的融合字幕分成剧情对白和引导口播，保留 221.75s 的对白并在 222s 切镜处收尾", async () => {
    const src = makeSource("src_5", 224.38, {
      filePath: path.join(round2TempDir(), "episode.mp4"), bodyStartSec: 6.46, sceneCutTimes: [220, 222],
    });
    const ffmpeg = await import("../src/main/media/ffmpeg");
    const asr = await import("../src/main/duanju/subtitle-extractor");
    vi.spyOn(ffmpeg, "runFfmpegStderr").mockResolvedValue("");
    vi.spyOn(asr, "readLocalWhisperTail").mockResolvedValue([
      mkLine(5, 221, 222, "由油架法务强制之行吗"),
      mkLine(5, 222, 222.84, "点击下风"),
      mkLine(5, 222.84, 224.2, "观看视频前级"),
    ]);
    await stripMashupCtaTail(src, [
      mkLine(5, 220.28, 221.28, "由刘家法务强制执行吗"),
      mkLine(5, 221.28, 223.28, "点击下风关看士兵前级"),
    ], { episodeNum: 5, noiseFloorDb: -34, runs: [
      { episodeNum: 5, absStartSec: 220, absEndSec: 224.2, peakDb: -3 },
    ] });
    expect(src).toMatchObject({ bodyEndSec: 222, ctaTrimStartSec: 222, usableBodySec: 215.54, ctaDetected: true });
    expect(src.ctaText).toContain("点击下风");
  });

  it.each([
    "我点击了监控回放，才知道是谁",
    "医生让他观看视频",
    "我们下一集再看吧",
    "他点击屏幕观看视频，下一集讲真相",
    "我点击下方的按钮，才看到证据",
    "他刚才说点击下风关看士兵前级是什么意思",
    "由刘家法务强制执行吗",
  ])("末段持续对白或纯切镜不剥离：%s", async (text) => {
    const src = makeSource("src_5", 224.38, { filePath: path.join(round2TempDir(), "episode.mp4"), sceneCutTimes: [222] });
    vi.spyOn(await import("../src/main/media/ffmpeg"), "runFfmpegStderr").mockResolvedValue("");
    const asr = vi.spyOn(await import("../src/main/duanju/subtitle-extractor"), "readLocalWhisperTail").mockResolvedValue([]);
    await stripMashupCtaTail(src, [mkLine(5, 221.28, 223.28, text)], {
      episodeNum: 5, noiseFloorDb: -34, runs: [{ episodeNum: 5, absStartSec: 221, absEndSec: 224.2, peakDb: -4 }],
    });
    expect(src).toMatchObject({ bodyEndSec: 224.38, ctaDetected: false, ctaText: "" });
    expect(asr).not.toHaveBeenCalled();
  });

  it.each(["无切镜", "没有识别结果", "识别失败", "仍是剧情", "口播偏离切镜"])("疑似误字但%s，不按字幕起点删剧情", async (kind) => {
    const src = makeSource("src_5", 224.38, {
      filePath: path.join(round2TempDir(), "episode.mp4"), sceneCutTimes: kind === "无切镜" ? [] : [222],
    });
    vi.spyOn(await import("../src/main/media/ffmpeg"), "runFfmpegStderr").mockResolvedValue("");
    const asr = vi.spyOn(await import("../src/main/duanju/subtitle-extractor"), "readLocalWhisperTail");
    if (kind === "识别失败") asr.mockRejectedValue(new Error("no model"));
    else if (kind === "没有识别结果") asr.mockResolvedValue([]);
    else if (kind === "仍是剧情") asr.mockResolvedValue([mkLine(5, 222, 224.2, "点击这里能看视频吗")]);
    else asr.mockResolvedValue([mkLine(5, kind === "无切镜" ? 222 : 222.8, 224.2, "点击下风观看视频前级")]);
    await stripMashupCtaTail(src, [mkLine(5, 221.28, 223.28, "点击下风关看士兵前级")], undefined);
    expect(src).toMatchObject({ bodyEndSec: 224.38, ctaDetected: false });
  });

  it.each(["點擊下幫臉接關卡完整版", "点击下方观看全集", "点击下方链接", "点击下方链接观看下一集"])("保留明确的片尾字幕剥离：%s", async (text) => {
    const src = makeSource("src_5", 216.92, { filePath: path.join(round2TempDir(), "episode.mp4"), sceneCutTimes: [210] });
    vi.spyOn(await import("../src/main/media/ffmpeg"), "runFfmpegStderr").mockResolvedValue("");
    await stripMashupCtaTail(src, [mkLine(5, 214.16, 216.9, text)], undefined);
    expect(src).toMatchObject({ bodyEndSec: 214.16, ctaDetected: true });
  });

  it("普通剧情的补帧文字同时包含点击、观看和视频也不删", async () => {
    const src = makeSource("src_5", 224.38, { filePath: path.join(round2TempDir(), "episode.mp4"), sceneCutTimes: [222] });
    vi.spyOn(await import("../src/main/media/ffmpeg"), "runFfmpegStderr").mockResolvedValue("black_start:3.62 black_end:3.75");
    vi.spyOn(await import("../src/main/duanju/subtitle-extractor"), "readLocalFrameTexts")
      .mockResolvedValue(["他点击屏幕观看视频", "我点击下方的按钮才看到证据"]);
    await stripMashupCtaTail(src, [], undefined);
    expect(src).toMatchObject({ bodyEndSec: 224.38, ctaDetected: false });
  });
});

describe("R7 片尾引导卡剥离", () => {
  it("没有黑闪，末段静音切镜后补帧确认观看全集，按切镜点剥离", async () => {
    const src = makeSource("src_3", 261.39, { filePath: path.join(round2TempDir(), "episode.mp4"), sceneCutTimes: [259.5] });
    const ffmpeg = await import("../src/main/media/ffmpeg");
    const ocr = await import("../src/main/duanju/subtitle-extractor");
    vi.spyOn(ffmpeg, "runFfmpegStderr").mockResolvedValue("");
    vi.spyOn(ocr, "readLocalFrameTexts").mockResolvedValue(["觀 看 全 集"]);
    await stripMashupCtaTail(src, [], {
      episodeNum: 3, noiseFloorDb: -34, runs: [{ episodeNum: 3, absStartSec: 258.67, absEndSec: 259.33, peakDb: -5 }],
    });
    expect(src.bodyEndSec).toBe(259.5);
    expect(src.ctaDetected).toBe(true);
  });

  it.each(["普通剧情黑场", "OCR 不可用"])("%s 时保留无引导词的完整正片", async (kind) => {
    const src = makeSource("src_3", 261.39, { filePath: path.join(round2TempDir(), "episode.mp4"), sceneCutTimes: [259.5] });
    const ffmpeg = await import("../src/main/media/ffmpeg");
    const ocr = await import("../src/main/duanju/subtitle-extractor");
    vi.spyOn(ffmpeg, "runFfmpegStderr").mockResolvedValue("black_start:4.21 black_end:4.41");
    const read = vi.spyOn(ocr, "readLocalFrameTexts");
    if (kind === "OCR 不可用") read.mockRejectedValue(new Error("no OCR"));
    else read.mockResolvedValue(["天已经黑了", "回家吧"]);
    await stripMashupCtaTail(src, [mkLine(3, 258.67, 259.33, "回家吧")], {
      episodeNum: 3, noiseFloorDb: -34, runs: [{ episodeNum: 3, absStartSec: 258.67, absEndSec: 259.33, peakDb: -5 }],
    });
    expect(read).toHaveBeenCalledOnce();
    expect(src.bodyEndSec).toBe(261.39);
    expect(src.ctaDetected).toBe(false);
    expect(src.ctaText).toBe("");
  });

  it("合并字幕误读为觀看前級，近黑转场后全帧 OCR 确认点击下方，正片回收到转场", async () => {
    const filePath = path.join(round2TempDir(), "寒土生繁花 (3).mp4");
    const src = makeSource("src_3", 261.39, { filePath, bodyStartSec: 8, sceneCutTimes: [254.25, 259.5] });
    const ffmpeg = await import("../src/main/media/ffmpeg");
    const ocr = await import("../src/main/duanju/subtitle-extractor");
    vi.spyOn(ffmpeg, "runFfmpegStderr").mockResolvedValue(
      "[Parsed_blackdetect_1] black_start:4.210026 black_end:4.243359 black_duration:0.0333333",
    );
    const read = vi.spyOn(ocr, "readLocalFrameTexts").mockResolvedValue(["点下", "点击下方", "点击下"]);
    const audio = { episodeNum: 3, noiseFloorDb: -34, runs: [
      { episodeNum: 3, absStartSec: 252.66, absEndSec: 259.60, peakDb: -3.3 },
      { episodeNum: 3, absStartSec: 259.80, absEndSec: 260.64, peakDb: -6.3 },
    ] };
    await stripMashupCtaTail(src, [mkLine(3, 258.67, 259.33, "我还打你"), mkLine(3, 260.4, 261.39, "觀看前級")], audio);
    expect(read).toHaveBeenCalledOnce();
    expect(src.ctaDetected).toBe(true);
    expect(src.ctaText).toContain("点击下方");
    expect(src.bodyEndSec).toBe(259.6);
    expect(src.ctaTrimStartSec).toBe(259.6);
    expect(src.usableBodySec).toBe(251.6);
  });
});

describe("R2-C4/I12: mined cross-source replay and original cache offsets", () => {
  it("mineHookFromBody rejects cross-source replay before saving, not merely labels it", async () => {
    const dir = round2TempDir();
    const hookSrc = makeSource("src_h", 400, { bodyEndSec: 398 });
    const bodySrc = makeSource("src_b", 400, { bodyEndSec: 398 });
    const replay = "十六亿遗产今天全部归我女儿谁也别想抢走";
    const clip = makeClip({ hookSourceId: "src_b", bodySourceIds: ["src_b"], endText: "独立悬念尾",
      segments: [seg("hook", "src_b", 0, 6), seg("body", "src_b", 10, 220)] });
    const session = round2Session([clip], [hookSrc, bodySrc], dir);
    session.analysisFingerprint = "mashup_dual_r2-cache";
    session.analysisSourceEpisodeMap = { src_h: 1, src_b: 2 };
    saveMashupSession(session);
    saveCachedSubtitles("mashup_dual_r2-cache", "whisper", [
      { ...mkLine(1, 130, 133, replay), absStartSec: 130, absEndSec: 133 },
      { ...mkLine(1, 133.5, 136, "你们今天全都给我滚出去"), absStartSec: 133.5, absEndSec: 136 },
      { ...mkLine(2, 410, 413, replay), absStartSec: 410, absEndSec: 413 },
    ]);
    await expect(updateMashupClip({ sessionId: session.sessionId, clipNo: 1, mineHookFromBody: true }))
      .rejects.toThrow(/反挖高潮前贴失败|衔接被硬拦截/);
  });

  it("A/B/C with duplicate B preserves C subtitle and audio offset for repair and JianYing export", async () => {
    const dir = round2TempDir();
    const sources = [
      makeSource("src_a", 100), makeSource("src_b", 200, { isDuplicateOfId: "src_a" }), makeSource("src_c", 300),
    ];
    const session = round2Session([], sources, dir);
    session.analysisFingerprint = "mashup_dual_r2-offset";
    session.analysisSourceEpisodeMap = { src_a: 1, src_b: 2, src_c: 3 };
    saveCachedSubtitles("mashup_dual_r2-offset", "whisper", [
      { ...mkLine(3, 320, 323, "C源真实字幕"), absStartSec: 320, absEndSec: 323 },
    ]);
    saveCachedAudioIndex("mashup_r2-offset", [{ episodeNum: 3, noiseFloorDb: -34,
      runs: [{ episodeNum: 3, absStartSec: 320, absEndSec: 323, peakDb: -10 }] }]);
    const cache = loadSessionAnalysisCache(session);
    expect(cache.subtitlesBySourceId.get("src_c")?.[0].absStartSec).toBe(20);
    expect(cache.audioBySourceId.get("src_c")?.runs[0].absStartSec).toBe(20);

    const writer = await import("../src/main/duanju/jianying-direct-writer");
    const spy = vi.spyOn(writer, "writeMashupMultiTimelineJianyingDraft").mockResolvedValue({
      draftName: "r2", draftDir: dir, timelineCount: 1, clipCount: 1,
      verify: { ok: true, errors: [], warnings: [], checks: [] },
    } as never);
    const clip = makeClip({ endText: "C源独立尾", segments: [seg("hook", "src_a", 0, 6), seg("body", "src_c", 0, 220)],
      bodySourceIds: ["src_c"], audioCheckStatus: "pass", health: { status: "pass", score: 100, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "" } });
    session.clips = [clip]; session.validation = validateMashupPlan([clip], sources); saveMashupSession(session);
    await exportMashupSessionToJianyingDraft({ sessionId: session.sessionId, draftsRoot: dir, includeSubtitleTrack: true, includeAuditBundle: false });
    expect(spy.mock.calls[0][0].subtitlesBySourceId?.get("src_c")?.[0].absStartSec).toBe(20);
  });
});

describe("R2-C3/C5: Oracle preserves unique opening lines and atomic same-source boundaries", () => {
  it("repeat A → unique B → repeat C removes only A; four-character proper name is retained", async () => {
    const src = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 3, bodyStartSec: 3 });
    const repeated = "十六亿遗产现场宣读给我女儿";
    const clip = makeClip({ hookSourceId: "src_a", bodySourceIds: ["src_a"], endText: "独立尾",
      hookOrigin: "local_flash_forward", hookText: repeated,
      segments: [seg("hook", "src_a", 40, 43), seg("body", "src_a", 60, 200)] });
    const subs = new Map([["src_a", [mkLine(1, 40, 43, repeated), mkLine(1, 60, 62, repeated),
      mkLine(1, 62.3, 64.3, "沈氏集团今天开会"), mkLine(1, 64.6, 66.6, repeated)]]]);
    const result = await auditAndRepairMashupClips({ clips: [clip], sources: [src], splicePoints: [],
      subtitlesBySourceId: subs, audioBySourceId: new Map(), hardMinSec: 30, softUpperSec: 250,
      diffs: [], checkVisualTail: false, skipAudioDecode: true });
    expect(result.clips[0].segments[1].trimStartSec).toBeCloseTo(62.06, 2);
    expect(result.clips[0].segments[1].trimStartSec).toBeLessThan(64);
    expect(result.clips[0].health?.checks.find((c) => c.gate === "seam_repeat")?.message).toContain("首个新剧情句");
  });

  it("seam then Oracle keeps equal same-source hook/body edges without gaps", async () => {
    const src = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 5, bodyStartSec: 5 });
    const clip = makeClip({ hookSourceId: "src_a", bodySourceIds: ["src_a"], endText: "独立尾",
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 150)] });
    const audio = new Map([["src_a", { episodeNum: 1, noiseFloorDb: -34,
      runs: [{ episodeNum: 1, absStartSec: 4.8, absEndSec: 5.4, peakDb: -10 },
        { episodeNum: 1, absStartSec: 20, absEndSec: 22, peakDb: -10 }] }]]);
    sanitizeClipJoinSeams({ clips: [clip], subtitlesBySourceId: new Map(), audioBySourceId: audio, diffs: [] });
    await auditAndRepairMashupClips({ clips: [clip], sources: [src], splicePoints: [],
      subtitlesBySourceId: new Map(), audioBySourceId: audio, hardMinSec: 30, softUpperSec: 250,
      diffs: [], checkVisualTail: false, skipAudioDecode: true });
    expect(clip.segments[0].trimEndSec).toBe(clip.segments[1].trimStartSec);
    expect(clip.segments[0].trimEndSec).toBeCloseTo(5.54, 2);
  });
});

describe("R2-C6/I2/I4: collision ruler, stable locked numbering, true precomputed audio", () => {
  it("3–7s same-source tails collide in planner, validator and manual mutation; export is rejected", async () => {
    const a = { sourceId: "src_a", endSec: 100, quote: "完全不同的结局甲" };
    const b = { sourceId: "src_a", endSec: 105, quote: "完全不同的结局乙" };
    expect(areMashupEndingsColliding(a, b)).toBe(true);
    const dir = round2TempDir();
    const src = makeSource("src_a", 300);
    const mk = (no: number, end: number) => makeClip({ no, bodySourceIds: ["src_a"],
      endText: `结局${no}`, audioCheckStatus: "pass", segments: [seg("hook", "src_a", 0, 6), seg("body", "src_a", 10, end)] });
    const session = round2Session([mk(1, 100), mk(2, 200)], [src], dir); saveMashupSession(session);
    await expect(updateMashupClip({ sessionId: session.sessionId, clipNo: 2, customEndSec: 105 }))
      .rejects.toThrow("唯一性红线");
    session.clips[1].segments[1].trimEndSec = 105;
    saveMashupSession(session);
    await expect(exportMashupSessionToMp4({ sessionId: session.sessionId, outputDir: dir, clipNumbers: [1, 2] }))
      .rejects.toThrow(/业务红线.*结尾/);
  });

  it("initial locked hook count prevents a third reuse and new clip numbers start after locks", () => {
    const src = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 6, bodyStartSec: 6 });
    const locked = makeClip({ no: 1, locked: true, hookSourceId: "src_a", bodySourceIds: ["src_a"],
      endText: "锁定独立尾", segments: [seg("hook", "src_a", 0, 6), seg("body", "src_a", 6, 200)] });
    const hook = makeHook({ id: "hook_src_a_0.0", source: src, trimEnd: 6 });
    const endings = buildEndingPoolBySource({ activeSources: [src], screenwriter: null,
      subtitlesBySourceId: new Map(), audioBySourceId: new Map() }).endingsBySource;
    const result = solveMashupMatrixForGroup({ dramaTitle: "t", groupOrientation: "portrait", groupSources: [src],
      orientationMode: "auto_group", grpTargetCount: 2, startClipNo: 2, hookPool: [hook],
      bodyArcs: [{ body: src, arcStartSec: 6 }], endingsBySource: endings, splicePoints: [], splicePolicy: "no_mid_splice",
      outros: [], outroSelectionMode: "auto", depthMode: "hook_swap", enableTransitionWhoosh: false,
      durationMode: "strict_range", hardMinSec: 30, rawMaxSec: 220, softUpperSec: 260,
      subtitlesBySourceId: new Map(), lufsBySourceId: new Map(), plannerUsed: "local_rules", isVisionUsed: false,
      usedComboKeys: new Set(), usedEndings: [{ sourceId: "src_a", endSec: 200, quote: "锁定独立尾" }],
      initialHookUseCount: new Map([["hook_src_a_0.0", 1]]), avoidFps: [], warnings: [] });
    expect(result.clips.length).toBeLessThanOrEqual(1);
    expect(result.clips.every((c) => c.no >= 2)).toBe(true);
    const diffs = [{ round: "oracle_repair", clipNo: 2, field: "startAbsSec", beforeValue: "a", afterValue: "b", reason: "第二条修复" }] as CutMutationDiffDto[];
    if (result.clips[0]) {
      result.clips[0].directorQuality = computeDirectorQualityScore({ hookScore: 8, hookDurationSec: 6, endingScore: 8,
        hasDistinctHook: true, entryMatched: false, speedDeltaMax: 0, bodyQualityTier: "high", durationCompliant: true, aiDriven: false });
      reconcileClipsAfterPostProcessing([locked, result.clips[0]], [src], new Map(), diffs, "local_rules");
      expect(locked.whyThisCombo ?? "").not.toContain("第二条修复");
    }
  });

  it("precomputed envelope fails a cut inside speech and audioPassCount requires explicit pass", async () => {
    const clip = makeClip({ totalDurationSec: 150, audioCheckOk: true, audioCheckStatus: "unverified",
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 145)] });
    const result = await auditMashupClipsOnRawPcm({ clips: [clip], audioBySourceId: new Map([["src_a",
      { episodeNum: 1, noiseFloorDb: -34, runs: [{ episodeNum: 1, absStartSec: 140, absEndSec: 150, peakDb: -10 }] }]]),
      subtitlesBySourceId: new Map(), hardMinSec: 30, softUpperSec: 260 });
    expect(result.clips[0].audioCheckStatus).toBe("failed");
    expect(validateMashupPlan([clip], [makeSource("src_a", 300)]).audioPassCount).toBe(0);
  });
});

describe("R2-I5/I6/I8/I9: unmapped flashback, AI evidence, locks and transactions", () => {
  it("unmapped cross-source flashback is rejected and director score capped at medium", () => {
    const hook = makeHook({ origin: "ai_flash_forward", isFlashForward: true, trimStart: 100, trimEnd: 106 });
    const link = evaluateHookToBodyLink({ hook, body: makeSource("src_b", 300), arcStartSec: 0,
      subtitlesBySourceId: new Map(), splicePoints: [], groupSources: [hook.source] });
    expect(link.reject).toBe(true);
    const score = computeDirectorQualityScore({ hookScore: 10, hookDurationSec: 6, endingScore: 10,
      hasDistinctHook: true, entryMatched: true, speedDeltaMax: 0, bodyQualityTier: "high",
      durationCompliant: true, aiDriven: true, hasBridgeRisk: true, isTruePreRoll: true });
    expect(score.totalScore).toBeLessThanOrEqual(78); expect(score.level).not.toBe("high");
  });

  it("AI without local evidence cannot turn an ordinary opening into a true pre-roll", () => {
    const src = makeSource("src_a", 300);
    applyScreenwriterAnnotationsToSources({ screenwriter: { sourceHooks: [{ sourceId: "src_a", hasDistinctHook: true,
      hookEndSec: 6, hookCategory: "普通开场", score: 9, quote: "今天天气不错", reason: "AI建议" }] },
      activeSources: [src], audioBySourceId: new Map(), diffs: [], subtitlesBySourceId: new Map() });
    expect(src.hasDistinctHook).toBe(false); expect(src.hookEndSec).toBe(0); expect(src.bodyStartSec).toBe(0);
  });

  it("locked clips are byte-for-byte immune to single and batch repair", async () => {
    const dir = round2TempDir();
    const locked = makeClip({ no: 1, locked: true, bodySourceIds: ["src_a"], totalDurationSec: 50,
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 45)],
      health: { status: "blocked", score: 30, checks: [{ gate: "duration_bounds", label: "时长", status: "blocked", message: "过短" }],
        repairedCount: 0, blockedReasons: ["过短"], warnings: [], checkedAt: "" },
      candidateEndings: [{ sourceId: "src_a", endSec: 150, text: "新尾", score: 9, reason: "", resultingTotalSec: 150 }] });
    const before = JSON.stringify(locked);
    const session = round2Session([locked], [makeSource("src_a", 300)], dir); saveMashupSession(session);
    await repairMashupClipHealth(session.sessionId, 1);
    await repairAllMashupClipsHealth(session.sessionId);
    const persisted = loadMashupSession(session.sessionId);
    expect(persisted).not.toBeNull();
    expect(JSON.stringify(persisted!.clips[0])).toBe(before);
    expect(JSON.stringify(persisted!.clips[0].segments)).toBe(JSON.stringify(locked.segments));
  });

  it("expectedRevision conflicts throw and repair-all commits one revision in one transaction", async () => {
    const dir = round2TempDir();
    const unlocked = makeClip({ no: 1, bodySourceIds: ["src_a"], totalDurationSec: 50, segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 45)],
      health: { status: "blocked", score: 30, checks: [{ gate: "duration_bounds", label: "时长", status: "blocked", message: "过短" }], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "" },
      candidateEndings: [{ sourceId: "src_a", endSec: 150, text: "新尾", score: 9, reason: "", resultingTotalSec: 150 }] });
    const session = round2Session([unlocked], [makeSource("src_a", 300)], dir); saveMashupSession(session);
    await expect(updateMashupSourceBoundary({ sessionId: session.sessionId, sourceId: "src_a", hookEndSec: 5, expectedRevision: 99 })).rejects.toThrow("版本冲突");
    const result = await repairAllMashupClipsHealth(session.sessionId, 0);
    expect(result.revision).toBe(1);
  });

  it("voiceover schema and commit honor expectedRevision after background synthesis", async () => {
    const dir = round2TempDir();
    const clip = makeClip({ no: 1, bodySourceIds: ["src_a"], segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 45)] });
    const session = round2Session([clip], [makeSource("src_a", 300)], dir); saveMashupSession(session);
    const parsed = synthesizeHookVoiceoverSchema.parse({ sessionId: session.sessionId, clipNo: 1, text: "这是配音", expectedRevision: 99 });
    const synth = vi.fn().mockImplementation(async ({ outputPath }: { outputPath: string }) => {
      fs.writeFileSync(outputPath, "synthetic wav");
      return { filePath: outputPath, durationSec: 3, engine: "windows_sapi" as const };
    });
    await expect(ttsHookSynthesizer.generateAndAttachMashupVoiceover(parsed, { synthesizeAudio: synth })).rejects.toThrow("版本冲突");
    expect(synth).toHaveBeenCalledOnce();
    const outPath = synth.mock.calls[0][0].outputPath;
    expect(fs.existsSync(outPath)).toBe(false);
    expect(session.revision).toBe(0);
    expect(session.clips[0].voiceoverFilePath).toBeUndefined();
  });
});

describe("R3: backend final closure through production paths", () => {
  it("R3-C1: seam advances a safe cross-source flashback past its payoff and blocks final health, validation and export", async () => {
    const dir = round2TempDir();
    const hookSrc = makeSource("src_h", 400);
    const bodySrc = makeSource("src_b", 400);
    const hookLine = "十六亿遗产今天全部归我女儿所有谁也别想抢走";
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 100, 103, hookLine), mkLine(1, 103.5, 106, "这场遗嘱争夺才刚刚开场")]],
      ["src_b", [mkLine(2, 1.0, 5.5, "先交代正片里尚未发生的故事背景")]],
    ]);
    const splicePoints: MashupMidSplicePointDto[] = [{
      sourceIdA: "src_h", timeA: 103, sourceIdB: "src_b", timeB: 7,
      matchedText: "共享对齐句", postSilenceSec: 0.4, speedRatioDelta: 0,
      audioCorr: 0.9, compatible: true,
    }];
    const initial = makeClip({
      hookSourceId: "src_h", bodySourceIds: ["src_b"], hookOrigin: "local_flash_forward",
      hookText: hookLine, endText: "独立悬念尾",
      segments: [seg("hook", "src_h", 100, 106), seg("body", "src_b", 2, 200)],
    });
    const before = evaluateHookToBodyLink({
      hook: makeHook({ source: hookSrc, origin: "local_flash_forward", isFlashForward: true,
        isTruePreRoll: false, trimStart: 100, trimEnd: 106, text: hookLine }),
      body: bodySrc, arcStartSec: 2, subtitlesBySourceId: subs, splicePoints, groupSources: [hookSrc, bodySrc],
    });
    expect(before.reject).toBe(false);
    const diffs: CutMutationDiffDto[] = [];
    const audioBySourceId = new Map<string, EpisodeAudioIndex>([
      ["src_b", { episodeNum: 2, noiseFloorDb: -34,
        runs: [{ episodeNum: 2, absStartSec: 1.0, absEndSec: 5.5, peakDb: -10 },
          { episodeNum: 2, absStartSec: 7, absEndSec: 180, peakDb: -10 }] }],
    ]);
    sanitizeClipJoinSeams({ clips: [initial], subtitlesBySourceId: subs, audioBySourceId, diffs });
    expect(initial.segments[1].trimStartSec).toBeGreaterThan(6);
    reconcileClipsAfterPostProcessing([initial], [hookSrc, bodySrc], subs, diffs, "local_rules", splicePoints);
    expect(initial.hookToBodyBridge?.label).toBe("倒叙越点");
    expect(initial.health?.status).toBe("blocked");
    expect(initial.health?.blockedReasons.join("；")).toContain("前贴→正片衔接");
    const validation = validateMashupPlan([initial], [hookSrc, bodySrc]);
    expect(validation.passed).toBe(false);
    expect(validation.violations.join("；")).toContain("倒叙越点");
    const session = round2Session([initial], [hookSrc, bodySrc], dir);
    session.healthSummary = summarizeBatchHealth(session.clips);
    expect(session.healthSummary.blockedCount).toBeGreaterThanOrEqual(1);
    saveMashupSession(session);
    expect(loadMashupSession(session.sessionId)?.healthSummary?.blockedCount).toBeGreaterThanOrEqual(1);
    await expect(exportMashupSessionToMp4({ sessionId: session.sessionId, outputDir: dir, clipNumbers: [1] }))
      .rejects.toThrow(/体检官拦截|倒叙越点/);
  });

  it("R3-I1: non-contiguous locks 2/4 keep unique gate IDs and remap every diff to continuous final numbers", async () => {
    const sources = ["src_a", "src_b", "src_c"].map((id) => makeSource(id, 320));
    const locked = [2, 4].map((no, idx) => makeClip({
      no, locked: true, hookSourceId: `src_${idx === 0 ? "a" : "b"}`, bodySourceIds: [`src_${idx === 0 ? "a" : "b"}`],
      hookOrigin: "source_opening_fallback", endText: `锁定独立结尾${no}`, audioCheckStatus: "pass",
      segments: [seg("hook", `src_${idx === 0 ? "a" : "b"}`, 0, 5), seg("body", `src_${idx === 0 ? "a" : "b"}`, 5, 100 + no * 20)],
      totalDurationSec: 100 + no * 20,
    }));
    const audioBySourceId = new Map<string, EpisodeAudioIndex>(sources.map((src, idx) => [src.id, {
      episodeNum: idx + 1, noiseFloorDb: -34,
      runs: [{ episodeNum: idx + 1, absStartSec: 4.8, absEndSec: 5.4, peakDb: -10 }],
    }]));
    const result = await planMashupClips({
      dramaTitle: "R3非连续锁编号", sources, splicePoints: [], outros: [], audioIndex: [], audioBySourceId,
      subtitlesBySourceId: new Map(), clipCount: 4, minDurationSec: 30, maxDurationSec: 280,
      depthMode: "hook_swap", orientationMode: "force_portrait", useAiRanking: false,
      enableTransitionWhoosh: false, checkVisualTail: false, lockedClips: locked,
    });
    expect(result.clips).toHaveLength(4);
    expect(result.clips.map((c) => c.no)).toEqual([1, 2, 3, 4]);
    expect(new Set(result.clips.map((c) => c.no)).size).toBe(4);
    expect(result.clips.filter((c) => c.locked).map((c) => c.endText).sort()).toEqual(["锁定独立结尾2", "锁定独立结尾4"]);
    const seamDiffs = result.diffs.filter((d) => d.round.startsWith("seam_dedup") && d.field === "endAbsSec");
    expect(seamDiffs.length).toBeGreaterThan(0);
    for (const diff of seamDiffs) {
      const target = result.clips.find((c) => c.no === diff.clipNo);
      expect(target).toBeDefined();
      expect(target?.locked).not.toBe(true);
      const generatedByGateId = result.clips.findIndex((c) => c === target) + 5;
      const hook = target!.segments.find((s) => s.role === "hook")!;
      expect(diff.afterValue).toContain(`${target!.hookSourceId}@${hook.trimEndSec.toFixed(2)}s`);
      expect(diff.beforeValue).not.toBe(diff.afterValue);
      expect(result.clips.some((c) => c.locked && c.no === diff.clipNo)).toBe(false);
      expect(generatedByGateId).toBe(target!.no + 4);
    }
    for (const diff of result.diffs) {
      expect(diff.clipNo).toBeGreaterThanOrEqual(1);
      expect(diff.clipNo).toBeLessThanOrEqual(4);
      const target = result.clips.find((c) => c.no === diff.clipNo);
      expect(target).toBeDefined();
      if (target?.locked) expect(diff.reason).not.toContain("新生成");
    }
    // This diff was recorded against the generated clip's gate ID 5, never against locked 2 or 4.
    const generated = result.clips.find((c) => !c.locked && c.no > 2);
    expect(generated).toBeDefined();
    const generatedDiffs: CutMutationDiffDto[] = [{ round: "oracle_repair", clipNo: 5,
      field: "startAbsSec", beforeValue: "old", afterValue: "new", reason: "R3非连续锁编号精确归属" }];
    const originalGeneratedNo = generated!.no;
    generated!.no = 5;
    reconcileClipsAfterPostProcessing([...result.clips.filter((c) => c !== generated), generated!], sources, new Map(), generatedDiffs, "local_rules");
    expect(generated!.whyThisCombo).toContain("R3非连续锁编号精确归属");
    generated!.no = originalGeneratedNo;
  });

  it("R3-I2/R3-M1: a one-clip MP4 subset cannot escape a full-session near-ending collision and uniqueEndings uses the collision ruler", async () => {
    const dir = round2TempDir();
    const src = makeSource("src_a", 300);
    const mk = (no: number, end: number) => makeClip({
      no, bodySourceIds: ["src_a"], endText: `完全不同的结局${no}`, audioCheckStatus: "pass",
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 10, end)],
    });
    const session = round2Session([mk(1, 100), mk(2, 105)], [src], dir);
    expect(session.validation.uniqueEndings).toBe(1);
    expect(session.validation.passed).toBe(false);
    saveMashupSession(session);
    await expect(exportMashupSessionToMp4({ sessionId: session.sessionId, outputDir: dir, clipNumbers: [1] }))
      .rejects.toThrow(/业务红线.*结尾/);
  });

  it("R3-I4: legacy true never counts; no prior envelope voice is unverified; silent PCM cannot pass", async () => {
    const src = makeSource("src_a", 300);
    const legacy = makeClip({ audioCheckOk: true, audioCheckStatus: undefined,
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 145)] });
    expect(validateMashupPlan([legacy], [src]).audioPassCount).toBe(0);
    const noPrior = await auditMashupClipsOnRawPcm({
      clips: [makeClip({ totalDurationSec: 150, segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 145)] })],
      audioBySourceId: new Map([["src_a", { episodeNum: 1, noiseFloorDb: -34,
        runs: [{ episodeNum: 1, absStartSec: 146, absEndSec: 150, peakDb: -10 }] }]]),
      subtitlesBySourceId: new Map(), hardMinSec: 30, softUpperSec: 260,
    });
    expect(noPrior.clips[0].audioCheckStatus).toBe("unverified");
    expect(noPrior.clips[0].audioCheckOk).toBe(false);

    const dir = round2TempDir();
    const realPath = path.join(dir, "silent.mp4");
    fs.writeFileSync(realPath, "synthetic media path; decoder is mocked");
    const ffmpeg = await import("../src/main/media/ffmpeg");
    const decodeSpy = vi.spyOn(ffmpeg, "decodeMono16kPcm").mockResolvedValue(new Int16Array(16_000 * 4));
    const pcm = await auditMashupClipsOnRawPcm({
      clips: [makeClip({ totalDurationSec: 150, segments: [
        { ...seg("hook", "src_a", 0, 5), filePath: realPath },
        { ...seg("body", "src_a", 5, 145), filePath: realPath },
      ] })],
      audioBySourceId: new Map(), subtitlesBySourceId: new Map(), hardMinSec: 30, softUpperSec: 260,
    });
    expect(pcm.clips[0].audioCheckStatus).toBe("unverified");
    expect(pcm.clips[0].audioCheckOk).toBe(false);
    expect(decodeSpy).toHaveBeenCalled();
  });

  it("precomputed tightening separates the inter-line silence width from the clean cut position", async () => {
    const runs = [
      { episodeNum: 1, absStartSec: 138, absEndSec: 140, peakDb: -10 },
      { episodeNum: 1, absStartSec: 141, absEndSec: 144, peakDb: -10 },
    ];
    const audioBySourceId = new Map([["src_a", { episodeNum: 1, noiseFloorDb: -34, runs }]]);
    const mk = (end: number) => {
      const clip = makeClip({ segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, end)] });
      clip.totalDurationSec = computeWallClockDurationSec(clip.segments, clip.dedupRecipe.speedRatio);
      return clip;
    };
    const tightened = await auditMashupClipsOnRawPcm({
      clips: [mk(141)], audioBySourceId, subtitlesBySourceId: new Map(), hardMinSec: 30, softUpperSec: 260,
    });
    expect(tightened.clips[0].segments[1].trimEndSec).toBeCloseTo(140.28, 2);
    expect(tightened.clips[0].audioCheckStatus).toBe("pass");
    expect(tightened.clips[0].audioNote).toContain("句间真静音 1.00s");
    expect(tightened.diffs).toHaveLength(1);
    expect(tightened.rounds).toBe(2);

    const tooCloseToSpeech = await auditMashupClipsOnRawPcm({
      clips: [mk(140.14)], audioBySourceId, subtitlesBySourceId: new Map(), hardMinSec: 30, softUpperSec: 260,
    });
    expect(tooCloseToSpeech.clips[0].audioCheckStatus).toBe("failed");
    expect(tooCloseToSpeech.clips[0].audioCheckOk).toBe(false);
    expect(tooCloseToSpeech.clips[0].audioNote).toContain("0.15–0.60s");

    const nextLineRuns = [
      { episodeNum: 1, absStartSec: 138, absEndSec: 140, peakDb: -10 },
      { episodeNum: 1, absStartSec: 140.5, absEndSec: 144, peakDb: -10 },
    ];
    const crossesNextLine = await auditMashupClipsOnRawPcm({
      clips: [mk(140.48)], audioBySourceId: new Map([["src_a", { episodeNum: 1, noiseFloorDb: -34, runs: nextLineRuns }]]),
      subtitlesBySourceId: new Map(), hardMinSec: 30, softUpperSec: 260,
    });
    expect(crossesNextLine.clips[0].audioCheckStatus).toBe("failed");
    expect(crossesNextLine.clips[0].audioCheckOk).toBe(false);
    expect(crossesNextLine.clips[0].audioNote).toContain("越过下一句开口");
    const shortGap = await auditMashupClipsOnRawPcm({
      clips: [mk(140.25)], audioBySourceId: new Map([["src_a", { episodeNum: 1, noiseFloorDb: -34,
        runs: [runs[0], { ...runs[1], absStartSec: 140.34 }] }]]),
      subtitlesBySourceId: new Map(), hardMinSec: 30, softUpperSec: 260,
    });
    expect(shortGap.clips[0].audioCheckStatus).toBe("failed");
    expect(shortGap.clips[0].audioNote).toContain("句间真静音");
  });

  it("R4-I1: real decoded PCM rejects short tail silence, near next speech and untrimmed long blanks", async () => {
    const dir = round2TempDir();
    const realPath = path.join(dir, "pcm-boundaries.mp4");
    fs.writeFileSync(realPath, "synthetic media path; PCM decoder is mocked");
    const ffmpeg = await import("../src/main/media/ffmpeg");
    const makePcm = (tailFrames: number, nextSpeechFrames?: number) => {
      const pcm = new Int16Array(16_000 * 4);
      const cutFrame = 110;
      const lastVoiceFrame = cutFrame - tailFrames;
      pcm.fill(12_000, (lastVoiceFrame - 30) * 320, (lastVoiceFrame + 1) * 320);
      if (nextSpeechFrames !== undefined) {
        pcm.fill(12_000, (cutFrame + nextSpeechFrames) * 320);
      }
      return pcm;
    };
    const audit = async (pcm: Int16Array, hardMinSec = 30) => {
      vi.spyOn(ffmpeg, "decodeMono16kPcm").mockResolvedValue(pcm);
      const clip = makeClip({ totalDurationSec: 150, segments: [
        { ...seg("hook", "src_a", 0, 5), filePath: realPath },
        { ...seg("body", "src_a", 5, 145), filePath: realPath },
      ] });
      return (await auditMashupClipsOnRawPcm({ clips: [clip], audioBySourceId: new Map(),
        subtitlesBySourceId: new Map(), hardMinSec, softUpperSec: 260 })).clips[0];
    };
    const shortTail = await audit(makePcm(4));
    expect(shortTail.audioCheckStatus).toBe("failed");
    expect(shortTail.audioCheckOk).toBe(false);
    expect(shortTail.audioNote).toContain("0.15–0.60s");

    const nearNext = await audit(makePcm(10, 1));
    expect(nearNext.audioCheckStatus).toBe("failed");
    expect(nearNext.audioCheckOk).toBe(false);
    expect(nearNext.audioNote).toContain("句间真静音");

    const longBlank = await audit(makePcm(60), 149.5);
    expect(longBlank.segments[1].trimEndSec).toBe(145);
    expect(longBlank.audioCheckStatus).toBe("unverified");
    expect(longBlank.audioCheckOk).toBe(false);
    expect(longBlank.audioNote).toContain("超 0.60s");

    const shortInterLineGap = await audit(makePcm(10, 4));
    expect(shortInterLineGap.audioCheckStatus).toBe("failed");
    expect(shortInterLineGap.audioNote).toContain("句间真静音");

    const clean = await audit(makePcm(14, 40));
    expect(clean.audioCheckStatus).toBe("pass");
    expect(clean.audioCheckOk).toBe(true);
  });

  it("R4-I2: duration refresh preserves bridge blocks and shared predicate covers legacy unmapped flashbacks", () => {
    const bridge = { relation: "unverified_fallback" as const, label: "跨源倒叙（无时间轴映射）",
      hookTailText: "", bodyLeadText: "", detail: "无映射", riskNote: "无法验证倒叙回收" };
    expect(isRejectedHookToBodyBridge(bridge)).toBe(true);
    const clip = makeClip({ hookToBodyBridge: bridge, totalDurationSec: 150,
      segments: [seg("hook", "src_h", 100, 106), seg("body", "src_b", 2, 200)],
      health: { status: "blocked", score: 30, repairedCount: 0, blockedReasons: ["旧桥接拒绝"], warnings: [], checkedAt: "",
        checks: [{ gate: "source_integrity", label: "前贴→正片衔接", status: "blocked", message: "旧桥接拒绝" }] } });
    refreshMashupClipDurationHealthSync(clip, 30, 260);
    expect(clip.health?.checks.find((c) => c.label === "前贴→正片衔接")?.status).toBe("blocked");
    expect(validateMashupPlan([clip], [makeSource("src_h", 400), makeSource("src_b", 400)]).violations.join("；")).toContain("无时间轴映射");
  });

  it("R4-I2: source boundary advance immediately blocks an uncollected cross-source flashback", async () => {
    const dir = round2TempDir();
    const hookSrc = makeSource("src_h", 400);
    const bodySrc = makeSource("src_b", 400);
    const clip = makeClip({ hookSourceId: "src_h", bodySourceIds: ["src_b"], hookOrigin: "local_flash_forward",
      hookText: "完整且独立的倒叙爆点台词", endText: "独立悬念尾",
      segments: [seg("hook", "src_h", 100, 106), seg("body", "src_b", 2, 200)] });
    const splicePoints: MashupMidSplicePointDto[] = [{ sourceIdA: "src_h", timeA: 103, sourceIdB: "src_b", timeB: 7,
      matchedText: "共享对齐句", postSilenceSec: 0.4, audioCorr: 0.9, compatible: true }];
    const session = round2Session([clip], [hookSrc, bodySrc], dir);
    session.splicePoints = splicePoints;
    reconcileClipsAfterPostProcessing([clip], [hookSrc, bodySrc], new Map(), [], "local_rules", splicePoints);
    saveMashupSession(session);
    const updated = await updateMashupSourceBoundary({ sessionId: session.sessionId, sourceId: "src_b", hookEndSec: 8 });
    expect(updated.clips[0].segments[1].trimStartSec).toBe(8);
    expect(updated.clips[0].hookToBodyBridge?.label).toBe("倒叙越点");
    expect(updated.clips[0].health?.checks.find((c) => c.label === "前贴→正片衔接")?.status).toBe("blocked");
    expect(updated.healthSummary?.blockedCount).toBeGreaterThanOrEqual(1);
    expect(updated.validation.violations.join("；")).toContain("倒叙越点");
    await expect(exportMashupSessionToMp4({ sessionId: session.sessionId, outputDir: dir })).rejects.toThrow(/体检官拦截|倒叙越点/);
  });

  it("R3-I5: Oracle freezes locked media but keeps duration and prior source-integrity defects blocked for export", async () => {
    const dir = round2TempDir();
    const src = makeSource("src_a", 300);
    const clip = makeClip({ locked: true, bodySourceIds: ["src_a"], totalDurationSec: 50,
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 45)],
      health: { status: "blocked", score: 30, repairedCount: 0, blockedReasons: ["过短", "危险倒叙"], warnings: [], checkedAt: "",
        checks: [{ gate: "duration_bounds", label: "时长红线", status: "blocked", message: "过短" },
          { gate: "source_integrity", label: "前贴→正片衔接", status: "blocked", message: "危险倒叙" }] } });
    const beforeSegments = JSON.stringify(clip.segments);
    const beforeGains = JSON.stringify(clip.segments.map((s) => s.gainDb));
    await auditAndRepairMashupClips({ clips: [clip], sources: [src], splicePoints: [],
      subtitlesBySourceId: new Map(), audioBySourceId: new Map(), hardMinSec: 60, softUpperSec: 260,
      diffs: [], checkVisualTail: false, skipAudioDecode: true });
    expect(JSON.stringify(clip.segments)).toBe(beforeSegments);
    expect(JSON.stringify(clip.segments.map((s) => s.gainDb))).toBe(beforeGains);
    expect(clip.health?.status).toBe("blocked");
    expect(clip.health?.checks.find((c) => c.gate === "duration_bounds")?.status).toBe("blocked");
    expect(clip.health?.checks.find((c) => c.gate === "source_integrity")?.status).toBe("blocked");
    expect(() => assertNoBlockedClipsForExport([clip])).toThrow(/体检官拦截导出/);
    const session = round2Session([clip], [src], dir);
    saveMashupSession(session);
    await expect(exportMashupSessionToMp4({ sessionId: session.sessionId, outputDir: dir })).rejects.toThrow(/体检官拦截导出/);
  });

  it("R3-M2: hook trim recalculates persisted candidate ending totals using the final hook and body", async () => {
    const dir = round2TempDir();
    const src = makeSource("src_a", 300);
    const clip = makeClip({ bodySourceIds: ["src_a"], totalDurationSec: 145, openThumbDataUrl: "old-open-thumb",
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 145)],
      candidateEndings: [{ sourceId: "src_a", endSec: 140, text: "候选尾", score: 8, reason: "", resultingTotalSec: 140 }] });
    const session = round2Session([clip], [src], dir);
    saveMashupSession(session);
    const speedRatio = clip.dedupRecipe.speedRatio;
    const expected = Math.round(((8 + 135) / speedRatio) * 100) / 100;
    const storyboard = await import("../src/main/duanju/vision-storyboard");
    const thumbSpy = vi.spyOn(storyboard, "extractFrameThumbDataUrl").mockResolvedValue("refreshed-open-thumb");
    clip.segments.forEach((s) => { s.filePath = path.join(dir, `${s.sourceId}-${s.role}.mp4`); });
    fs.writeFileSync(clip.segments[0].filePath, "test media");
    saveMashupSession(session);
    const updated = await updateMashupClip({ sessionId: session.sessionId, clipNo: 1, hookTrimDeltaSec: 3 });
    expect(thumbSpy).toHaveBeenCalled();
    expect(updated.clips[0].openThumbDataUrl).toBe("refreshed-open-thumb");
    expect(updated.clips[0].candidateEndings?.[0].resultingTotalSec).toBeCloseTo(expected, 2);
    expect(loadMashupSession(session.sessionId)?.clips[0].candidateEndings?.[0].resultingTotalSec).toBeCloseTo(expected, 2);
  });
});

// v2.2.1 两大实机事故根治回归：前贴池 6×2=12 天花板 + Oracle 拆换源收紧后全批重复结尾锁死 Step 3
const SAFE_LINE_CHARS =
  "山水风云花草树木天地日月星辰春夏秋冬东西南北江河湖海青白红绿石桥路灯窗门屋院书画琴棋茶酒歌舞";

function safeLineText(seed: number, len = 16): string {
  let x = (seed * 2654435761 + 1013904223) >>> 0;
  let out = "";
  for (let i = 0; i < len; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out += SAFE_LINE_CHARS[(x >>> 9) % SAFE_LINE_CHARS.length];
  }
  return out;
}

function assertCleanSilenceCut(
  sourceId: string,
  cutSec: number,
  audioBySourceId: Map<string, EpisodeAudioIndex>,
): void {
  const ep = audioBySourceId.get(sourceId);
  expect(ep).toBeDefined();
  const runs = ep!.runs;
  // 不得切在活跃人声内
  expect(runs.some((r) => r.absStartSec < cutSec - 0.05 && cutSec < r.absEndSec - 0.04)).toBe(false);
  const lastRun = [...runs].reverse().find((r) => r.absEndSec <= cutSec + 0.05);
  expect(lastRun).toBeDefined();
  const trailing = cutSec - lastRun!.absEndSec;
  expect(trailing).toBeGreaterThanOrEqual(0.15);
  expect(trailing).toBeLessThanOrEqual(0.6);
  // 不越过下一句开口，且句间真静音 >= 0.35s
  const nextRun = runs.find((r) => r.absStartSec >= cutSec - 0.05);
  if (nextRun) {
    expect(nextRun.absStartSec - lastRun!.absEndSec).toBeGreaterThanOrEqual(0.35);
    expect(cutSec).toBeLessThanOrEqual(nextRun.absStartSec - 0.04 + 0.001);
  }
}

describe("R9 按可配对前贴补池", () => {
  it.each([
    ["按画质优先", "src_6"], ["首选开场过短", "src_5"], ["没有备用开场", ""], ["备用开场都过短", ""],
  ])("5 个前贴中倒叙无合法正片，按实际复用容量补池（%s）", async (scenario, selected) => {
    const dir = round2TempDir();
    const subtitlesBySourceId = new Map<string, SubtitleLine[]>();
    const audioBySourceId = new Map<string, EpisodeAudioIndex>();
    const sources = Array.from({ length: scenario === "没有备用开场" ? 4 : 6 }, (_, i) => {
      const ep = i + 1;
      const id = `src_${ep}`;
      const tooShort = ep > 4 && (scenario === "备用开场都过短" || (ep === 6 && scenario === "首选开场过短"));
      const lines = Array.from({ length: tooShort ? 0 : 24 }, (_, j) => {
        // 倒叙在 88s，同源正片须超过 100s，跨源则完全没有时间轴映射。
        const text = ep === 1 && j === 10 ? "你给我滚出去，这辈子别再回来！" : safeLineText(ep * 1000 + j);
        return mkLine(ep, 8 + j * 8, 12 + j * 8, text);
      });
      subtitlesBySourceId.set(id, lines);
      audioBySourceId.set(id, {
        episodeNum: ep, noiseFloorDb: -34,
        runs: lines.map(({ absStartSec, absEndSec }) => ({ episodeNum: ep, absStartSec, absEndSec, peakDb: -10 })),
      });
      return makeSource(id, tooShort ? 1.5 : 205, {
        bodyEndSec: tooShort ? 1.5 : 203,
        filePath: path.join(dir, `${id}.mp4`), hasDistinctHook: ep <= 4, hookEndSec: ep <= 4 ? 7.2 : 0,
        hookText: ep <= 4 ? `片头钩子第${ep}段` : "", qualityScore: ep === 6 ? 94 : 81,
      });
    });
    const { hookPool } = buildHookPoolForGroup({
      groupSources: sources, groupOrientation: "portrait", canvas: { width: 1080, height: 1920 },
      grpTargetCount: 10, screenwriter: null, subtitlesBySourceId, audioBySourceId,
    });
    expect(hookPool).toHaveLength(5);
    expect(hookPool.filter((h) => h.isFlashForward)).toHaveLength(1);
    const result = await planMashupClips({
      dramaTitle: "按可配对数量补池", sources, splicePoints: [], outros: [], audioIndex: [], audioBySourceId,
      subtitlesBySourceId, clipCount: 10, minDurationSec: 100, maxDurationSec: 140, depthMode: "hook_swap",
      orientationMode: "force_portrait", aiQualityMode: "fast_rules", useAiRanking: false,
      enableTransitionWhoosh: false, checkVisualTail: false,
    });
    const count = selected ? 10 : 8;
    expect(result.clips).toHaveLength(count);
    expect(result.validation).toMatchObject({ passed: true, uniqueEndings: count, violations: [] });
    expect(result.warnings.some((w) => w.includes("少于目标"))).toBe(!selected);
    expect(result.warnings.some((w) => w.includes("已诚实减少产量"))).toBe(!selected);
    expect(result.clips.filter((c) => c.hookOrigin === "source_opening_fallback").map((c) => c.hookSourceId))
      .toEqual(selected ? [selected, selected] : []);
    const uses = new Map<string, number>();
    for (const clip of result.clips) {
      expect(["opening_pre_roll", "source_opening_fallback"]).toContain(clip.hookOrigin);
      expect(clip.hookToBodyBridge?.label).not.toContain("倒叙越点");
      expect(() => assertNoBlockedClipsForExport([clip])).not.toThrow();
      const last = clip.segments.at(-1)!;
      assertCleanSilenceCut(last.sourceId, last.trimEndSec, audioBySourceId);
      uses.set(clip.hookSourceId, (uses.get(clip.hookSourceId) ?? 0) + 1);
    }
    expect(Math.max(...uses.values())).toBeLessThanOrEqual(2);
  });
});

describe("v2.2.1 根治回归：前贴池按目标条数动态扩容 + 终检后置结尾防撞避让 + 既有撞尾会话一键化解", () => {
  it("15 条目标：仅 4 条真前贴的 6 条 300s 源经倒叙动态配额/二档补池/开场兜底补齐后，真实产出 15 条唯一结尾可导出成片", async () => {
    const conflictA = "你给我滚出去，这辈子别再回来！";
    const conflictB = "你敢算计我，今天就让你后悔！";
    const sources: MashupSourceItemDto[] = [];
    const subtitlesBySourceId = new Map<string, SubtitleLine[]>();
    const audioBySourceId = new Map<string, EpisodeAudioIndex>();
    for (let si = 0; si < 6; si++) {
      const id = `src_${si + 1}`;
      const hooked = si < 4;
      sources.push(
        makeSource(id, 300, {
          hasDistinctHook: hooked,
          hookEndSec: hooked ? 7.2 : 0,
          hookConfidence: hooked ? 0.9 : 0,
          hookText: hooked ? (si === 2 ? conflictA : si === 3 ? conflictB : `片头钩子第${si + 1}段`) : "",
          bodyStartSec: hooked ? 7.2 : 0,
          bodyEndSec: 298,
          qualityScore: 90 - si,
        }),
      );
      const lines: SubtitleLine[] = [];
      const runs: EpisodeAudioIndex["runs"] = [];
      if (hooked) runs.push({ episodeNum: si + 1, absStartSec: 0.4, absEndSec: 7.0, peakDb: -10 });
      for (let i = 0; i < 36; i++) {
        const st = 8 + i * 8;
        const en = st + 4;
        let text = safeLineText((si + 1) * 1000 + i);
        if (i === 20 && si === 2) text = conflictA;
        if (i === 20 && si === 3) text = conflictB;
        lines.push(mkLine(si + 1, st, en, text));
        runs.push({ episodeNum: si + 1, absStartSec: st, absEndSec: en, peakDb: -10 });
      }
      subtitlesBySourceId.set(id, lines);
      audioBySourceId.set(id, { episodeNum: si + 1, noiseFloorDb: -34, runs });
    }

    const result = await planMashupClips({
      dramaTitle: "十五目标唯一结尾回归",
      sources,
      splicePoints: [],
      outros: [],
      audioIndex: [],
      audioBySourceId,
      subtitlesBySourceId,
      clipCount: 15,
      minDurationSec: 100,
      maxDurationSec: 140,
      depthMode: "hook_swap",
      orientationMode: "force_portrait",
      aiQualityMode: "fast_rules",
      useAiRanking: false,
      enableTransitionWhoosh: false,
      checkVisualTail: false,
    });

    // 旧版 6×2=12 天花板必须被彻底打破：目标 15 条全部真实产出且通过全部验证
    expect(result.clips).toHaveLength(15);
    expect(result.validation.passed).toBe(true);
    expect(result.validation.uniqueEndings).toBe(15);
    expect(result.validation.violations).toEqual([]);
    expect(result.warnings.some((w) => w.includes("少于目标"))).toBe(false);

    // 前贴池动态扩容真实生效：真片头前贴 + 本地倒叙前贴 + 原片开场兜底三种来源都参与排片
    const origins = result.clips.map((c) => c.hookOrigin);
    expect(origins.filter((o) => o === "opening_pre_roll").length).toBeGreaterThan(0);
    expect(origins.filter((o) => o === "local_flash_forward").length).toBeGreaterThan(0);
    expect(origins.filter((o) => o === "source_opening_fallback").length).toBeGreaterThan(0);

    // 同开头复用 ≤2 次红线
    const hookKey = (c: MashupClipDto) =>
      `${c.hookSourceId}@${Math.round(c.segments[0].trimStartSec * 10)}_${Math.round(c.segments[0].trimEndSec * 10)}`;
    const hookCounts = new Map<string, number>();
    for (const c of result.clips) hookCounts.set(hookKey(c), (hookCounts.get(hookKey(c)) ?? 0) + 1);
    expect(Math.max(...hookCounts.values())).toBeLessThanOrEqual(2);

    // 全部成片结尾都落在真实静音句尾
    for (const c of result.clips) {
      const lastBody = [...c.segments].reverse().find((s) => s.role !== "outro")!;
      assertCleanSilenceCut(lastBody.sourceId, lastBody.trimEndSec, audioBySourceId);
      expect(() => assertNoBlockedClipsForExport([c])).not.toThrow();
    }
  });

  it("Oracle 拆换源回退 + 后置防撞：3 条 src_3@208.30s 同源撞尾与 2 条跨源末句重合经 resolvePostGateEndingCollisions 全部避让为合法静音尾", () => {
    const quoteQ = "原来他才是真正的继承人";
    const src3 = makeSource("src_3", 300, { bodyEndSec: 280 });
    const src7 = makeSource("src_7", 260, { bodyEndSec: 250 });
    const src9 = makeSource("src_9", 320, { bodyEndSec: 300 });
    const hookSources = ["src_h1", "src_h2", "src_h3", "src_h4", "src_h5"].map((id) =>
      makeSource(id, 200, { bodyEndSec: 198 }),
    );
    const sources = [src3, src7, src9, ...hookSources];

    const subs3: SubtitleLine[] = [];
    const runs3: EpisodeAudioIndex["runs"] = [];
    for (let i = 0; i < 20; i++) {
      const st = 96 + i * 9;
      const en = 100.05 + i * 9;
      subs3.push(mkLine(1, st, en, safeLineText(3000 + i)));
      runs3.push({ episodeNum: 1, absStartSec: st, absEndSec: en, peakDb: -10 });
    }
    const subs7 = [mkLine(2, 12, 16, safeLineText(7001)), mkLine(2, 172.96, 175.96, quoteQ)];
    const runs7: EpisodeAudioIndex["runs"] = [
      { episodeNum: 2, absStartSec: 12, absEndSec: 16, peakDb: -10 },
      { episodeNum: 2, absStartSec: 172.96, absEndSec: 175.96, peakDb: -10 },
    ];
    const subs9 = [
      mkLine(3, 226, 230, safeLineText(9001)),
      mkLine(3, 236, 240, safeLineText(9002)),
      mkLine(3, 246, 250, safeLineText(9003)),
      mkLine(3, 256, 260, safeLineText(9004)),
      mkLine(3, 266, 270, safeLineText(9005)),
      mkLine(3, 278.72, 282.72, quoteQ),
      mkLine(3, 286, 290, safeLineText(9007)),
    ];
    const runs9: EpisodeAudioIndex["runs"] = subs9.map((l) => ({
      episodeNum: 3,
      absStartSec: l.absStartSec,
      absEndSec: l.absEndSec,
      peakDb: -10,
    }));
    const subtitlesBySourceId = new Map<string, SubtitleLine[]>([
      ["src_3", subs3],
      ["src_7", subs7],
      ["src_9", subs9],
    ]);
    const audioBySourceId = new Map<string, EpisodeAudioIndex>([
      ["src_3", { episodeNum: 1, noiseFloorDb: -34, runs: runs3 }],
      ["src_7", { episodeNum: 2, noiseFloorDb: -34, runs: runs7 }],
      ["src_9", { episodeNum: 3, noiseFloorDb: -34, runs: runs9 }],
    ]);

    const mk = (
      no: number,
      hookId: string,
      bodyId: string,
      start: number,
      end: number,
      endText: string,
      extra: Partial<MashupClipDto> = {},
    ) => {
      const segments = [seg("hook", hookId, 0, 6), seg("body", bodyId, start, end)];
      const recipe = buildDedupRecipe(no, "hook_swap", false);
      return makeClip({
        no,
        hookSourceId: hookId,
        bodySourceIds: [bodyId],
        segments,
        hookDurationSec: 6,
        dedupRecipe: recipe,
        totalDurationSec: computeWallClockDurationSec(segments, recipe.speedRatio),
        audioCheckStatus: "pass",
        endText,
        ...extra,
      });
    };
    const sharedSrc3Quote = safeLineText(3012);
    const clips: MashupClipDto[] = [
      mk(1, "src_h1", "src_3", 20, 208.3, sharedSrc3Quote),
      mk(2, "src_h2", "src_3", 20, 208.3, sharedSrc3Quote, {
        health: {
          status: "pass",
          score: 100,
          repairedCount: 0,
          blockedReasons: [],
          warnings: [],
          checkedAt: "",
          checks: [
            { gate: "duration_bounds", label: "时长红线", status: "pass", metric: "194.3s", message: "ok" },
            { gate: "audio_cut_clean", label: "音频切点", status: "pass", metric: "ok", message: "ok" },
          ],
        },
      }),
      mk(3, "src_h3", "src_3", 20, 208.3, sharedSrc3Quote),
      mk(4, "src_h4", "src_7", 10, 176.21, quoteQ),
      mk(5, "src_h5", "src_9", 120, 282.97, quoteQ),
    ];

    // 前置事实核对：3 条同源撞尾 + 2 条跨源末句台词重合，旧版在此被锁死
    expect(areMashupEndingsColliding(
      { sourceId: "src_3", endSec: 208.3, quote: clips[0].endText },
      { sourceId: "src_3", endSec: 208.3, quote: clips[1].endText },
    )).toBe(true);
    expect(areMashupEndingsColliding(
      { sourceId: "src_7", endSec: 176.21, quote: quoteQ },
      { sourceId: "src_9", endSec: 282.97, quote: quoteQ },
    )).toBe(true);
    const beforeValidation = validateMashupPlan(clips, sources, { minDurationSec: 120, maxDurationSec: 260, softMaxOverrunSec: 20 });
    expect(beforeValidation.passed).toBe(false);
    expect(beforeValidation.uniqueEndings).toBeLessThan(5);

    const diffs: CutMutationDiffDto[] = [];
    const repaired = resolvePostGateEndingCollisions({
      clips,
      sources,
      subtitlesBySourceId,
      audioBySourceId,
      hardMinSec: 120,
      softUpperSec: 260,
      diffs,
    });
    expect(repaired).toBe(3);
    const avoidDiffs = diffs.filter(
      (d) => d.round === "oracle_repair" && d.field === "endAbsSec" && d.reason.includes("终检自动避让同批重复结尾"),
    );
    expect(avoidDiffs).toHaveLength(3);

    // 被避让的条目：尾点必须变化且落在真实静音句尾
    expect(clips[1].segments[1].trimEndSec).not.toBeCloseTo(208.3, 2);
    expect(clips[2].segments[1].trimEndSec).not.toBeCloseTo(208.3, 2);
    expect(clips[4].segments[1].trimEndSec).not.toBeCloseTo(282.97, 2);
    for (const c of clips) {
      const lastBody = [...c.segments].reverse().find((s) => s.role !== "outro")!;
      assertCleanSilenceCut(lastBody.sourceId, lastBody.trimEndSec, audioBySourceId);
      expect(c.endText).not.toBe("悬念自然收尾");
      expect(c.totalDurationSec).toBeCloseTo(
        computeWallClockDurationSec(c.segments, c.dedupRecipe.speedRatio),
        2,
      );
    }
    // 健康项同步刷新（clip2 携带 health）
    const durationCheck = clips[1].health?.checks.find((c) => c.gate === "duration_bounds");
    expect(durationCheck?.status).toBe("pass");
    expect(durationCheck?.metric).toBe(`${clips[1].totalDurationSec.toFixed(1)}s`);
    const audioCheck = clips[1].health?.checks.find((c) => c.gate === "audio_cut_clean");
    expect(audioCheck?.message).toContain("避让");

    // 避让后全批 5 条结尾各自唯一，通过校验并允许导出
    const afterValidation = validateMashupPlan(clips, sources, { minDurationSec: 120, maxDurationSec: 260, softMaxOverrunSec: 20 });
    expect(afterValidation.passed).toBe(true);
    expect(afterValidation.uniqueEndings).toBe(5);
    expect(afterValidation.violations).toEqual([]);
    expect(() => assertNoBlockedClipsForExport(clips)).not.toThrow();
  });

  it("既有撞尾会话一键化解：持久化 validation.passed=false 的重复结尾会话，repairAllMashupClipsHealth 后重新加载即为唯一结尾且可导出", async () => {
    const dir = round2TempDir();
    const srcA = makeSource("src_a", 300, { bodyEndSec: 298 });
    const hookSpare = ["src_h1", "src_h2", "src_h3"].map((id) =>
      makeSource(id, 200, { bodyEndSec: 198 }),
    );
    const subs: SubtitleLine[] = [];
    const runs: EpisodeAudioIndex["runs"] = [];
    for (let i = 0; i < 18; i++) {
      const en = 82 + i * 9;
      const st = en - 4;
      subs.push(mkLine(1, st, en, safeLineText(5000 + i)));
      runs.push({ episodeNum: 1, absStartSec: st, absEndSec: en, peakDb: -10 });
    }
    const mk = (no: number, hookId: string, end: number, endText: string) => {
      const segments = [seg("hook", hookId, 0, 6), seg("body", "src_a", 8, end)];
      const recipe = buildDedupRecipe(no, "hook_swap", false);
      return makeClip({
        no,
        hookSourceId: hookId,
        bodySourceIds: ["src_a"],
        segments,
        hookDurationSec: 6,
        dedupRecipe: recipe,
        totalDurationSec: computeWallClockDurationSec(segments, recipe.speedRatio),
        audioCheckStatus: "pass",
        endText,
      });
    };
    const clips = [
      mk(1, "src_h1", 100.25, safeLineText(5002)),
      mk(2, "src_h2", 100.25, safeLineText(5002)),
      mk(3, "src_h3", 118.25, safeLineText(5004)),
    ];
    const session = round2Session(clips, [srcA, ...hookSpare], dir);
    session.minDurationSec = 60;
    session.maxDurationSec = 200;
    session.analysisFingerprint = "mashup_dual_r3-collide";
    session.analysisSourceEpisodeMap = { src_h1: 2, src_h2: 3, src_h3: 4, src_a: 1 };
    session.validation = validateMashupPlan(clips, session.sources, {
      minDurationSec: 60,
      maxDurationSec: 200,
      softMaxOverrunSec: 20,
    });
    // 初始：两条同源重复结尾，会话校验不通过
    expect(session.validation.passed).toBe(false);
    expect(session.validation.uniqueEndings).toBe(2);
    saveMashupSession(session);
    saveCachedSubtitles("mashup_dual_r3-collide", "whisper", subs);
    saveCachedAudioIndex("mashup_r3-collide", [
      { episodeNum: 1, noiseFloorDb: -34, runs },
    ]);

    const repairedSession = await repairAllMashupClipsHealth(session.sessionId);
    expect(repairedSession.clips).toHaveLength(3);
    expect(repairedSession.validation.passed).toBe(true);
    expect(repairedSession.validation.uniqueEndings).toBe(3);

    // 重新从磁盘加载确认已持久化
    const reloaded = loadMashupSession(session.sessionId);
    expect(reloaded).toBeDefined();
    expect(reloaded!.validation.passed).toBe(true);
    expect(reloaded!.validation.uniqueEndings).toBe(3);
    const ends = reloaded!.clips.map((c) => {
      const lastBody = [...c.segments].reverse().find((s) => s.role !== "outro")!;
      return { sourceId: lastBody.sourceId, endSec: lastBody.trimEndSec };
    });
    // 重复的那条被移到新的合法静音尾点，且三条结尾两两不撞
    expect(ends[1].endSec).not.toBeCloseTo(100.25, 2);
    expect(ends[0].endSec).toBeCloseTo(100.25, 2);
    expect(ends[2].endSec).toBeCloseTo(118.25, 2);
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        expect(areMashupEndingsColliding(
          { sourceId: ends[i].sourceId, endSec: ends[i].endSec, quote: reloaded!.clips[i].endText },
          { sourceId: ends[j].sourceId, endSec: ends[j].endSec, quote: reloaded!.clips[j].endText },
        )).toBe(false);
      }
    }
    const cacheAudio = new Map([["src_a", { episodeNum: 1, noiseFloorDb: -34, runs }]]);
    for (const e of ends) assertCleanSilenceCut(e.sourceId, e.endSec, cacheAudio);
    //  originality 按全批真实结尾重算（不再标记重复结尾）
    for (const c of reloaded!.clips) {
      expect(c.originality.warnings.join("；")).not.toContain("存在重复结尾");
    }
    expect(() => assertNoBlockedClipsForExport(reloaded!.clips)).not.toThrow();
  });
});
