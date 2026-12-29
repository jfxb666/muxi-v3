import { describe, expect, it, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CutMutationDiffDto,
  MashupClipDto,
  MashupMidSplicePointDto,
  MashupPlanSessionDto,
  MashupSourceItemDto,
} from "../src/shared/duanju-ipc";
import type { EpisodeAudioIndex } from "../src/main/duanju/audio-envelope";
import type { SubtitleLine } from "../src/main/duanju/subtitle-extractor";
import {
  buildEndingPoolBySource,
  buildHookPoolForGroup,
  evaluateEndingCliffhanger,
  targetCanvasFor,
} from "../src/main/duanju/mashup-candidate-pools";
import {
  buildEndingHookForClip,
  buildRelayHopsForClip,
  evaluateHookToBodyLink,
  findThemeEchoWords,
  isFlashForwardHookSeg,
  solveBestChainForPair,
  solveMashupMatrixForGroup,
} from "../src/main/duanju/mashup-chain-solver";
import { buildDedupRecipe, computeWallClockDurationSec } from "../src/main/duanju/mashup-policy";
import { applyCriticReviewsToClips } from "../src/main/duanju/mashup-director-agents";
import {
  planMashupClips,
  reconcileClipsAfterPostProcessing,
  refreshClipEndingIdentity,
  resolveEffectiveDurationBounds,
  resolvePostGateEndingCollisions,
  validateMashupPlan,
} from "../src/main/duanju/mashup-planner";
import { auditAndRepairMashupClips } from "../src/main/duanju/clip-quality-oracle";
import {
  repairAllMashupClipsHealth,
  repairMashupClipHealth,
  updateMashupClip,
} from "../src/main/duanju/mashup-clip-mutations";
import { evaluateSpliceContinuity, verifyAndAlignSpliceAudio } from "../src/main/duanju/mashup-splice-aligner";
import { generateMashupPlanSession } from "../src/main/duanju/mashup-series";
import { runFfmpeg } from "../src/main/media/ffmpeg";
import { loadMashupSession, saveMashupSession, setStoreDataDirForTests } from "../src/main/storage/app-store";

// ---------------------------------------------------------------------------
// 测试基础设施：全部使用 mkdtemp 临时目录 + setStoreDataDirForTests，绝不触碰真实 userData / 剪映草稿
// ---------------------------------------------------------------------------
const tempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  setStoreDataDirForTests(null);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-v23-"));
  tempDirs.push(dir);
  setStoreDataDirForTests(dir);
  return dir;
}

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

function makeClip(overrides: Partial<MashupClipDto> = {}): MashupClipDto {
  return {
    no: 1,
    title: "测试混剪01",
    orientation: "portrait",
    targetWidth: 1080,
    targetHeight: 1920,
    segments: [],
    hookSourceId: "src_h",
    bodySourceIds: ["src_b"],
    outroId: null,
    outroFileName: null,
    totalDurationSec: 150,
    hookDurationSec: 6,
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

function seg(role: "hook" | "body" | "body_splice", sourceId: string, start: number, end: number) {
  return {
    role,
    sourceId,
    filePath: `/virtual/${sourceId}.mp4`,
    fileName: `${sourceId}.mp4`,
    trimStartSec: start,
    trimEndSec: end,
    durationSec: Math.round((end - start) * 100) / 100,
    sourceWidth: 1080,
    sourceHeight: 1920,
    gainDb: 0,
  } as const;
}

function makeSession(clips: MashupClipDto[], sources: MashupSourceItemDto[], dir: string): MashupPlanSessionDto {
  return {
    sessionId: `msh_v23_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    workflowKind: "mashup",
    createdAt: new Date().toISOString(),
    dramaTitle: "v23测试",
    sourcesDir: dir,
    outrosDir: null,
    draftName: "v23测试",
    depthMode: "hook_swap",
    orientationMode: "auto_group",
    targetClipCount: clips.length,
    minDurationSec: 30,
    maxDurationSec: 260,
    plannerUsed: "local_rules",
    sources,
    splicePoints: [],
    outros: [],
    clips,
    orientationGroups: [{ orientation: "portrait", count: clips.length }],
    validation: validateMashupPlan(clips, sources),
    revision: 0,
  };
}

// ---------------------------------------------------------------------------
// 共享测试数据：4 素材（B/C/D + 前贴源 H），B→C→D 两个合法换源点
// ---------------------------------------------------------------------------
function relaySources() {
  const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6, hookText: "今天你要是不把遗嘱交出来，谁也别想离开这里！" });
  const srcB = makeSource("src_b", 260, { bodyStartSec: 0, bodyEndSec: 258 });
  const srcC = makeSource("src_c", 260, { bodyStartSec: 0, bodyEndSec: 258 });
  const srcD = makeSource("src_d", 260, { bodyStartSec: 0, bodyEndSec: 258 });
  const subs = new Map<string, SubtitleLine[]>([
    ["src_h", [mkLine(1, 0.3, 5.5, "今天你要是不把遗嘱交出来，谁也别想离开这里！")]],
    [
      "src_b",
      [
        mkLine(2, 0.5, 3.0, "遗嘱今天必须当众说清楚，谁也别想独吞"),
        mkLine(2, 57.5, 60.0, "你到底想干什么"),
        mkLine(2, 60.5, 63.0, "把东西还给我"),
      ],
    ],
    [
      "src_c",
      [
        mkLine(3, 55.5, 58.0, "你到底想干什么"),
        mkLine(3, 58.5, 61.0, "把东西还给我"),
        mkLine(3, 88.0, 90.0, "真相只有一个"),
        mkLine(3, 90.5, 93.0, "你逃不掉了"),
        mkLine(3, 146.0, 149.5, "你逃不掉了，今天谁都别想走！"),
      ],
    ],
    [
      "src_d",
      [
        mkLine(4, 86.0, 88.0, "真相只有一个"),
        mkLine(4, 88.5, 91.0, "你逃不掉了"),
        mkLine(4, 145.0, 148.5, "你以为你赢定了吗？"),
        mkLine(4, 150.0, 153.0, "你以为这就结束了吗，真正的好戏才开始！"),
      ],
    ],
  ]);
  const sp1: MashupMidSplicePointDto = {
    sourceIdA: "src_b",
    timeA: 60.0,
    sourceIdB: "src_c",
    timeB: 58.0,
    matchedText: "你到底想干什么",
    postSilenceSec: 0.4,
    speedRatioDelta: 0.02,
    audioCorr: 0.9,
    compatible: true,
  };
  const sp2: MashupMidSplicePointDto = {
    sourceIdA: "src_c",
    timeA: 90.0,
    sourceIdB: "src_d",
    timeB: 88.0,
    matchedText: "真相只有一个",
    postSilenceSec: 0.4,
    speedRatioDelta: 0.02,
    audioCorr: 0.91,
    compatible: true,
  };
  const hook = {
    id: "open_src_h",
    source: srcH,
    trimStart: 0,
    trimEnd: 6,
    category: "原片开场兜底",
    origin: "opening_pre_roll" as const,
    isTruePreRoll: true,
    text: "今天你要是不把遗嘱交出来，谁也别想离开这里！",
    score: 8.6,
    reason: "独立片头前贴",
    isFlashForward: false,
  };
  return { srcH, srcB, srcC, srcD, subs, sp1, sp2, hook };
}

function relayBase() {
  const r = relaySources();
  const endingsBySource = new Map([
    ["src_c", [{ sourceId: "src_c", endSec: 149.75, score: 8.6, quote: "你逃不掉了，今天谁都别想走！", reason: "危机威胁", aiPicked: false }]],
    ["src_d", [{ sourceId: "src_d", endSec: 153.25, score: 9.2, quote: "你以为这就结束了吗，真正的好戏才开始！", reason: "反转摊牌", aiPicked: false }]],
  ]);
  return {
    ...r,
    endingsBySource,
    base: {
      hook: r.hook,
      body: r.srcB,
      arcStartSec: 0,
      outroDur: 0,
      recipe: buildDedupRecipe(1, "deep_remix", false),
      desiredDur: 140,
      requireUniqueEnding: false,
      groupSources: [r.srcB, r.srcC, r.srcD],
      splicePolicy: "smart_compatible" as const,
      endingsBySource,
      subtitlesBySourceId: r.subs,
      hardMinSec: 100,
      rawMaxSec: 150,
      softUpperSec: 170,
      usedComboKeys: new Set<string>(),
      isEndingAlreadyUsed: () => false,
      hookUseCount: new Map<string, number>(),
      bodyArcUseCount: new Map<string, number>(),
      avoidFps: [],
    },
  };
}

describe("v2.3 §3 4 素材三段连续接力（hook → B → C → D）", () => {
  it("场景1：两个合法换源点齐备时产出 2-hop 接力（midSpliceCount=2，三源 bodySourceIds，relayHops 两棒均 verified）", () => {
    const { base, sp1, sp2, subs, srcB, srcC, srcD } = relayBase();
    const solved = solveBestChainForPair({ ...base, splicePoints: [sp1, sp2] });
    expect(solved).not.toBeNull();
    expect(solved!.midSpliceCount).toBe(2);
    expect(solved!.bodySegs.map((s) => s.role)).toEqual(["body", "body_splice", "body_splice"]);
    expect(solved!.bodySegs.map((s) => s.sourceId)).toEqual(["src_b", "src_c", "src_d"]);
    expect(solved!.bodySourceIds).toEqual(["src_b", "src_c", "src_d"]);
    expect(solved!.bodySegs[0].trimStartSec).toBe(0);
    expect(solved!.bodySegs[0].trimEndSec).toBeCloseTo(60.0, 2);
    expect(solved!.bodySegs[1].trimStartSec).toBeCloseTo(58.0, 2);
    expect(solved!.bodySegs[1].trimEndSec).toBeCloseTo(90.0, 2);
    expect(solved!.bodySegs[2].trimStartSec).toBeCloseTo(88.0, 2);
    expect(solved!.bodySegs[2].trimEndSec).toBeCloseTo(153.25, 2);
    expect(solved!.ending.endSec).toBeCloseTo(153.25, 2);

    const fullSegs = [
      {
        role: "hook" as const,
        sourceId: "src_h",
        filePath: base.hook.source.filePath,
        fileName: base.hook.source.fileName,
        trimStartSec: 0,
        trimEndSec: 6,
        durationSec: 6,
        sourceWidth: 1080,
        sourceHeight: 1920,
        gainDb: 0,
      },
      ...solved!.bodySegs,
    ];
    const hops = buildRelayHopsForClip({ segments: fullSegs }, [srcB, srcC, srcD], subs, [sp1, sp2]);
    expect(hops).toHaveLength(2);
    expect(hops[0].hopIndex).toBe(1);
    expect(hops[0].fromSourceId).toBe("src_b");
    expect(hops[0].toSourceId).toBe("src_c");
    expect(hops[0].continuityStatus).toBe("verified");
    expect(hops[0].outLineText).toContain("你到底想干什么");
    expect(hops[0].inLineText).toContain("你到底想干什么");
    expect(hops[0].matchedText).toBe("你到底想干什么");
    expect(hops[0].audioCorr).toBeCloseTo(0.9, 3);
    expect(hops[1].hopIndex).toBe(2);
    expect(hops[1].fromSourceId).toBe("src_c");
    expect(hops[1].toSourceId).toBe("src_d");
    expect(hops[1].continuityStatus).toBe("verified");
    expect(hops[1].matchedText).toBe("真相只有一个");
    expect(hops[1].reason).toContain("交棒前末句");
    expect(hops[1].reason).toContain("接棒首句");

    // 结尾钩子 DTO：D 真实末句为「你以为这就结束了吗，真正的好戏才开始！」
    const endingHook = buildEndingHookForClip(
      { segments: fullSegs, endText: solved!.ending.quote },
      subs,
      9.2,
    );
    expect(endingHook).toBeDefined();
    expect(endingHook!.endLineText).toBe("你以为这就结束了吗，真正的好戏才开始！");
    expect(endingHook!.preLineText).toBe("你以为你赢定了吗？");
    expect(endingHook!.strength).toBe("strong");
    expect(endingHook!.score).toBeGreaterThanOrEqual(9.0);
  });

  it("场景2：第二棒换源点缺乏下一句连贯性时安全降级为 3 源单棒（midSpliceCount=1，绝不硬凑 4 源）", () => {
    const { base, sp1, sp2, subs } = relayBase();
    // D 在 88s 之后接到别的剧情，C→D 连续性校验失败
    const badSubs = new Map(subs);
    badSubs.set("src_d", [
      mkLine(4, 86.0, 88.0, "真相只有一个"),
      mkLine(4, 88.5, 91.0, "三年后我终于回来了"),
      mkLine(4, 150.0, 153.0, "你以为这就结束了吗，真正的好戏才开始！"),
    ]);
    const solvedBad = solveBestChainForPair({ ...base, splicePoints: [sp1, sp2], subtitlesBySourceId: badSubs });
    expect(solvedBad).not.toBeNull();
    expect(solvedBad!.midSpliceCount).toBe(1);
    expect(solvedBad!.bodySegs.map((s) => s.role)).toEqual(["body", "body_splice"]);
    expect(solvedBad!.bodySourceIds).toEqual(["src_b", "src_c"]);
    expect(solvedBad!.ending.sourceId).toBe("src_c");

    // 缺 sp2 同样自然降级到 3 源单棒
    const solvedNoSp2 = solveBestChainForPair({ ...base, splicePoints: [sp1] });
    expect(solvedNoSp2).not.toBeNull();
    expect(solvedNoSp2!.midSpliceCount).toBe(1);
    expect(solvedNoSp2!.bodySourceIds).toEqual(["src_b", "src_c"]);
  });

  it("场景3：Oracle 多棒闸门逐棒巡检 —— 第 2 棒不连贯时单棒回退（保留已验证第 1 棒 B→C，延伸 C 到无碰撞高分悬念尾）", async () => {
    const { srcH, srcB, srcC, srcD, sp1, sp2, subs } = relaySources();
    const badSubs = new Map(subs);
    badSubs.set("src_d", [
      mkLine(4, 86.0, 88.0, "真相只有一个"),
      mkLine(4, 88.5, 91.0, "三年后我终于回来了"),
      mkLine(4, 150.0, 153.0, "你以为这就结束了吗，真正的好戏才开始！"),
    ]);
    const clip = makeClip({
      no: 1,
      hookSourceId: "src_h",
      bodySourceIds: ["src_b", "src_c", "src_d"],
      midSpliceCount: 2,
      segments: [seg("hook", "src_h", 0, 6), seg("body", "src_b", 0, 60), seg("body_splice", "src_c", 58, 90), seg("body_splice", "src_d", 88, 152)],
    });
    const res = await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcH, srcB, srcC, srcD],
      splicePoints: [sp1, sp2],
      subtitlesBySourceId: badSubs,
      audioBySourceId: new Map(),
      hardMinSec: 100,
      softUpperSec: 170,
      diffs: [],
      checkVisualTail: false,
    });
    const repaired = res.clips[0];
    expect(repaired.segments.filter((s) => s.role === "body_splice")).toHaveLength(1);
    expect(repaired.midSpliceCount).toBe(1);
    expect(repaired.bodySourceIds).toEqual(["src_b", "src_c"]);
    // 第 1 棒 B→C 原样保留
    expect(repaired.segments[1].sourceId).toBe("src_b");
    expect(repaired.segments[1].trimEndSec).toBeCloseTo(60.0, 2);
    expect(repaired.segments[2].sourceId).toBe("src_c");
    expect(repaired.segments[2].trimStartSec).toBeCloseTo(58.0, 2);
    // C 被安全延伸到合法时长区间内的真实句尾
    expect(repaired.segments[2].trimEndSec).toBeGreaterThan(90);
    expect(repaired.totalDurationSec).toBeGreaterThanOrEqual(99.5);
    expect(repaired.totalDurationSec).toBeLessThanOrEqual(170.5);
    expect(repaired.endText).not.toBe("悬念自然收尾");
    expect(
      Math.abs(repaired.segments[2].trimEndSec - repaired.segments[2].trimStartSec - repaired.segments[2].durationSec),
    ).toBeLessThan(0.02);
    const hop2Check = repaired.health?.checks.find(
      (c) => c.gate === "splice_continuity" && c.label.includes("第2棒"),
    );
    expect(hop2Check?.status).toBe("repaired_warn");
    expect(hop2Check?.label).toBe("换源连续性（第2棒）");
    expect(hop2Check?.message).toContain("单棒回退");
    expect(res.diffs.some((d) => d.field === "midSplice" && d.reason.includes("第 2 棒"))).toBe(true);
  });
});

describe("v2.3 §2 前贴→正片真实逻辑咬合 + Critic 弱咬合回写", () => {
  it("场景4：同源连续顺延判 strong（真实尾句/首句/主题回响证据）；跨源承接词弱开场判 weak 并重扣；Critic weak 回写 coherenceLevel/Score/logicEvidence", () => {
    // A) 同源连续顺延 strong
    const srcA = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8, bodyEndSec: 298 });
    const hookOk = {
      id: "open_src_a",
      source: srcA,
      trimStart: 0,
      trimEnd: 8,
      category: "独立前贴",
      origin: "opening_pre_roll" as const,
      isTruePreRoll: true,
      text: "遗嘱到底被谁拿走了？",
      score: 8.8,
      reason: "独立前贴",
      isFlashForward: false,
    };
    const subsA = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(1, 5.0, 7.5, "遗嘱到底被谁拿走了？"),
          mkLine(1, 8.2, 10.0, "遗嘱就在书房保险柜里，谁也别想抢走"),
        ],
      ],
    ]);
    const strong = evaluateHookToBodyLink({
      hook: hookOk,
      body: srcA,
      arcStartSec: 8,
      subtitlesBySourceId: subsA,
      splicePoints: [],
      groupSources: [srcA],
    });
    expect(strong.reject).toBe(false);
    expect(strong.bridge.relation).toBe("continuous_same_source");
    expect(strong.bridge.coherenceLevel).toBe("strong");
    expect(strong.bridge.coherenceScore).toBeGreaterThanOrEqual(85);
    expect(strong.bridge.logicEvidence).toContain("同源连续");
    expect(strong.bridge.logicEvidence).toContain("遗嘱到底被谁拿走了");
    expect(strong.bridge.logicEvidence).toContain("共现主题/人物/冲突词");

    // B) 跨源无入口组 / 无主题回响 / 正片首句以承接词开头 → 诚实 weak + 重扣
    const srcH = makeSource("src_h", 40, { hasDistinctHook: true, hookEndSec: 6, hookText: "嗯，好的，谢谢你，那我先走了" });
    const srcB = makeSource("src_b", 200, { bodyStartSec: 0, bodyEndSec: 198 });
    const hookFlat = {
      id: "open_src_h",
      source: srcH,
      trimStart: 0,
      trimEnd: 6,
      category: "独立前贴",
      origin: "opening_pre_roll" as const,
      isTruePreRoll: true,
      text: "嗯，好的，谢谢你，那我先走了",
      score: 7.6,
      reason: "测试",
      isFlashForward: false,
    };
    const subsWeak = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 0.3, 5.5, "嗯，好的，谢谢你，那我先走了")]],
      ["src_b", [mkLine(2, 0.5, 3.0, "然后我就回家去了，今天的天气真不错")]],
    ]);
    const weak = evaluateHookToBodyLink({
      hook: hookFlat,
      body: srcB,
      arcStartSec: 0,
      subtitlesBySourceId: subsWeak,
      splicePoints: [],
      groupSources: [srcH, srcB],
    });
    expect(weak.reject).toBe(false);
    expect(weak.bridge.coherenceLevel).toBe("weak");
    expect(weak.bridge.coherenceScore).toBeLessThan(50);
    expect(weak.bridge.logicEvidence).toContain("未检出共同主题/人物/冲突词");
    expect(weak.bridge.logicEvidence).toContain("承接词");
    expect(weak.bridge.riskNote).toContain("逻辑咬合偏弱");
    expect(weak.bridge.riskNote).toContain("承接词");
    expect(weak.scoreDelta).toBeLessThanOrEqual(-7);

    // C) Critic 判 weak：同步 coherenceLevel/coherenceScore/logicEvidence/riskNote 并扣 narrativeCoherence
    const clip = makeClip({
      hookToBodyBridge: {
        relation: "cross_source_opening",
        label: "跨源片头",
        hookTailText: "前贴末句",
        bodyLeadText: "正片首句",
        detail: "系统实测：跨源衔接正常",
        coherenceScore: 70,
        coherenceLevel: "acceptable",
        logicEvidence: "前贴尾句与正片前 20s 未检出共同主题/人物/冲突词",
      },
      directorQuality: {
        totalScore: 85, level: "high", hookIntegrity: 20, narrativeCoherence: 20,
        cliffhangerTension: 18, avSmoothness: 15, durationCompliance: 12, notes: [],
      },
    });
    applyCriticReviewsToClips({
      reviews: [{ clipNo: 1, hookBodyCoherence: "weak", hookBodyBridgeNote: "前贴与正片主题完全无关，观众看不懂" }],
      clips: [clip],
      hardMinSec: 30,
      softUpperSec: 200,
      diffs: [],
    });
    expect(clip.hookToBodyBridge?.coherenceLevel).toBe("weak");
    expect(clip.hookToBodyBridge?.coherenceScore).toBeLessThanOrEqual(45);
    expect(clip.hookToBodyBridge?.riskNote).toContain("前贴与正片主题完全无关");
    expect(clip.hookToBodyBridge?.logicEvidence ?? "").toContain("AI 终审判定衔接 weak");
    expect(clip.hookToBodyBridge?.logicEvidence ?? "").toContain("前贴与正片主题完全无关");
    expect(clip.directorQuality?.narrativeCoherence).toBe(16);
    expect(clip.directorQuality?.totalScore).toBeLessThan(85);
  });
});

describe("PCM 选尾", () => {
  function audioIndex(intervals: [number, number][], episodeNum = 1): EpisodeAudioIndex {
    return {
      episodeNum,
      noiseFloorDb: -35,
      runs: intervals.map(([absStartSec, absEndSec]) => ({ episodeNum, absStartSec, absEndSec, peakDb: -6 })),
    };
  }

  function buildTailWindow() {
    tempDir();
    const src = makeSource("src_b", 180);
    const lines = [
      mkLine(1, 119, 120, "你到底把那份遗嘱藏在哪里了？"),
      mkLine(1, 122, 123, "这份遗嘱是谁写的？"),
      mkLine(1, 124, 125, "文件就在桌上"),
      mkLine(1, 139, 140, "你为什么不肯回答我？"),
    ];
    const audio = audioIndex([
      [119, 120], [120.349, 121], // 349ms 句间
      [122, 123.101], [123.6, 123.9], // 149ms 尾缓冲
      [124, 125.1], [125.45, 126], // 150ms 尾缓冲，350ms 句间
      [139, 140], [140.349, 141], [176, 177.8],
    ]);
    const { endingsBySource } = buildEndingPoolBySource({
      activeSources: [src],
      screenwriter: null,
      subtitlesBySourceId: new Map([[src.id, lines]]),
      audioBySourceId: new Map([[src.id, audio]]),
    });
    return { src, endingsBySource, lines };
  }

  it("同一窗口先收录句间 350ms、句尾缓冲 150ms 的干净尾，仍保留单独的 349ms 短停顿", () => {
    const { src, endingsBySource } = buildTailWindow();
    const pool = endingsBySource.get(src.id)!;
    expect(pool.find((e) => e.endSec < 130)).toMatchObject({
      endSec: 125.25, quote: "文件就在桌上", preLineText: "这份遗嘱是谁写的？",
    });
    expect(pool.some((e) => e.endSec === 140.25)).toBe(true);
  });

  it("4 秒内的短停顿也不能挡住干净自然尾，无包络时保持原有保底", () => {
    tempDir();
    const src = makeSource("src_b", 125);
    const options = {
      activeSources: [src], screenwriter: null,
      subtitlesBySourceId: new Map([[src.id, [mkLine(1, 119, 120, "你到底要干什么？")]]]),
    };
    const pool = buildEndingPoolBySource({
      ...options, audioBySourceId: new Map([[src.id, audioIndex([[119, 120], [120.3, 122.8]])]]),
    }).endingsBySource.get(src.id)!;
    expect(pool.map((e) => e.endSec)).toEqual([123, 120.25]);
    const fallback = buildEndingPoolBySource({ ...options, audioBySourceId: new Map() });
    expect(fallback.endingsBySource.get(src.id)?.map((e) => e.endSec)).toEqual([120.25]);
  });

  it("吸附至下一句完整人声尾时，按实际末句判断悬念与去重，排除提前出现的字幕", () => {
    tempDir();
    const src = makeSource("src_b", 180);
    const lines = [
      mkLine(1, 119, 120, "你到底把那份遗嘱藏在哪里了？"),
      mkLine(1, 120.18, 121.03, "文件就在桌上"),
      mkLine(1, 121.06, 121.8, "你给我站住！"), // 字幕早显，实际 121.4s 才开口
    ];
    const audio = audioIndex([[119, 120], [120.18, 121], [121.4, 121.8], [176, 177.8]]);
    const pool = buildEndingPoolBySource({
      activeSources: [src], screenwriter: null, subtitlesBySourceId: new Map([[src.id, lines]]),
      audioBySourceId: new Map([[src.id, audio]]),
    }).endingsBySource.get(src.id)!;
    expect(pool.find((e) => e.endSec === 121.25)).toMatchObject({
      quote: "文件就在桌上", preLineText: "你到底把那份遗嘱藏在哪里了？", category: "自然句尾",
    });
  });

  it("求解时同窗干净尾优先于高分短停顿，超时或撞尾时原尾仍可合法成片", () => {
    const { src, endingsBySource, lines } = buildTailWindow();
    const { base, srcH, subs } = relayBase();
    const options = {
      ...base, body: src, groupSources: [srcH, src], endingsBySource, splicePoints: [],
      subtitlesBySourceId: new Map([[srcH.id, subs.get(srcH.id)!], [src.id, lines]]),
      recipe: { ...base.recipe, speedRatio: 1 }, desiredDur: 126,
      hardMinSec: 120, rawMaxSec: 135, softUpperSec: 135, requireUniqueEnding: true,
    };
    expect(solveBestChainForPair(options)?.ending.endSec).toBe(125.25);
    expect(solveBestChainForPair({ ...options, rawMaxSec: 128, softUpperSec: 128 }))
      .toMatchObject({ totalDurationSec: 126.25, durationCompliant: true, ending: { endSec: 120.25 } });
    // 目标窗口不足 5s 时，内部搜索会额外探测到 131.25s，但不得用它替代合规的短停顿。
    expect(solveBestChainForPair({ ...options, hardMinSec: 126, rawMaxSec: 128, softUpperSec: 128 }))
      .toMatchObject({ totalDurationSec: 126.25, durationCompliant: true, ending: { endSec: 120.25 } });
    expect(solveBestChainForPair({
      ...options, isEndingAlreadyUsed: (id, sec) => id === src.id && Math.abs(sec - 131) < 7,
    })).toMatchObject({ totalDurationSec: 126.25, durationCompliant: true, ending: { endSec: 120.25 } });
  });

  it("同一前贴有两个合法正片时优先干净尾，下一条仍能用另一正片的唯一短停顿", () => {
    const { src, endingsBySource } = buildTailWindow();
    const { srcH, srcC, hook } = relaySources();
    const shortOnly = buildEndingPoolBySource({
      activeSources: [srcC], screenwriter: null,
      subtitlesBySourceId: new Map([[srcC.id, [mkLine(3, 122, 123, "你凭什么把我赶出家门？")]]]),
      audioBySourceId: new Map([[srcC.id, audioIndex([[122, 123], [123.3, 124], [256, 257.8]], 3)]]),
    });
    const { clips } = solveMashupMatrixForGroup({
      dramaTitle: "选尾", groupOrientation: "portrait", groupSources: [srcH, srcC, src],
      orientationMode: "force_portrait", grpTargetCount: 2, startClipNo: 1,
      hookPool: [hook], bodyArcs: [srcC, src].map((body) => ({ body, arcStartSec: 0 })),
      endingsBySource: new Map([...shortOnly.endingsBySource, ...endingsBySource]),
      splicePoints: [], splicePolicy: "no_mid_splice", outros: [], outroSelectionMode: "auto",
      depthMode: "hook_swap", enableTransitionWhoosh: false, durationMode: "strict_range",
      hardMinSec: 120, rawMaxSec: 135, softUpperSec: 135, subtitlesBySourceId: new Map(),
      lufsBySourceId: new Map(), plannerUsed: "local_rules", isVisionUsed: false,
      usedComboKeys: new Set(), usedEndings: [], avoidFps: [], warnings: [],
    });
    expect(clips.map((c) => c.bodySourceIds)).toEqual([[src.id], [srcC.id]]);
    expect(clips.every((c) => c.durationCompliant)).toBe(true);
  });
});

describe("v2.3 §4 强悬念结尾引擎 + C1/C2 + I1/I2/I3/I4/I7", () => {
  it("场景5：结局悬念引擎识别四类强悬念并压平淡收尾；撞尾避让优先选同源高分悬念断崖且立即刷新 endingHook", () => {
    // 引擎单测
    const q = evaluateEndingCliffhanger("你到底把那份遗嘱藏到哪里去了？", "律师马上就要到了");
    expect(q.strength).toBe("strong");
    expect(q.category).toBe("质问悬念");
    expect(q.preLineText).toBe("律师马上就要到了");
    expect(q.score).toBeGreaterThanOrEqual(8);
    const twist = evaluateEndingCliffhanger("你以为这就结束了吗，真正的好戏才刚刚开始！");
    expect(twist.strength).toBe("strong");
    expect(twist.category).toBe("反转摊牌");
    const truth = evaluateEndingCliffhanger("真相终于揭晓，原来当年换掉病历的人就是你！");
    expect(truth.category).toBe("真相揭秘");
    expect(truth.strength).toBe("strong");
    const flat = evaluateEndingCliffhanger("好的，我知道了，谢谢你");
    expect(flat.strength).toBe("weak");
    expect(flat.category).toBe("偏平淡收尾");
    expect(flat.score).toBeLessThanOrEqual(5.8);
    expect(flat.reason).toContain("平淡");

    // EndingPool 带 strength / category / preLineText
    const srcPool = makeSource("src_p", 260, { bodyEndSec: 258 });
    const subsPool = new Map<string, SubtitleLine[]>([
      [
        "src_p",
        [
          mkLine(1, 146.0, 149.0, "律师马上就要到了"),
          mkLine(1, 149.5, 152.5, "你到底把那份遗嘱藏到哪里去了？"),
        ],
      ],
    ]);
    const { endingsBySource } = buildEndingPoolBySource({
      activeSources: [srcPool],
      screenwriter: null,
      subtitlesBySourceId: subsPool,
      audioBySourceId: new Map(),
    });
    const poolEnd = endingsBySource.get("src_p") ?? [];
    expect(poolEnd.length).toBeGreaterThan(0);
    const cliff = poolEnd.find((e) => e.quote.includes("遗嘱藏到哪里去了"));
    expect(cliff).toBeDefined();
    expect(cliff!.category).toBe("质问悬念");
    expect(cliff!.strength).toBe("strong");
    expect(cliff!.preLineText).toBe("律师马上就要到了");
    expect(cliff!.score).toBeGreaterThan(7.4);

    // C1 + 避让优先级：clip2 与 clip1 撞尾；无音频包络（runs 为空）时绝不 0.5s 网格盲扫，
    // 只从真实字幕句尾候选中取最高分悬念尾，并诚实标记 unverified + warning
    const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6 });
    const srcA = makeSource("src_a", 260, { bodyEndSec: 258 });
    const subsA = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(2, 96.0, 100.0, "好的，我知道了，谢谢你"),
          mkLine(2, 118.0, 121.0, "你真的以为你赢了吗？"),
          mkLine(2, 124.0, 128.0, "你以为这就结束了吗，真正的好戏才刚刚开始？"),
        ],
      ],
    ]);
    const mk = (no: number) =>
      makeClip({
        no,
        hookSourceId: "src_h",
        bodySourceIds: ["src_a"],
        segments: [seg("hook", "src_h", 0, 6), seg("body", "src_a", 8, 100.25)],
        totalDurationSec: 98.25,
        hookDurationSec: 6,
        endText: "好的，我知道了，谢谢你",
        audioCheckOk: true,
        audioCheckStatus: "pass",
        audioNote: "旧状态：不可在无包络时沿用",
      });
    const clip1 = mk(1);
    const clip2 = mk(2);
    clip2.candidateEndings = [
      { sourceId: "src_a", endSec: 134.25, text: "好的，我知道了，谢谢你", score: 4.6, reason: "偏平淡收尾", resultingTotalSec: 0 },
      { sourceId: "src_a", endSec: 128.25, text: "你以为这就结束了吗，真正的好戏才刚刚开始？", score: 9.1, reason: "质问悬念", resultingTotalSec: 0 },
    ];
    const diffs: import("../src/shared/duanju-ipc").CutMutationDiffDto[] = [];
    const warnings: string[] = [];
    const audioEmpty = new Map([["src_a", { episodeNum: 2, noiseFloorDb: -34, runs: [] as EpisodeAudioIndex["runs"] }]]);
    const resolved = resolvePostGateEndingCollisions({
      clips: [clip1, clip2],
      sources: [srcH, srcA],
      subtitlesBySourceId: subsA,
      audioBySourceId: audioEmpty,
      hardMinSec: 60,
      softUpperSec: 200,
      diffs,
      warnings,
    });
    expect(resolved).toBe(1);
    expect(clip1.segments[1].trimEndSec).toBeCloseTo(100.25, 2);
    expect(clip2.segments[1].trimEndSec).toBeCloseTo(128.25, 2);
    expect(Number.isInteger(clip2.segments[1].trimEndSec / 0.5)).toBe(false);
    expect(clip2.endText).toBe("你以为这就结束了吗，真正的好戏才刚刚开始？");
    expect(clip2.endingHook?.endLineText).toBe(clip2.endText);
    expect(clip2.endingHook?.strength).toBe("strong");
    expect(clip2.endingHook?.category).toBe("反转摊牌");
    expect(clip2.endingHook?.preLineText).toBe("你真的以为你赢了吗？");
    expect(clip2.audioCheckOk).toBe(false);
    expect(clip2.audioCheckStatus).toBe("unverified");
    expect(clip2.audioNote).toContain("缺少音频包络缓存，未能按 20ms RMS 实测收尾静音");
    expect(clip2.audioNote).not.toBe("旧状态：不可在无包络时沿用");
    expect(warnings.join(" ")).toContain("缺少音频包络缓存，未能按 20ms RMS 实测收尾静音");
    expect(diffs.some((d) => d.clipNo === 2 && d.field === "endAbsSec" && d.afterValue === "src_a@128.25s")).toBe(true);
  });

  it("场景6：C1 负例 —— 无音频包络且无其它真实字幕句尾时宁可不动，绝不按 0.5s 网格盲扫伪造避让", () => {
    const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6 });
    const srcA = makeSource("src_a", 260, { bodyEndSec: 258 });
    const subsA = new Map<string, SubtitleLine[]>([
      ["src_a", [mkLine(2, 96.0, 100.0, "好的，我知道了，谢谢你")]],
    ]);
    const mk = (no: number) =>
      makeClip({
        no,
        hookSourceId: "src_h",
        bodySourceIds: ["src_a"],
        segments: [seg("hook", "src_h", 0, 6), seg("body", "src_a", 8, 100.25)],
        totalDurationSec: 98.25,
        hookDurationSec: 6,
        endText: "好的，我知道了，谢谢你",
        audioCheckOk: true,
        audioCheckStatus: "pass",
        audioNote: "旧状态",
      });
    const clip1 = mk(1);
    const clip2 = mk(2);
    const diffs: import("../src/shared/duanju-ipc").CutMutationDiffDto[] = [];
    const warnings: string[] = [];
    const resolved = resolvePostGateEndingCollisions({
      clips: [clip1, clip2],
      sources: [srcH, srcA],
      subtitlesBySourceId: subsA,
      audioBySourceId: new Map(),
      hardMinSec: 60,
      softUpperSec: 140,
      diffs,
      warnings,
    });
    // 没有任何合法真实句尾候选 → 保持原位，绝不能挪到 0.5s 网格点
    expect(resolved).toBe(0);
    expect(clip2.segments[1].trimEndSec).toBeCloseTo(100.25, 2);
    expect(Number.isInteger(clip2.segments[1].trimEndSec / 0.5)).toBe(false);
    expect(diffs).toEqual([]);
  });

  it("场景7：C2 负例 —— validateMashupPlan 拦截同源倒叙前贴与正片重叠；避让候选不得落入倒叙前贴区间", () => {
    const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6 });
    const srcA = makeSource("src_a", 260, { bodyEndSec: 258 });
    const bounds = { minDurationSec: 60, maxDurationSec: 200, softMaxOverrunSec: 20 };

    // (a) 重叠的同源倒叙前贴 vs 正片 → violation
    const overlapClip = makeClip({
      no: 1,
      hookOrigin: "local_flash_forward",
      hookSourceId: "src_a",
      bodySourceIds: ["src_a"],
      segments: [seg("hook", "src_a", 100, 110), seg("body", "src_a", 8, 150)],
      totalDurationSec: 152,
      hookDurationSec: 10,
    });
    const badValidation = validateMashupPlan([overlapClip], [srcH, srcA], bounds);
    expect(badValidation.passed).toBe(false);
    expect(badValidation.violations.some((v) => v.includes("同源倒叙前贴") && v.includes("区间重叠"))).toBe(true);

    // (b) 避让候选：最高分候选恰好落在倒叙区间 → 必须被拒，改选不重叠的真实句尾
    const subsA = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(2, 81.0, 85.0, "你以为这事就这么完了吗？"),
          mkLine(2, 96.0, 100.0, "好的，我知道了，谢谢你"),
          mkLine(2, 118.0, 120.0, "真相只有一个"),
        ],
      ],
    ]);
    const mk = (no: number, extra: Partial<MashupClipDto> = {}) =>
      makeClip({
        no,
        hookSourceId: "src_h",
        bodySourceIds: ["src_a"],
        segments: [seg("hook", "src_h", 0, 6), seg("body", "src_a", 8, 100.25)],
        totalDurationSec: 98.25,
        hookDurationSec: 6,
        endText: "好的，我知道了，谢谢你",
        ...extra,
      });
    const clip1 = mk(1);
    const clip2 = mk(2, {
      hookOrigin: "local_flash_forward",
      hookSourceId: "src_a",
      segments: [seg("hook", "src_a", 100, 110), seg("body", "src_a", 8, 100.25)],
      totalDurationSec: 102.25,
      hookDurationSec: 10,
      candidateEndings: [
        { sourceId: "src_a", endSec: 120.25, text: "真相只有一个", score: 9.6, reason: "高分但重叠", resultingTotalSec: 0 },
        { sourceId: "src_a", endSec: 85.25, text: "你以为这事就这么完了吗？", score: 6.0, reason: "不重叠", resultingTotalSec: 0 },
      ],
    });
    const diffs: import("../src/shared/duanju-ipc").CutMutationDiffDto[] = [];
    const resolved = resolvePostGateEndingCollisions({
      clips: [clip1, clip2],
      sources: [srcH, srcA],
      subtitlesBySourceId: subsA,
      audioBySourceId: new Map(),
      hardMinSec: 60,
      softUpperSec: 200,
      diffs,
    });
    expect(resolved).toBe(1);
    expect(clip2.segments[1].trimEndSec).toBeCloseTo(85.25, 2);
    expect(clip2.segments[1].trimEndSec).toBeLessThan(100);
    expect(clip2.endText).toContain("你以为这事就这么完了吗");
    const okValidation = validateMashupPlan([clip1, clip2], [srcH, srcA], bounds);
    expect(okValidation.violations.some((v) => v.includes("同源倒叙前贴") && v.includes("区间重叠"))).toBe(false);
  });

  it("场景8：I1/I2/I3/I4/I7 回归 —— 结尾身份统一刷新、locked 深拷贝冻结、有效时长边界、开场兜底排除修复、同源正片起点推后", async () => {
    // ---- I1: refreshClipEndingIdentity 同时看真实字幕末句与非占位 endText，并刷新 endingHook ----
    const subsI1 = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(1, 90.0, 92.0, "你以为这事就这么完了吗？"),
          mkLine(1, 92.5, 95.5, "真正的账还没算清楚呢！"),
        ],
      ],
    ]);
    const clipI1 = makeClip({
      no: 1,
      bodySourceIds: ["src_a"],
      endText: "悬念自然收尾",
      segments: [seg("hook", "src_h", 0, 6), seg("body", "src_a", 8, 96)],
    });
    const refreshed = refreshClipEndingIdentity(clipI1, subsI1, true);
    expect(clipI1.endText).toBe("真正的账还没算清楚呢！");
    expect(refreshed.endLineText).toBe("真正的账还没算清楚呢！");
    expect(refreshed.preLineText).toBe("你以为这事就这么完了吗？");
    expect(clipI1.endingHook?.endLineText).toBe("真正的账还没算清楚呢！");
    expect(clipI1.endingHook?.preLineText).toBe("你以为这事就这么完了吗？");
    const clipI1b = makeClip({
      no: 2,
      bodySourceIds: ["src_a"],
      endText: "人工改写的高能悬念结尾",
      segments: [seg("hook", "src_h", 0, 6), seg("body", "src_a", 8, 96)],
    });
    refreshClipEndingIdentity(clipI1b, new Map(), false);
    expect(clipI1b.endText).toBe("人工改写的高能悬念结尾");
    expect(clipI1b.endingHook?.endLineText).toBe("人工改写的高能悬念结尾");

    // ---- I3: resolveEffectiveDurationBounds ----
    const exact = resolveEffectiveDurationBounds({
      durationMode: "target_exact",
      targetDurationSec: 150,
      durationToleranceSec: 10,
      minDurationSec: 100,
      maxDurationSec: 200,
      softMaxOverrunSec: 20,
    });
    expect(exact.hardMinSec).toBe(140);
    expect(exact.softUpperSec).toBe(180);
    expect(exact.bounds.maxDurationSec).toBe(160);
    const clampedExact = resolveEffectiveDurationBounds({
      durationMode: "target_exact",
      targetDurationSec: 10,
      durationToleranceSec: 1,
      minDurationSec: 100,
      maxDurationSec: 200,
    });
    expect(clampedExact.rawMaxSec).toBeGreaterThanOrEqual(clampedExact.rawMinSec);
    const strict = resolveEffectiveDurationBounds({
      durationMode: "strict_range",
      minDurationSec: 100,
      maxDurationSec: 150,
      softMaxOverrunSec: 20,
    });
    expect(strict.hardMinSec).toBe(100);
    expect(strict.softUpperSec).toBe(170);
    expect(strict.bounds.minDurationSec).toBe(100);

    // ---- I2 + I6: repairAllMashupClipsHealth 深拷贝冻结 locked；未锁定撞尾条目避让后 endingHook 与真实末句同步 ----
    const dir = tempDir();
    const srcH1 = makeSource("src_h1", 200, { bodyEndSec: 198 });
    const srcH2 = makeSource("src_h2", 200, { bodyEndSec: 198 });
    const srcA = makeSource("src_a", 300, { bodyEndSec: 298 });
    const subsA: SubtitleLine[] = [
      mkLine(1, 96.0, 100.0, "好的，我知道了，谢谢你"),
      mkLine(1, 104.0, 108.0, "你以为这样就结束了吗？"),
      mkLine(1, 112.0, 116.0, "真相马上揭晓，原来幕后黑手就在现场！"),
    ];
    const runs: EpisodeAudioIndex["runs"] = [
      { episodeNum: 1, absStartSec: 96.0, absEndSec: 100.0, peakDb: -10 },
      { episodeNum: 1, absStartSec: 104.0, absEndSec: 108.0, peakDb: -10 },
      { episodeNum: 1, absStartSec: 112.0, absEndSec: 116.0, peakDb: -10 },
    ];
    const lockedClip = makeClip({
      no: 1,
      locked: true,
      hookSourceId: "src_h1",
      bodySourceIds: ["src_a"],
      segments: [seg("hook", "src_h1", 0, 6), seg("body", "src_a", 8, 100.25)],
      totalDurationSec: 98.25,
      hookDurationSec: 6,
      endText: "好的，我知道了，谢谢你",
      audioCheckStatus: "pass",
      health: {
        status: "repaired_warn", score: 80,
        checks: [{ gate: "duration_bounds", label: "时长", status: "repaired_warn", message: "旧警告" }],
        repairedCount: 1, blockedReasons: [], warnings: ["旧警告"], checkedAt: "",
      },
      candidateEndings: [{ sourceId: "src_a", endSec: 116.28, text: "真相马上揭晓，原来幕后黑手就在现场！", score: 9.1, reason: "真相揭秘", resultingTotalSec: 114.28 }],
    });
    const unlockedClip = makeClip({
      no: 2,
      hookSourceId: "src_h2",
      bodySourceIds: ["src_a"],
      segments: [seg("hook", "src_h2", 0, 6), seg("body", "src_a", 8, 100.25)],
      totalDurationSec: 98.25,
      hookDurationSec: 6,
      endText: "好的，我知道了，谢谢你",
      audioCheckStatus: "pass",
      health: { status: "pass", score: 100, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "" },
      candidateEndings: [{ sourceId: "src_a", endSec: 116.28, text: "真相马上揭晓，原来幕后黑手就在现场！", score: 9.1, reason: "真相揭秘", resultingTotalSec: 114.28 }],
    });
    const lockedBefore = JSON.stringify(lockedClip);
    const session = makeSession([lockedClip, unlockedClip], [srcA, srcH1, srcH2], dir);
    session.minDurationSec = 60;
    session.maxDurationSec = 200;
    session.analysisFingerprint = "mashup_dual_v23-i2";
    session.analysisSourceEpisodeMap = { src_h1: 2, src_h2: 3, src_a: 1 };
    saveMashupSession(session);
    const { saveCachedSubtitles, saveCachedAudioIndex } = await import("../src/main/duanju/analysis-cache");
    saveCachedSubtitles("mashup_dual_v23-i2", "whisper", subsA);
    saveCachedAudioIndex("mashup_v23-i2", [{ episodeNum: 1, noiseFloorDb: -34, runs }]);

    const repairedSession = await repairAllMashupClipsHealth(session.sessionId);
    const reloaded = loadMashupSession(session.sessionId);
    expect(reloaded).not.toBeNull();
    // locked 条目字节级完全一致（含 health / candidateEndings / segments）
    expect(JSON.stringify(reloaded!.clips[0])).toBe(lockedBefore);
    // 未锁定撞尾条目被避让到新尾点，且 endingHook / endText / audio 状态随之刷新（I6）
    const moved = reloaded!.clips.find((c) => c.no === 2)!;
    expect(moved.segments[1].trimEndSec).not.toBeCloseTo(100.25, 2);
    expect(moved.segments[1].trimEndSec).toBeGreaterThan(108);
    expect(moved.endText).not.toBe("悬念自然收尾");
    expect(moved.endText).not.toBe("好的，我知道了，谢谢你");
    expect(moved.endingHook).toBeDefined();
    expect(moved.endingHook!.endLineText).toBe(moved.endText);
    expect(moved.endingHook!.strength === "strong" || moved.endingHook!.strength === "medium").toBe(true);
    expect(repairedSession.validation.passed).toBe(true);

    // ---- I4 + M1: 仅有片中倒叙前贴的源仍可补入开场兜底；reason 使用 initialRealHookCount ----
    const srcFlash = makeSource("src_flash", 300, { bodyStartSec: 0, bodyEndSec: 298, qualityScore: 95 });
    const srcOther = makeSource("src_other", 300, { bodyStartSec: 0, bodyEndSec: 298, qualityScore: 80 });
    const subsI4 = new Map<string, SubtitleLine[]>([
      [
        "src_flash",
        [
          mkLine(1, 0.5, 3.0, "今天天气真不错，我们出去走走吧"),
          mkLine(1, 3.4, 6.0, "回来以后记得把东西收拾好"),
          mkLine(1, 100.0, 102.5, "你给我滚出去，这辈子别再回来！"),
          mkLine(1, 103.0, 105.0, "从今天起这栋房子归我管"),
          mkLine(1, 140.0, 142.5, "你以为拿走我妈留下的玉佩就能冒充林家大小姐吗"),
          mkLine(1, 143.0, 145.0, "真相马上揭晓，原来当年换掉病历的人就在现场"),
        ],
      ],
      ["src_other", [mkLine(2, 0.5, 3.0, "今天天气真不错，我们出去走走吧"), mkLine(2, 3.4, 6.0, "回来以后记得把东西收拾好")]],
    ]);
    const canvas = targetCanvasFor("portrait", "auto_group");
    const { hookPool } = buildHookPoolForGroup({
      groupSources: [srcFlash, srcOther],
      groupOrientation: "portrait",
      canvas,
      grpTargetCount: 6,
      screenwriter: null,
      subtitlesBySourceId: subsI4,
      audioBySourceId: new Map(),
    });
    expect(hookPool.some((h) => h.source.id === "src_flash" && h.isFlashForward)).toBe(true);
    const fallbackFlash = hookPool.find((h) => h.id === "open_src_flash");
    expect(fallbackFlash).toBeDefined();
    expect(fallbackFlash!.origin).toBe("source_opening_fallback");
    expect(fallbackFlash!.reason).toMatch(/仅 \d+ 个/);
    // M1：reason 只统计兜底前真实前贴数（1 个倒叙），绝不把刚 push 的兜底开场误算进去
    expect(fallbackFlash!.reason).toContain("仅 1 个");
    expect(fallbackFlash!.reason).not.toContain("仅 2 个");

    // ---- I7: 同源非倒叙前贴与同源正片配对，正片起播早于前贴收尾 → 自动推到 hook.trimEnd ----
    const srcOpen = makeSource("src_o", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8, bodyEndSec: 298 });
    const hookOpen = {
      id: "open_src_o",
      source: srcOpen,
      trimStart: 0,
      trimEnd: 8,
      category: "独立前贴",
      origin: "opening_pre_roll" as const,
      isTruePreRoll: true,
      text: "遗嘱今天必须当场宣读",
      score: 8.6,
      reason: "独立前贴",
      isFlashForward: false,
    };
    const subsO = new Map<string, SubtitleLine[]>([
      ["src_o", [mkLine(1, 0.5, 7.5, "遗嘱今天必须当场宣读"), mkLine(1, 8.4, 11.0, "遗嘱就在这里，谁都别想动")]],
    ]);
    const endingsO = new Map([
      ["src_o", [{ sourceId: "src_o", endSec: 150.0, score: 8.4, quote: "你以为拿走我妈留下的玉佩就能冒充林家大小姐吗", reason: "质问悬念", aiPicked: false }]],
    ]);
    const solvedI7 = solveBestChainForPair({
      hook: hookOpen,
      body: srcOpen,
      arcStartSec: 0,
      outroDur: 0,
      recipe: buildDedupRecipe(1, "deep_remix", false),
      desiredDur: 140,
      requireUniqueEnding: false,
      groupSources: [srcOpen],
      splicePoints: [],
      splicePolicy: "smart_compatible",
      endingsBySource: endingsO,
      subtitlesBySourceId: subsO,
      hardMinSec: 100,
      rawMaxSec: 150,
      softUpperSec: 170,
      usedComboKeys: new Set<string>(),
      isEndingAlreadyUsed: () => false,
      hookUseCount: new Map<string, number>(),
      bodyArcUseCount: new Map<string, number>(),
      avoidFps: [],
    });
    expect(solvedI7).not.toBeNull();
    expect(solvedI7!.bodySegs[0].trimStartSec).toBeCloseTo(8, 2);
    expect(solvedI7!.bodySegs[0].trimEndSec).toBeGreaterThan(solvedI7!.bodySegs[0].trimStartSec + 15);
    expect(solvedI7!.hookToBodyBridge?.relation).toBe("continuous_same_source");
    // totalDurationSec 与 body 段粗细粒度自洽
    expect(solvedI7!.bodySegs[0].durationSec).toBeCloseTo(
      solvedI7!.bodySegs[0].trimEndSec - solvedI7!.bodySegs[0].trimStartSec,
      2,
    );
    expect(computeWallClockDurationSec(solvedI7!.bodySegs, 1)).toBeGreaterThan(15);
  });
  // =========================================================================
  // 场景 9：I5 planWarnings 落库 + 周期性音频对齐误锁修复回归
  // =========================================================================
  it("场景9a：verifyAndAlignSpliceAudio 在周期性对白包络的并列相关峰上不会跳偏 ~4 秒（真实偏移仍被采信）", () => {
    // 复刻金标准 portable_01 的确定性周期性对白包络（周期 4.5s = 3.4s 说话 + 1.1s 停顿），
    // 这类近似周期节律会让 ±10s 搜索窗内每隔 ~4.3s 出现一个几乎等高的相关峰。
    let state = 101 >>> 0;
    const rng = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0xffffffff;
    };
    const canonSteps = 2700;
    const canonVec = new Float32Array(canonSteps);
    for (let i = 0; i < canonSteps; i++) {
      const t = i / 10;
      const mod = t % 4.5;
      if (mod < 3.4) {
        canonVec[i] =
          0.08 + 0.14 * Math.abs(Math.sin(t * 2.3 + rng() * 0.4)) + 0.06 * Math.abs(Math.cos(t * 5.1));
      } else {
        canonVec[i] = 0.004 + rng() * 0.002;
      }
    }
    const buildVec = (durationSec: number, hookEndSec: number, scale: number, idx: number): Float32Array => {
      const steps = Math.round(durationSec * 10);
      const vec = new Float32Array(steps);
      for (let s = 0; s < steps; s++) {
        const t = s / 10;
        if (t < hookEndSec) {
          vec[s] = 0.1 + 0.08 * Math.abs(Math.sin(t * 3 + idx));
        } else {
          const canonIdx = Math.round((t - hookEndSec) * scale * 10);
          vec[s] = canonIdx >= 0 && canonIdx < canonVec.length ? canonVec[canonIdx] : 0.004;
        }
      }
      return vec;
    };
    const vecA = buildVec(165, 8.0, 1.0, 0);
    const vecB = buildVec(260, 7.5, 1.04, 1);

    // 先证明“并列周期峰”陷阱真实存在：同一模板在 estStartB±1.5s 与 +4.34s 处的相关度几乎并列（差值 < 0.03）
    const corrAtStart = (tA: number, tBEst: number, slope: number, startIdxOverride?: number): number => {
      const durA = vecA.length / 10;
      const postSec = Math.max(1.0, Math.min(3.0, durA - tA - 0.2));
      const preSec = Math.max(2.5, Math.min(8.0 - postSec, tA - 0.1));
      const sA0 = Math.max(0, Math.round((tA - preSec) * 10));
      const wA = Math.round((preSec + postSec) * 10);
      const wB = Math.round(wA / slope);
      const pat = new Float32Array(wB);
      let sumX = 0;
      for (let i = 0; i < wB; i++) {
        const pos = sA0 + i * slope;
        const lo = Math.min(vecA.length - 1, Math.floor(pos));
        const hi = Math.min(vecA.length - 1, lo + 1);
        const frac = pos - Math.floor(pos);
        const val = vecA[lo] * (1 - frac) + vecA[hi] * frac;
        pat[i] = Math.log10(Math.max(0, val) + 1e-4);
        sumX += pat[i];
      }
      const meanX = sumX / wB;
      let denX = 0;
      for (let i = 0; i < wB; i++) {
        pat[i] -= meanX;
        denX += pat[i] * pat[i];
      }
      const preStepsB = (tA * 10 - sA0) / slope;
      const estStartB = Math.round(tBEst * 10 - preStepsB);
      const start = startIdxOverride ?? estStartB;
      let sumY = 0;
      const ys = new Float32Array(wB);
      for (let i = 0; i < wB; i++) {
        ys[i] = Math.log10(Math.max(0, vecB[start + i]) + 1e-4);
        sumY += ys[i];
      }
      const meanY = sumY / wB;
      let num = 0;
      let denY = 0;
      for (let i = 0; i < wB; i++) {
        const dy = ys[i] - meanY;
        num += pat[i] * dy;
        denY += dy * dy;
      }
      return num / Math.sqrt(denX * denY);
    };
    const preSecT = Math.max(2.5, Math.min(8.0 - 3.0, 92.5 - 0.1));
    const sA0T = Math.max(0, Math.round((92.5 - preSecT) * 10));
    const preStepsB = (92.5 * 10 - sA0T) / 1.04;
    const estStartB = Math.round(88.75 * 10 - preStepsB);
    // 真实峰值在 B 的 88.75s(+~0s) 与 93.11s(+4.34s) 附近；+4.34s 对应下标约 estStartB + 45
    const rNear = corrAtStart(92.5, 88.75, 1.04);
    const rFar = corrAtStart(92.5, 88.75, 1.04, estStartB + 44);
    expect(rNear).toBeGreaterThan(0.9);
    expect(rFar).toBeGreaterThan(0.9);
    expect(Math.abs(rFar - rNear)).toBeLessThan(0.03);

    // 修复前纯 argmax 会被远处高 0.008 的周期重影吸引到 ~93.11s（跳偏 4.34s）；
    // 修复后近邻偏好 tie-breaker 应锁回字幕锚点附近，而不是跳到 4 秒外的重影。
    const near = verifyAndAlignSpliceAudio(vecA, vecB, 92.5, 88.75, 1.04);
    expect(near).not.toBeNull();
    expect(near!.peakR).toBeGreaterThan(0.9);
    expect(Math.abs(near!.alignedB - 88.75)).toBeLessThan(0.6);
    expect(Math.abs(near!.alignedB - 93.11)).toBeGreaterThan(2);

    // 真实偏移（字幕锚点本身偏了 2.5s）仍必须被采信，tie-breaker 不能把真实错位压回错误锚点
    const shifted = verifyAndAlignSpliceAudio(vecA, vecB, 92.5, 91.25, 1.04);
    expect(shifted).not.toBeNull();
    expect(shifted!.peakR).toBeGreaterThan(0.9);
    expect(Math.abs(shifted!.alignedB - 93.11)).toBeLessThan(0.6);
  });

  it("场景9b：generateMashupPlanSession 少出片时 planWarnings 随会话落库并可回读", async () => {
    const root = tempDir();
    const srcDir = path.join(root, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    for (const [name, color, freq] of [
      ["a_#落库测试.mp4", "0x2563eb", "330"],
      ["b_#落库测试.mp4", "0xf97316", "440"],
    ] as const) {
      await runFfmpeg([
        "-y", "-v", "error",
        "-f", "lavfi", "-i", `color=c=${color}:s=360x640:r=30:d=9`,
        "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=44100:duration=9`,
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "64k", "-shortest", path.join(srcDir, name),
      ]);
    }
    // 两条 9s 源 + 目标 4 条（每条至少 6s 且结尾必须唯一）：必然少出片，规划器会写入真实瓶颈告警
    const session = await generateMashupPlanSession({
      sourcesDir: srcDir,
      clipCount: 4,
      minDurationSec: 6,
      maxDurationSec: 10,
      depthMode: "deep_remix",
      orientationMode: "auto_group",
      useAiRanking: false,
      skipWhisper: true,
      enableTransitionWhoosh: false,
    });
    expect(session.clips.length).toBeLessThan(4);
    expect(Array.isArray(session.planWarnings)).toBe(true);
    expect(session.planWarnings!.some((w) => w.includes("少于目标"))).toBe(true);
    // 回读磁盘会话仍保留 planWarnings（I5 落库，不再只在本次返回对象上闪现）
    const reloaded = loadMashupSession(session.sessionId);
    expect(reloaded).not.toBeNull();
    expect(reloaded!.planWarnings).toEqual(session.planWarnings);
    expect(reloaded!.planWarnings!.length).toBeGreaterThan(0);
  }, 120000);

  // =========================================================================
  // v2.3.0 Fix Pass A 回归：Critical 1–3 + Important 4–12
  // =========================================================================
  it("场景10（C1）：4 素材 Critic drop_mid_splice 一次清除全部 body_splice，主源安全延伸并同步整条成片字段", () => {
    const { srcH, srcB, srcC, srcD } = relaySources();
    const clip = makeClip({
      no: 1,
      hookSourceId: "src_h",
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      bodySourceIds: ["src_b", "src_c", "src_d"],
      midSpliceCount: 2,
      segments: [
        seg("hook", "src_h", 0, 6),
        seg("body", "src_b", 8, 62),
        seg("body_splice", "src_c", 60, 92),
        seg("body_splice", "src_d", 90, 150),
      ],
      totalDurationSec: 154,
      endText: "你以为你赢定了吗？",
      relayHops: [
        { hopIndex: 1, fromSourceId: "src_b", fromFileName: "src_b.mp4", cutOutSec: 62, toSourceId: "src_c", toFileName: "src_c.mp4", cutInSec: 60, outLineText: "", inLineText: "", continuityStatus: "verified", reason: "旧棒1" },
        { hopIndex: 2, fromSourceId: "src_c", fromFileName: "src_c.mp4", cutOutSec: 92, toSourceId: "src_d", toFileName: "src_d.mp4", cutInSec: 90, outLineText: "", inLineText: "", continuityStatus: "verified", reason: "旧棒2" },
      ],
      candidateEndings: [
        { sourceId: "src_b", endSec: 122, text: "你以为这就结束了吗，真正的好戏才开始！", score: 9.2, reason: "反转摊牌", resultingTotalSec: 0 },
        { sourceId: "src_d", endSec: 150, text: "你以为你赢定了吗？", score: 8.4, reason: "质问悬念", resultingTotalSec: 0 },
      ],
      endingHook: evaluateEndingCliffhanger("你以为你赢定了吗？"),
    });
    const diffs: CutMutationDiffDto[] = [];
    applyCriticReviewsToClips({
      reviews: [{ clipNo: 1, issueSeverity: "drop_mid_splice", criticNote: "两棒换源都割裂，改单源" }],
      clips: [clip],
      sources: [srcH, srcB, srcC, srcD],
      subtitlesBySourceId: new Map(),
      hardMinSec: 100,
      softUpperSec: 170,
      diffs,
    });
    expect(clip.segments.some((s) => s.role === "body_splice")).toBe(false);
    expect(clip.midSpliceCount).toBe(0);
    expect(clip.bodySourceIds).toEqual(["src_b"]);
    expect(clip.relayHops).toEqual([]);
    const body = clip.segments.find((s) => s.role === "body")!;
    expect(body.sourceId).toBe("src_b");
    expect(body.trimStartSec).toBe(8);
    expect(body.trimEndSec).toBeCloseTo(122, 2);
    expect(body.trimEndSec).toBeLessThanOrEqual(srcB.bodyEndSec);
    expect(clip.totalDurationSec).toBeCloseTo(6 + (122 - 8), 2);
    expect(clip.endText).toBe("你以为这就结束了吗，真正的好戏才开始！");
    expect(clip.endingHook).toBeDefined();
    expect(clip.endingHook!.endLineText).toBe("你以为这就结束了吗，真正的好戏才开始！");
    expect(clip.endingHook!.score).toBe(9.2);
    expect(clip.endingHook!.category).toBe("AI 精选悬念");
    expect(clip.endingHook!.reason).toContain("反转摊牌");
    expect(clip.candidateEndings).toHaveLength(1);
    expect(clip.candidateEndings!.every((ce) => ce.sourceId === "src_b")).toBe(true);
    expect(clip.candidateEndings![0].resultingTotalSec).toBeCloseTo(6 + (122 - 8), 2);
    expect(clip.origin).toBe("critic_repaired");
    expect(diffs).toHaveLength(1);
    expect(diffs[0].round).toBe("critic_repair");
    expect(diffs[0].field).toBe("midSplice");
    expect(diffs[0].reason).toContain("清除全部 2 个接力段");
  });

  it("场景11（C2）：4 素材 repairMashupClipHealth 坏换源升级修复清除全部 body_splice 并延伸主源，末尾 reconcile 同步 endingHook/relayHops", async () => {
    const dir = tempDir();
    const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6, hookText: "遗嘱今天必须当众说清楚，谁也别想独吞" });
    const srcB = makeSource("src_b", 120, { bodyStartSec: 0, bodyEndSec: 102 });
    const srcC = makeSource("src_c", 260, { bodyStartSec: 0, bodyEndSec: 258 });
    const srcD = makeSource("src_d", 260, { bodyStartSec: 0, bodyEndSec: 258 });
    const clip = makeClip({
      no: 1,
      hookSourceId: "src_h",
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      hookText: "遗嘱今天必须当众说清楚，谁也别想独吞",
      bodySourceIds: ["src_b", "src_c", "src_d"],
      midSpliceCount: 2,
      segments: [
        seg("hook", "src_h", 0, 6),
        seg("body", "src_b", 0, 60),
        seg("body_splice", "src_c", 58, 90),
        seg("body_splice", "src_d", 88, 150),
      ],
      totalDurationSec: 160,
      endText: "你以为你赢定了吗？",
      candidateEndings: [
        { sourceId: "src_b", endSec: 88, text: "你以为这就结束了吗，真正的好戏才开始！", score: 9.2, reason: "反转摊牌", resultingTotalSec: 0 },
        { sourceId: "src_d", endSec: 150, text: "你以为你赢定了吗？", score: 8.4, reason: "质问悬念", resultingTotalSec: 0 },
      ],
      relayHops: [
        { hopIndex: 1, fromSourceId: "src_b", fromFileName: "src_b.mp4", cutOutSec: 60, toSourceId: "src_c", toFileName: "src_c.mp4", cutInSec: 58, outLineText: "", inLineText: "", continuityStatus: "verified", reason: "旧棒1" },
        { hopIndex: 2, fromSourceId: "src_c", fromFileName: "src_c.mp4", cutOutSec: 90, toSourceId: "src_d", toFileName: "src_d.mp4", cutInSec: 88, outLineText: "", inLineText: "", continuityStatus: "verified", reason: "旧棒2" },
      ],
      audioCheckStatus: "pass",
    });
    const session = makeSession([clip], [srcH, srcB, srcC, srcD], dir);
    session.minDurationSec = 100;
    session.maxDurationSec = 150;
    session.plannerUsed = "local_rules";
    session.splicePoints = [
      { sourceIdA: "src_b", timeA: 60, sourceIdB: "src_c", timeB: 58, matchedText: "你到底想干什么", postSilenceSec: 0.3, speedRatioDelta: 0.02, audioCorr: 0.9, compatible: false, incompatReason: "测试：第1棒强制不兼容" },
      { sourceIdA: "src_c", timeA: 90, sourceIdB: "src_d", timeB: 88, matchedText: "真相只有一个", postSilenceSec: 0.3, speedRatioDelta: 0.02, audioCorr: 0.9, compatible: false, incompatReason: "测试：第2棒强制不兼容" },
    ];
    saveMashupSession(session);
    await repairMashupClipHealth(session.sessionId, 1);
    const reloaded = loadMashupSession(session.sessionId);
    expect(reloaded).not.toBeNull();
    const repaired = reloaded!.clips[0];
    expect(repaired.segments.some((s) => s.role === "body_splice")).toBe(false);
    expect(repaired.midSpliceCount).toBe(0);
    expect(repaired.bodySourceIds).toEqual(["src_b"]);
    expect(repaired.relayHops ?? []).toEqual([]);
    const body = repaired.segments.find((s) => s.role === "body")!;
    expect(body.sourceId).toBe("src_b");
    expect(body.trimStartSec).toBe(0);
    expect(body.trimEndSec).toBeCloseTo(102, 2);
    expect(body.trimEndSec).toBeLessThanOrEqual(srcB.bodyEndSec);
    expect(repaired.totalDurationSec).toBeCloseTo(6 + 102, 2);
    expect(repaired.origin).toBe("user_edited");
    expect(repaired.candidateEndings).toHaveLength(1);
    expect(repaired.candidateEndings![0].sourceId).toBe("src_b");
    expect(repaired.candidateEndings![0].resultingTotalSec).toBeCloseTo(6 + 88, 2);
    expect(repaired.endingHook).toBeDefined();
    expect(repaired.endingHook!.endLineText).toBe(repaired.endText);
    expect(repaired.health?.status).not.toBe("blocked");
    expect(reloaded!.validation.passed).toBe(true);
  });

  it("场景12（C3）：Critic weak 无说明也立即降级并保留旧风险；Oracle 修复重算后仍保持 weak 与导演分上限；cleanedEndText 同步 endingHook", () => {
    const srcA = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8, bodyEndSec: 298 });
    const subsA = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(1, 5.0, 7.5, "遗嘱到底被谁拿走了？"),
          mkLine(1, 8.2, 10.0, "遗嘱就在书房保险柜里，谁也别想抢走"),
          mkLine(1, 148.0, 150.0, "你以为这就结束了吗，真正的好戏才开始！"),
        ],
      ],
    ]);
    const clip = makeClip({
      no: 1,
      hookSourceId: "src_a",
      bodySourceIds: ["src_a"],
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      hookText: "遗嘱到底被谁拿走了？",
      segments: [seg("hook", "src_a", 0, 8), seg("body", "src_a", 8, 150)],
      totalDurationSec: 150,
      hookDurationSec: 8,
      endText: "你以为你赢定了吗？",
      hookToBodyBridge: {
        relation: "cross_source_opening",
        label: "跨源片头",
        hookTailText: "前贴末句",
        bodyLeadText: "正片首句",
        detail: "系统实测：跨源衔接正常",
        riskNote: "旧风险A",
        coherenceScore: 70,
        coherenceLevel: "acceptable",
        logicEvidence: "前贴尾句与正片前 20s 未检出共同主题/人物/冲突词",
      },
      directorQuality: {
        totalScore: 86, level: "high", hookIntegrity: 20, narrativeCoherence: 20,
        cliffhangerTension: 18, avSmoothness: 15, durationCompliance: 12, notes: [],
      },
    });
    applyCriticReviewsToClips({
      reviews: [{ clipNo: 1, hookBodyCoherence: "weak" }],
      clips: [clip],
      sources: [srcA],
      subtitlesBySourceId: subsA,
      hardMinSec: 100,
      softUpperSec: 170,
      diffs: [],
    });
    // C3：无 hookBodyBridgeNote 也必须降级，riskNote 追加不覆盖，导演分封顶 <=78 且不得 high
    expect(clip.hookToBodyBridge!.coherenceLevel).toBe("weak");
    expect(clip.hookToBodyBridge!.coherenceScore).toBeLessThanOrEqual(45);
    expect(clip.hookToBodyBridge!.riskNote).toContain("旧风险A");
    expect(clip.hookToBodyBridge!.riskNote).toContain("AI 终审");
    expect(clip.hookToBodyBridge!.riskNote).toContain("未补充具体说明");
    expect(clip.hookToBodyBridge!.logicEvidence ?? "").toContain("AI 终审");
    expect(clip.hookToBodyBridge!.detail).toContain("未补充具体说明");
    expect(clip.directorQuality!.totalScore).toBeLessThanOrEqual(78);
    expect(clip.directorQuality!.level).not.toBe("high");

    // 终检重算：同源连续前贴本会被 evaluateHookToBodyLink 重评为 strong（>=85），但 Critic weak 必须保留
    reconcileClipsAfterPostProcessing(
      [clip],
      [srcA],
      subsA,
      [{ round: "oracle_repair", clipNo: 1, field: "endAbsSec", beforeValue: "src_a@150.00s", afterValue: "src_a@150.00s", reason: "模拟 Oracle 修复" }],
      "local_rules",
      [],
      [srcA],
    );
    expect(clip.hookToBodyBridge!.relation).toBe("continuous_same_source");
    expect(clip.hookToBodyBridge!.coherenceLevel).toBe("weak");
    expect(clip.hookToBodyBridge!.coherenceScore).toBeLessThanOrEqual(45);
    expect(clip.hookToBodyBridge!.riskNote).toContain("旧风险A");
    expect(clip.hookToBodyBridge!.riskNote).toContain("AI 终审");
    expect(clip.hookToBodyBridge!.logicEvidence ?? "").toContain("AI 终审");
    expect(clip.endText).toBe("你以为这就结束了吗，真正的好戏才开始！");
    expect(clip.endingHook?.endLineText).toBe(clip.endText);
    expect(clip.directorQuality!.totalScore).toBeLessThanOrEqual(78);
    expect(clip.directorQuality!.level).not.toBe("high");

    // cleanedEndText 纠错后 endingHook.endLineText 立即同步
    const clipClean = makeClip({
      no: 2,
      segments: [seg("hook", "src_a", 0, 8), seg("body", "src_a", 8, 150)],
      endText: "你以为这就结束了吗",
      endingHook: evaluateEndingCliffhanger("你以为这就结束了吗"),
    });
    const beforeClean = clipClean.endingHook!.endLineText;
    applyCriticReviewsToClips({
      reviews: [{ clipNo: 2, cleanedEndText: "你以为这就结束了吗？" }],
      clips: [clipClean],
      hardMinSec: 100,
      softUpperSec: 170,
      diffs: [],
    });
    expect(beforeClean).toBe("你以为这就结束了吗");
    expect(clipClean.endText).toBe("你以为这就结束了吗？");
    expect(clipClean.endingHook!.endLineText).toBe("你以为这就结束了吗？");
  });

  it("场景13（I4/I5）：咬合分防虚高、主题词典去泛词、平淡收尾优先判弱且自然尾不被硬抬、AI 高分覆盖同步 category/reason", () => {
    // A) 跨源无入口组/无主题回响：前贴带「！」也不得虚高 → weak <=45
    const srcH1 = makeSource("src_h1", 40, { hasDistinctHook: true, hookEndSec: 6, hookText: "你这个废物，今天必须给我跪下！" });
    const srcB1 = makeSource("src_b1", 200, { bodyStartSec: 0, bodyEndSec: 198 });
    const hookH1 = {
      id: "open_src_h1", source: srcH1, trimStart: 0, trimEnd: 6, category: "独立前贴",
      origin: "opening_pre_roll" as const, isTruePreRoll: true, text: "你这个废物，今天必须给我跪下！",
      score: 8.2, reason: "测试", isFlashForward: false,
    };
    const subs1 = new Map<string, SubtitleLine[]>([
      ["src_h1", [mkLine(1, 0.3, 5.5, "你这个废物，今天必须给我跪下！")]],
      ["src_b1", [mkLine(2, 0.5, 3.0, "今天的天气真不错，我打算去公园散步")]],
    ]);
    const weakLink = evaluateHookToBodyLink({ hook: hookH1, body: srcB1, arcStartSec: 0, subtitlesBySourceId: subs1, splicePoints: [], groupSources: [srcH1, srcB1] });
    expect(weakLink.reject).toBe(false);
    expect(weakLink.bridge.coherenceLevel).toBe("weak");
    expect(weakLink.bridge.coherenceScore).toBeLessThanOrEqual(45);
    expect(weakLink.bridge.riskNote ?? "").toContain("逻辑咬合偏弱");

    // B) 仅入口组匹配、无主题回响 → 封顶 acceptable <=70
    const srcH2 = makeSource("src_h2", 40, { hasDistinctHook: true, hookEndSec: 6, hookText: "你这个废物，今天必须给我跪下！", storyEntryGroup: "旁白开场组" });
    const srcB2 = makeSource("src_b2", 200, { bodyStartSec: 0, bodyEndSec: 198, storyEntryGroup: "旁白开场组" });
    const hookH2 = { ...hookH1, id: "open_src_h2", source: srcH2, bestEntryGroup: "旁白开场组" };
    const subs2 = new Map<string, SubtitleLine[]>([
      ["src_h2", [mkLine(1, 0.3, 5.5, "你这个废物，今天必须给我跪下！")]],
      ["src_b2", [mkLine(2, 0.5, 3.0, "今天的天气真不错，我打算去公园散步")]],
    ]);
    const entryLink = evaluateHookToBodyLink({ hook: hookH2, body: srcB2, arcStartSec: 0, subtitlesBySourceId: subs2, splicePoints: [], groupSources: [srcH2, srcB2] });
    expect(entryLink.bridge.relation).toBe("entry_group_matched");
    expect(entryLink.bridge.coherenceScore).toBeLessThanOrEqual(70);
    expect(entryLink.bridge.coherenceLevel).toBe("acceptable");

    // C) 同源倒叙（opening_pre_roll 来源标记）保持 flash_forward_payoff；无证据封顶 acceptable <=68；倒叙点距起播 <35s 封顶 weak <=49
    const srcF = makeSource("src_f", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const hookFlash = {
      id: "open_src_f", source: srcF, trimStart: 100, trimEnd: 108, category: "片头独立前贴",
      origin: "opening_pre_roll" as const, isTruePreRoll: true, text: "你给我滚出去，这辈子别再回来！",
      score: 8.0, reason: "测试", isFlashForward: true,
    };
    const subsF = new Map<string, SubtitleLine[]>([
      ["src_f", [
        mkLine(1, 9.0, 12.0, "今天天气真不错，我们出去走走吧"),
        mkLine(1, 80.5, 83.0, "今天天气真不错，我们出去走走吧"),
        mkLine(1, 100.2, 107.8, "你给我滚出去，这辈子别再回来！"),
      ]],
    ]);
    const flashFar = evaluateHookToBodyLink({ hook: hookFlash, body: srcF, arcStartSec: 8, subtitlesBySourceId: subsF, splicePoints: [], groupSources: [srcF] });
    expect(flashFar.reject).toBe(false);
    expect(flashFar.bridge.relation).toBe("flash_forward_payoff");
    expect(flashFar.bridge.relation).not.toBe("continuous_same_source");
    expect(flashFar.bridge.coherenceScore).toBeLessThanOrEqual(68);
    expect(flashFar.bridge.coherenceLevel).toBe("acceptable");
    const flashNear = evaluateHookToBodyLink({ hook: hookFlash, body: srcF, arcStartSec: 80, subtitlesBySourceId: subsF, splicePoints: [], groupSources: [srcF] });
    expect(flashNear.bridge.relation).toBe("flash_forward_payoff");
    expect(flashNear.bridge.coherenceScore).toBeLessThanOrEqual(49);
    expect(flashNear.bridge.coherenceLevel).toBe("weak");

    // D) 主题词典去泛词：钱/死/杀/滚/公司/身份/小姐/夫人/老板/孩子/房子/医生/医院 不再算回响；具体冲突/道具词仍命中
    const genericEcho = findThemeEchoWords("钱和房子都给公司", "老板的孩子死了，医生在医院，夫人和小滚出门");
    expect(genericEcho).toEqual([]);
    expect(findThemeEchoWords("遗嘱到底留给谁", "遗嘱今天必须当众公开")).toEqual(["遗嘱"]);

    // E) 平淡收尾优先判弱：原来如此，我知道了 → weak / 偏平淡收尾 / <=5.4
    const flatHook = evaluateEndingCliffhanger("原来如此，我知道了");
    expect(flatHook.strength).toBe("weak");
    expect(flatHook.category).toBe("偏平淡收尾");
    expect(flatHook.score).toBeLessThanOrEqual(5.4);
    for (const phrase of ["好的，我知道了", "行吧我知道了", "明白了", "没事", "走吧"]) {
      const h = evaluateEndingCliffhanger(phrase);
      expect(h.strength).toBe("weak");
      expect(h.category).toBe("偏平淡收尾");
      expect(h.score).toBeLessThanOrEqual(5.4);
    }
    // buildEndingPoolBySource naturalEnd 不再把平淡句硬抬到 7.4
    const srcFlat = makeSource("src_flat", 120, { bodyStartSec: 0, bodyEndSec: 100 });
    const subsFlat = new Map<string, SubtitleLine[]>([
      ["src_flat", [mkLine(1, 30.0, 32.0, "好的，我知道了，谢谢你")]],
    ]);
    const flatPool = buildEndingPoolBySource({
      activeSources: [srcFlat],
      screenwriter: null,
      subtitlesBySourceId: subsFlat,
      audioBySourceId: new Map(),
    });
    const naturalFlat = (flatPool.endingsBySource.get("src_flat") ?? []).find((e) => Math.abs(e.endSec - 100) < 0.6);
    expect(naturalFlat).toBeDefined();
    expect(naturalFlat!.quote).toBe("好的，我知道了，谢谢你");
    expect(naturalFlat!.score).toBeLessThanOrEqual(5.4);
    expect(naturalFlat!.strength).toBe("weak");

    // F) AI/候选高分覆盖本地分时同步 category 与 reason
    const aiHook = buildEndingHookForClip(
      { segments: [seg("hook", "src_h", 0, 6), seg("body", "src_f", 8, 150)], endText: "好的，我知道了", endingHook: evaluateEndingCliffhanger("好的，我知道了") },
      new Map(),
      9.2,
      "反转摊牌",
    );
    expect(aiHook).toBeDefined();
    expect(aiHook!.score).toBe(9.2);
    expect(aiHook!.strength).toBe("strong");
    expect(aiHook!.category).toBe("AI 精选悬念");
    expect(aiHook!.reason).toContain("AI 精选高分悬念断崖");
    expect(aiHook!.reason).toContain("反转摊牌");
  });

  it("场景14（I6）：4 素材 repairAllMashupClipsHealth 结尾避让后触发 reconcile（relayHops/endingHook）与 endThumbDataUrl 刷新", async () => {
    const root = tempDir();
    const srcDir = path.join(root, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    const dPath = path.join(srcDir, "src_d.mp4");
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "testsrc=s=360x640:r=10:d=40",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      dPath,
    ]);
    const srcH1 = makeSource("src_h1", 200, { bodyEndSec: 198 });
    const srcH2 = makeSource("src_h2", 200, { bodyEndSec: 198 });
    const srcB = makeSource("src_b", 200, { bodyEndSec: 198 });
    const srcC = makeSource("src_c", 200, { bodyEndSec: 198 });
    const srcD = makeSource("src_d", 60, { filePath: dPath, fileName: "src_d.mp4", bodyStartSec: 0, bodyEndSec: 40, durationSec: 60 });
    const passHealth = { status: "pass" as const, score: 100, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "" };
    // 条目 1 占住 src_d@22.00；条目 2 是 4 素材（hook→B→C→D），末尾接力段 src_d 也落在 22.00 → 撞尾需避让
    const clip1 = makeClip({
      no: 1,
      hookSourceId: "src_h2",
      bodySourceIds: ["src_d"],
      hookOrigin: "source_opening_fallback",
      segments: [seg("hook", "src_h2", 0, 2), seg("body", "src_d", 0, 22)],
      totalDurationSec: 24,
      endText: "我才是真正的继承人",
      endThumbDataUrl: "OLD_THUMB_1",
      audioCheckStatus: "pass",
      health: passHealth,
    });
    const clip2 = makeClip({
      no: 2,
      hookSourceId: "src_h1",
      bodySourceIds: ["src_b", "src_c", "src_d"],
      hookOrigin: "source_opening_fallback",
      midSpliceCount: 2,
      segments: [
        seg("hook", "src_h1", 0, 2),
        seg("body", "src_b", 0, 12),
        seg("body_splice", "src_c", 10, 20),
        seg("body_splice", "src_d", 18, 22),
      ],
      totalDurationSec: 28,
      endText: "旧结尾",
      endThumbDataUrl: "OLD_THUMB_2",
      audioCheckStatus: "pass",
      health: passHealth,
      candidateEndings: [
        { sourceId: "src_d", endSec: 35.25, text: "你以为这就结束了吗，真正的好戏才开始！", score: 9.2, reason: "反转摊牌", resultingTotalSec: 0 },
      ],
    });
    // 真实流程里 segments 携带源文件真实 filePath（片尾缩略图重新抽帧依赖它）
    for (const c of [clip1, clip2]) {
      c.segments = c.segments.map((sg) => (sg.sourceId === "src_d" ? { ...sg, filePath: dPath } : sg));
    }
    const session = makeSession([clip1, clip2], [srcH1, srcH2, srcB, srcC, srcD], root);
    session.minDurationSec = 10;
    session.maxDurationSec = 40;
    session.analysisFingerprint = "mashup_dual_v23-i6";
    session.analysisSourceEpisodeMap = { src_h1: 1, src_h2: 2, src_b: 3, src_c: 4, src_d: 5 };
    saveMashupSession(session);
    const { saveCachedSubtitles } = await import("../src/main/duanju/analysis-cache");
    // 字幕缓存按伪合集绝对时间落盘：ep4(src_c) 起点 600s，ep5(src_d) 起点 800s
    saveCachedSubtitles("mashup_dual_v23-i6", "whisper", [
      mkLine(4, 616.0, 619.5, "真相只有一个"),
      mkLine(4, 620.2, 622.0, "你逃不掉了"),
      mkLine(5, 815.5, 818.0, "真相只有一个"),
      mkLine(5, 819.0, 821.0, "你逃不掉了"),
      mkLine(5, 833.5, 835.0, "你以为这就结束了吗，真正的好戏才开始！"),
    ]);
    const repaired = await repairAllMashupClipsHealth(session.sessionId);
    const after2 = repaired.clips.find((c) => c.no === 2)!;
    // 末尾接力段（body_splice src_d）被避让到新高分悬念尾，且 reconcile 已按最终片段刷新
    const last2 = after2.segments[after2.segments.length - 1];
    expect(last2.sourceId).toBe("src_d");
    expect(last2.trimEndSec).toBeCloseTo(35.25, 2);
    expect(after2.endText).toBe("你以为这就结束了吗，真正的好戏才开始！");
    expect(after2.endingHook).toBeDefined();
    expect(after2.endingHook!.endLineText).toBe("你以为这就结束了吗，真正的好戏才开始！");
    expect(after2.relayHops).toBeDefined();
    expect(after2.relayHops).toHaveLength(2);
    expect(after2.relayHops![0].fromSourceId).toBe("src_b");
    expect(after2.relayHops![0].toSourceId).toBe("src_c");
    expect(after2.relayHops![1].fromSourceId).toBe("src_c");
    expect(after2.relayHops![1].toSourceId).toBe("src_d");
    expect(after2.relayHops![1].cutOutSec).toBeCloseTo(20, 2);
    expect(after2.relayHops![1].cutInSec).toBeCloseTo(18, 2);
    expect(after2.relayHops![1].outLineText).toContain("真相只有一个");
    expect(after2.relayHops![1].inLineText).toContain("真相只有一个");
    expect(after2.relayHops![1].continuityStatus).toBe("verified");
    expect(after2.endThumbDataUrl ?? "").toMatch(/^data:image\//);
    expect(after2.endThumbDataUrl).not.toBe("OLD_THUMB_2");
    expect(after2.totalDurationSec).toBeCloseTo(2 + 12 + 10 + (35.25 - 18), 2);
    // 未撞尾的条目 1 不受影响
    const after1 = repaired.clips.find((c) => c.no === 1)!;
    expect(after1.segments[after1.segments.length - 1].trimEndSec).toBeCloseTo(22, 2);
    expect(after1.endText).toBe("我才是真正的继承人");
    expect(after1.endThumbDataUrl).toBe("OLD_THUMB_1");
  }, 120000);

  it("场景15（I7）：planMashupClips 锁定条目深拷贝冻结 —— 规划/Oracle/后处理结束后 locked 仍字节级原样", async () => {
    const sources = ["src_a", "src_b", "src_c"].map((id) => makeSource(id, 320, { bodyStartSec: 0, bodyEndSec: 318 }));
    const locked = makeClip({
      no: 1,
      locked: true,
      hookSourceId: "src_a",
      bodySourceIds: ["src_a"],
      hookOrigin: "source_opening_fallback",
      hookOriginLabel: "原片开场兜底（非独立前贴）",
      endText: "锁定独立结尾1",
      whyThisCombo: "锁定判词不可改",
      audioCheckOk: true,
      audioCheckStatus: "pass",
      audioNote: "ok",
      totalDurationSec: 105,
      hookDurationSec: 5,
      endThumbDataUrl: "LOCKED_THUMB",
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 110)],
      endingHook: evaluateEndingCliffhanger("锁定独立结尾1"),
      candidateEndings: [{ sourceId: "src_a", endSec: 110, text: "锁定独立结尾1", score: 8.8, reason: "锁定", resultingTotalSec: 105 }],
      relayHops: [],
      hookToBodyBridge: {
        relation: "continuous_same_source", label: "同源连续", hookTailText: "锁定前贴尾句", bodyLeadText: "锁定正片首句",
        detail: "锁定衔接描述", coherenceScore: 90, coherenceLevel: "strong", logicEvidence: "锁定证据",
      },
      directorQuality: {
        totalScore: 88, level: "high", hookIntegrity: 22, narrativeCoherence: 22,
        cliffhangerTension: 18, avSmoothness: 14, durationCompliance: 12, notes: ["锁定备注"],
      },
      health: { status: "pass", score: 100, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "2026-01-01T00:00:00.000Z" },
    });
    const snapshot = JSON.stringify(locked);
    const audioBySourceId = new Map<string, EpisodeAudioIndex>(sources.map((src, idx) => [src.id, {
      episodeNum: idx + 1, noiseFloorDb: -34,
      runs: [{ episodeNum: idx + 1, absStartSec: 4.8, absEndSec: 5.4, peakDb: -10 }],
    }]));
    const result = await planMashupClips({
      dramaTitle: "锁定冻结回归", sources, splicePoints: [], outros: [], audioIndex: [], audioBySourceId,
      subtitlesBySourceId: new Map(), clipCount: 3, minDurationSec: 30, maxDurationSec: 280,
      depthMode: "hook_swap", orientationMode: "force_portrait", useAiRanking: false,
      enableTransitionWhoosh: false, checkVisualTail: false, lockedClips: [locked],
    });
    expect(result.clips.length).toBeGreaterThan(1);
    const frozen = result.clips.find((c) => c.locked);
    expect(frozen).toBeDefined();
    expect(frozen!.no).toBe(1);
    expect(JSON.stringify(frozen)).toBe(snapshot);
    expect(new Set(result.clips.map((c) => c.no)).size).toBe(result.clips.length);
  });

  it("场景16（I10）：Oracle 缺失音频包络时不盲扫 1.0s 网格/音频 run；仅按候选池+真实字幕句尾延伸主源，移除已删源候选尾并标 unverified", async () => {
    const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6, hookText: "遗嘱今天必须当众说清楚，谁也别想独吞" });
    const srcH2 = makeSource("src_h2", 60, { bodyEndSec: 58 });
    const srcA = makeSource("src_a", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const srcB = makeSource("src_b", 260, { bodyStartSec: 0, bodyEndSec: 258 });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 0.3, 5.5, "遗嘱今天必须当众说清楚，谁也别想独吞")]],
      ["src_a", [
        mkLine(1, 67.0, 69.5, "你到底想干什么"),
        mkLine(1, 70.2, 72.5, "把东西还给我"),
        mkLine(1, 153.5, 158.0, "你以为这就结束了吗，真正的好戏才开始！"),
      ]],
      ["src_b", [
        mkLine(2, 66.0, 69.0, "你到底想干什么"),
        mkLine(2, 80.0, 83.0, "三年后我终于回来了"),
      ]],
    ]);
    const clip = makeClip({
      no: 1,
      hookSourceId: "src_h",
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      hookText: "遗嘱今天必须当众说清楚，谁也别想独吞",
      bodySourceIds: ["src_a", "src_b"],
      midSpliceCount: 1,
      segments: [seg("hook", "src_h", 0, 6), seg("body", "src_a", 8, 70), seg("body_splice", "src_b", 70, 150)],
      totalDurationSec: 148,
      endText: "旧结尾",
      candidateEndings: [
        { sourceId: "src_a", endSec: 158.25, text: "你以为这就结束了吗，真正的好戏才开始！", score: 9.2, reason: "反转摊牌", resultingTotalSec: 0 },
        { sourceId: "src_b", endSec: 150, text: "三年后我终于回来了", score: 7.0, reason: "旧候选", resultingTotalSec: 0 },
      ],
    });
    // 另一条锁定成片在 src_a@150.30 占位 → cleanEnd 150.00 与 151/152… 等网格点全部撞尾
    const other = makeClip({
      no: 2,
      locked: true,
      hookSourceId: "src_h2",
      bodySourceIds: ["src_a"],
      segments: [seg("hook", "src_h2", 0, 6), seg("body", "src_a", 8, 150.3)],
      totalDurationSec: 148.3,
      endText: "我跟你们拼了",
    });
    const diffs: CutMutationDiffDto[] = [];
    await auditAndRepairMashupClips({
      clips: [clip, other],
      sources: [srcH, srcH2, srcA, srcB],
      splicePoints: [],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
      hardMinSec: 100,
      softUpperSec: 170,
      diffs,
      checkVisualTail: false,
    });
    expect(clip.segments.some((s) => s.role === "body_splice")).toBe(false);
    expect(clip.midSpliceCount).toBe(0);
    expect(clip.bodySourceIds).toEqual(["src_a"]);
    const body = clip.segments.find((s) => s.role === "body")!;
    expect(body.trimEndSec).toBeCloseTo(158.25, 2);
    expect(body.trimEndSec).not.toBeCloseTo(150, 1);
    expect(clip.endText).toBe("你以为这就结束了吗，真正的好戏才开始！");
    expect(clip.candidateEndings!.map((ce) => ce.sourceId)).toEqual(["src_a"]);
    expect(clip.candidateEndings![0].resultingTotalSec).toBeCloseTo(156.25, 2);
    expect(clip.audioCheckOk).toBe(false);
    expect(clip.audioCheckStatus).toBe("unverified");
    expect(clip.audioNote ?? "").toContain("缺少音频包络缓存");
    expect(diffs.some((d) => d.field === "midSplice")).toBe(true);
    // 锁定占位条目原样不动
    expect(other.segments[1].trimEndSec).toBeCloseTo(150.3, 2);
    expect(other.endText).toBe("我跟你们拼了");
  });

  it("场景17（I12/I8）：reconcile 4 素材逐棒统计 speedDeltaMax（找不到匹配点回退 0.15）；legacy 无 hookOrigin 的同源倒叙重叠被 C2 拦截；updateMashupClip 在 Oracle 之后二次同步时长/结尾", async () => {
    // ---- A) speedDeltaMax 覆盖所有 (body|body_splice)→body_splice 接缝 ----
    const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6 });
    const srcB = makeSource("src_b", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const srcC = makeSource("src_c", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const srcD = makeSource("src_d", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const relaySources4 = [srcH, srcB, srcC, srcD];
    const mkRelayClip = (no: number) => makeClip({
      no,
      hookSourceId: "src_h",
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      bodySourceIds: ["src_b", "src_c", "src_d"],
      midSpliceCount: 2,
      segments: [
        seg("hook", "src_h", 0, 6),
        seg("body", "src_b", 0, 60),
        seg("body_splice", "src_c", 58, 90),
        seg("body_splice", "src_d", 88, 150),
      ],
      totalDurationSec: 150,
      endText: "你以为这就结束了吗，真正的好戏才开始！",
      directorQuality: {
        totalScore: 80, level: "medium", hookIntegrity: 20, narrativeCoherence: 20,
        cliffhangerTension: 16, avSmoothness: 15, durationCompliance: 12, notes: [],
      },
    });
    const relayDiff = (clipNo: number): CutMutationDiffDto[] => [
      { round: "oracle_repair", clipNo, field: "endAbsSec", beforeValue: "src_d@150.00s", afterValue: "src_d@150.00s", reason: "模拟 Oracle 修复后重算" },
    ];
    const sp1: MashupMidSplicePointDto = { sourceIdA: "src_b", timeA: 60, sourceIdB: "src_c", timeB: 58, matchedText: "", postSilenceSec: 0.2, speedRatioDelta: 0.02, audioCorr: 0.9, compatible: true };
    const sp2: MashupMidSplicePointDto = { sourceIdA: "src_c", timeA: 90, sourceIdB: "src_d", timeB: 88, matchedText: "", postSilenceSec: 0.2, speedRatioDelta: 0.30, audioCorr: 0.9, compatible: true };
    const clipHop2 = mkRelayClip(1);
    reconcileClipsAfterPostProcessing([clipHop2], relaySources4, new Map(), relayDiff(1), "local_rules", [sp1, sp2], relaySources4);
    // 第 2 棒 delta=0.30 才是最大倍速差（只看第 1 棒的 0.02 会误给 15 分）
    expect(clipHop2.directorQuality!.avSmoothness).toBe(10);
    expect(clipHop2.directorQuality!.notes.join("；")).toContain("30%");
    const clipFallback = mkRelayClip(2);
    reconcileClipsAfterPostProcessing([clipFallback], relaySources4, new Map(), relayDiff(2), "local_rules", [], relaySources4);
    // 无匹配 splicePoints → 保守回退 0.15（>0.14，按 +2 计），绝不当成 0 倍速差
    expect(clipFallback.directorQuality!.avSmoothness).toBe(10);
    expect(clipFallback.directorQuality!.notes.join("；")).toContain("15%");

    // ---- B) legacy 无 hookOrigin 的同源倒叙：区间启发式识别 + 重叠硬违规 ----
    const srcF = makeSource("src_f", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    expect(isFlashForwardHookSeg({ hookOrigin: undefined }, { sourceId: "src_f", trimStartSec: 100 }, [srcF])).toBe(true);
    expect(isFlashForwardHookSeg({ hookOrigin: undefined }, { sourceId: "src_f", trimStartSec: 0.5 }, [srcF])).toBe(false);
    expect(isFlashForwardHookSeg({ hookOrigin: "opening_pre_roll" }, { sourceId: "src_f", trimStartSec: 100 }, [srcF])).toBe(false);
    const legacyClip = makeClip({
      no: 1,
      hookSourceId: "src_f",
      bodySourceIds: ["src_f"],
      segments: [seg("hook", "src_f", 100, 110), seg("body", "src_f", 8, 109)],
      totalDurationSec: 101,
      endText: "你以为这就结束了吗",
    });
    const legacyValidation = validateMashupPlan([legacyClip], [srcF]);
    expect(legacyValidation.passed).toBe(false);
    expect(legacyValidation.violations.join("；")).toContain("同源倒叙前贴");
    expect(legacyValidation.violations.join("；")).toContain("区间重叠");
    // 结构不变量：midSpliceCount 与实际 body_splice 段数量必须一致
    const inconsistent = makeClip({
      no: 1,
      hookSourceId: "src_f",
      bodySourceIds: ["src_f"],
      segments: [seg("hook", "src_f", 0, 6), seg("body", "src_f", 8, 109)],
      midSpliceCount: 1,
    });
    const invValidation = validateMashupPlan([inconsistent], [srcF]);
    expect(invValidation.passed).toBe(false);
    expect(invValidation.violations.join("；")).toContain("结构不一致：midSpliceCount=1 与实际接力段数量 0 不符");

    // ---- C) updateMashupClip：Oracle 收紧尾静音后捕获 oracleDiffs 并二次同步时长/结尾/endingHook ----
    const dir = tempDir();
    const srcA = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 6, bodyStartSec: 8, bodyEndSec: 298, hookText: "遗嘱今天必须当众说清楚" });
    const clipEdit = makeClip({
      no: 1,
      hookSourceId: "src_a",
      bodySourceIds: ["src_a"],
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      hookText: "遗嘱今天必须当众说清楚",
      segments: [seg("hook", "src_a", 0, 6), seg("body", "src_a", 8, 98)],
      totalDurationSec: 96,
      endText: "旧结尾文本",
      audioCheckOk: true,
      audioCheckStatus: "pass",
      audioNote: "ok",
    });
    const session = makeSession([clipEdit], [srcA], dir);
    session.minDurationSec = 30;
    session.maxDurationSec = 260;
    session.analysisFingerprint = "mashup_dual_v23-i12";
    session.analysisSourceEpisodeMap = { src_a: 1 };
    saveMashupSession(session);
    const { saveCachedSubtitles, saveCachedAudioIndex } = await import("../src/main/duanju/analysis-cache");
    saveCachedSubtitles("mashup_dual_v23-i12", "whisper", [
      mkLine(1, 3.0, 5.6, "遗嘱今天必须当众说清楚"),
      mkLine(1, 96.0, 100.0, "真正的账还没算清楚呢！"),
    ]);
    saveCachedAudioIndex("mashup_v23-i12", [{ episodeNum: 1, noiseFloorDb: -34, runs: [{ episodeNum: 1, absStartSec: 96.0, absEndSec: 100.0, peakDb: -10 }] }]);

    await updateMashupClip({ sessionId: session.sessionId, clipNo: 1, customEndSec: 101 });
    const afterEdit = loadMashupSession(session.sessionId)!.clips[0];
    const editBody = afterEdit.segments.find((s) => s.role === "body")!;
    // 自定义尾 101 被 Oracle 收紧尾静音 1.0s → 100.28；二次同步后总时长/结尾身份/endingHook 与最终片段一致
    expect(editBody.trimEndSec).toBeCloseTo(100.28, 2);
    expect(afterEdit.totalDurationSec).toBeCloseTo(computeWallClockDurationSec(afterEdit.segments, afterEdit.dedupRecipe.speedRatio), 2);
    expect(afterEdit.totalDurationSec).toBeCloseTo(6 + (100.28 - 8), 2);
    expect(afterEdit.endText).toBe("真正的账还没算清楚呢！");
    expect(afterEdit.audioCheckOk).toBe(false);
    expect(afterEdit.audioCheckStatus).toBe("unverified");
    expect(afterEdit.endingHook).toBeDefined();
    expect(afterEdit.endingHook!.endLineText).toBe(afterEdit.endText);
    expect(afterEdit.endingHook!.score).toBeGreaterThan(0);
  });

  it("场景18（DS-C4）：Critic weak 经 Oracle 桥接重算仍被保留，并完整传递到 reconcile 后处理", async () => {
    const srcA = makeSource("src_a", 300, { hasDistinctHook: true, hookEndSec: 8, bodyStartSec: 8, bodyEndSec: 298, hookText: "遗嘱到底被谁拿走了？" });
    const subsA = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mkLine(1, 5.0, 7.5, "遗嘱到底被谁拿走了？"),
          mkLine(1, 8.2, 10.0, "遗嘱就在书房保险柜里，谁也别想抢走"),
          mkLine(1, 148.0, 150.0, "你以为这就结束了吗，真正的好戏才开始！"),
        ],
      ],
    ]);
    const clip = makeClip({
      no: 1,
      hookSourceId: "src_a",
      bodySourceIds: ["src_a"],
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      hookText: "遗嘱到底被谁拿走了？",
      segments: [seg("hook", "src_a", 0, 8), seg("body", "src_a", 8, 101)],
      totalDurationSec: 101,
      hookDurationSec: 8,
      endText: "你以为你赢定了吗？",
      directorQuality: {
        totalScore: 86, level: "high", hookIntegrity: 21, narrativeCoherence: 20,
        cliffhangerTension: 18, avSmoothness: 15, durationCompliance: 12, notes: [],
      },
    });
    const preLink = evaluateHookToBodyLink({
      hook: {
        id: "pre_v23_ds_c4",
        source: srcA,
        trimStart: 0,
        trimEnd: 8,
        category: "片头独立前贴",
        origin: "opening_pre_roll",
        isTruePreRoll: true,
        text: "遗嘱到底被谁拿走了？",
        score: 8.8,
        reason: "测试：独立前贴",
        isFlashForward: false,
      },
      body: srcA,
      arcStartSec: 8,
      subtitlesBySourceId: subsA,
      splicePoints: [],
      groupSources: [srcA],
    });
    expect(preLink.reject).toBe(false);
    clip.hookToBodyBridge = preLink.bridge;

    // 1) Critic 判 weak（同源连续前贴，基础桥接本来是 strong）
    applyCriticReviewsToClips({
      reviews: [{ clipNo: 1, hookBodyCoherence: "weak", hookBodyBridgeNote: "前贴与正片主题脱节，观众看不懂" }],
      clips: [clip],
      sources: [srcA],
      subtitlesBySourceId: subsA,
      hardMinSec: 30,
      softUpperSec: 200,
      diffs: [],
    });
    expect(clip.hookToBodyBridge!.coherenceLevel).toBe("weak");
    expect(clip.hookToBodyBridge!.coherenceScore).toBeLessThanOrEqual(45);
    expect(clip.hookToBodyBridge!.riskNote ?? "").toContain("AI 终审");
    expect(clip.directorQuality!.totalScore).toBeLessThanOrEqual(78);
    expect(clip.directorQuality!.level).not.toBe("high");

    // 2) Oracle 体检：Gate 3 尾静音 1.0s → 收紧到 100.28 产生真实 endAbsSec diff；桥接重算绝不能把 weak 洗白
    const diffs: CutMutationDiffDto[] = [];
    const audioBySourceId = new Map<string, EpisodeAudioIndex>([
      ["src_a", { episodeNum: 1, noiseFloorDb: -34, runs: [{ episodeNum: 1, absStartSec: 96.0, absEndSec: 100.0, peakDb: -10 }] }],
    ]);
    await auditAndRepairMashupClips({
      clips: [clip],
      sources: [srcA],
      splicePoints: [],
      subtitlesBySourceId: subsA,
      audioBySourceId,
      hardMinSec: 30,
      softUpperSec: 200,
      diffs,
      checkVisualTail: false,
    });
    const bodySeg = clip.segments.find((s) => s.role === "body")!;
    expect(bodySeg.trimEndSec).toBeCloseTo(100.28, 2);
    expect(diffs.some((d) => d.round === "oracle_repair" && d.field === "endAbsSec")).toBe(true);
    expect(clip.hookToBodyBridge!.coherenceLevel).toBe("weak");
    expect(clip.hookToBodyBridge!.coherenceScore).toBeLessThanOrEqual(45);
    expect(clip.hookToBodyBridge!.riskNote ?? "").toContain("AI 终审");
    expect(clip.hookToBodyBridge!.logicEvidence ?? "").toContain("AI 终审");
    expect(clip.directorQuality!.totalScore).toBeLessThanOrEqual(78);
    expect(clip.directorQuality!.level).not.toBe("high");

    // 3) 后处理 reconcile：桥接重算为 strong 同源连续，Critic weak 仍被完整承接
    reconcileClipsAfterPostProcessing([clip], [srcA], subsA, diffs, "local_rules", [], [srcA]);
    expect(clip.hookToBodyBridge!.relation).toBe("continuous_same_source");
    expect(clip.hookToBodyBridge!.coherenceLevel).toBe("weak");
    expect(clip.hookToBodyBridge!.coherenceScore).toBeLessThanOrEqual(45);
    expect(clip.hookToBodyBridge!.riskNote ?? "").toContain("AI 终审");
    expect(clip.hookToBodyBridge!.logicEvidence ?? "").toContain("AI 终审");
    expect(clip.directorQuality!.totalScore).toBeLessThanOrEqual(78);
    expect(clip.directorQuality!.level).not.toBe("high");
  });

  it("场景19（Important #1）：非连续锁号（锁定 no=2）保留原号且字节级冻结，未锁条填补最小空号、全批编号唯一", async () => {
    const sources = ["src_a", "src_b", "src_c"].map((id) => makeSource(id, 320, { bodyStartSec: 0, bodyEndSec: 318 }));
    const locked = makeClip({
      no: 2,
      locked: true,
      hookSourceId: "src_a",
      bodySourceIds: ["src_a"],
      hookOrigin: "source_opening_fallback",
      hookOriginLabel: "原片开场兜底（非独立前贴）",
      endText: "锁定独立结尾2",
      whyThisCombo: "锁定判词不可改",
      audioCheckOk: true,
      audioCheckStatus: "pass",
      audioNote: "ok",
      totalDurationSec: 105,
      hookDurationSec: 5,
      endThumbDataUrl: "LOCKED_THUMB_2",
      segments: [seg("hook", "src_a", 0, 5), seg("body", "src_a", 5, 110)],
      endingHook: evaluateEndingCliffhanger("锁定独立结尾2"),
      candidateEndings: [{ sourceId: "src_a", endSec: 110, text: "锁定独立结尾2", score: 8.8, reason: "锁定", resultingTotalSec: 105 }],
      relayHops: [],
      hookToBodyBridge: {
        relation: "continuous_same_source", label: "同源连续", hookTailText: "锁定前贴尾句", bodyLeadText: "锁定正片首句",
        detail: "锁定衔接描述", coherenceScore: 90, coherenceLevel: "strong", logicEvidence: "锁定证据",
      },
      directorQuality: {
        totalScore: 88, level: "high", hookIntegrity: 22, narrativeCoherence: 22,
        cliffhangerTension: 18, avSmoothness: 14, durationCompliance: 12, notes: ["锁定备注"],
      },
      health: { status: "pass", score: 100, checks: [], repairedCount: 0, blockedReasons: [], warnings: [], checkedAt: "2026-01-01T00:00:00.000Z" },
    });
    const snapshot = JSON.stringify(locked);
    const audioBySourceId = new Map<string, EpisodeAudioIndex>(sources.map((src, idx) => [src.id, {
      episodeNum: idx + 1, noiseFloorDb: -34,
      runs: [{ episodeNum: idx + 1, absStartSec: 4.8, absEndSec: 5.4, peakDb: -10 }],
    }]));
    const result = await planMashupClips({
      dramaTitle: "非连续锁号冻结回归", sources, splicePoints: [], outros: [], audioIndex: [], audioBySourceId,
      subtitlesBySourceId: new Map(), clipCount: 3, minDurationSec: 30, maxDurationSec: 280,
      depthMode: "hook_swap", orientationMode: "force_portrait", useAiRanking: false,
      enableTransitionWhoosh: false, checkVisualTail: false, lockedClips: [locked],
    });
    expect(result.clips).toHaveLength(3);
    const frozen = result.clips.find((c) => c.locked);
    expect(frozen).toBeDefined();
    expect(frozen!.no).toBe(2);
    expect(JSON.stringify(frozen)).toBe(snapshot);
    expect(result.clips.map((c) => c.no)).toEqual([1, 2, 3]);
    expect(new Set(result.clips.map((c) => c.no)).size).toBe(3);
    expect(result.clips.filter((c) => c.locked).map((c) => c.no)).toEqual([2]);
  });

  it("场景20（Important #2 / Minor #1）：Oracle altSp 换点 25s 下限（20s 拒绝 / 25s 边界放行）；AI 精选平淡收尾不再被 Math.max 抬分", async () => {
    const srcH = makeSource("src_h", 60, { hasDistinctHook: true, hookEndSec: 6, hookText: "遗嘱今天必须当众说清楚，谁也别想独吞" });
    const srcA = makeSource("src_a", 300, { bodyStartSec: 0, bodyEndSec: 298 });
    const srcB = makeSource("src_b", 260, { bodyStartSec: 0, bodyEndSec: 258 });
    const subs = new Map<string, SubtitleLine[]>([
      ["src_h", [mkLine(1, 0.3, 5.5, "遗嘱今天必须当众说清楚，谁也别想独吞")]],
      [
        "src_a",
        [
          mkLine(1, 16.0, 19.0, "你到底想干什么"),
          mkLine(1, 20.2, 22.0, "真相只有一个"),
          mkLine(1, 67.0, 69.5, "把东西还给我"),
          mkLine(1, 70.2, 72.5, "你逃不掉了"),
        ],
      ],
      [
        "src_b",
        [
          mkLine(2, 66.0, 69.0, "真相只有一个"),
          mkLine(2, 70.5, 72.5, "你逃不掉了"),
        ],
      ],
    ]);
    const mkRelayClip = (no: number) => makeClip({
      no,
      hookSourceId: "src_h",
      bodySourceIds: ["src_a", "src_b"],
      hookOrigin: "opening_pre_roll",
      hookOriginLabel: "片头独立前贴",
      hookText: "遗嘱今天必须当众说清楚，谁也别想独吞",
      segments: [seg("hook", "src_h", 0, 6), seg("body", "src_a", 0, 70), seg("body_splice", "src_b", 70, 150)],
      midSpliceCount: 1,
      totalDurationSec: 156,
      hookDurationSec: 6,
      endText: "旧结尾",
    });

    // --- A) altSp 落在 prev 段 15–24s（20s）：仅 25s 下限可拒， Oracle 必须移除换源改单源连续 ---
    const sp20: MashupMidSplicePointDto = { sourceIdA: "src_a", timeA: 20, sourceIdB: "src_b", timeB: 70, matchedText: "真相只有一个", postSilenceSec: 0.3, speedRatioDelta: 0.02, audioCorr: 0.9, compatible: true };
    // 证明 20s 换点本身剧情连续 + 时长合规：旧实现会误采纳
    expect(evaluateSpliceContinuity({ sourceAId: "src_a", cutA: 20, sourceBId: "src_b", cutB: 70, matchedText: "真相只有一个", subtitlesBySourceId: subs }).ok).toBe(true);
    expect(6 + 20 + (150 - 70)).toBeGreaterThanOrEqual(100 - 0.5);
    const clipFloor = mkRelayClip(1);
    const diffsFloor: CutMutationDiffDto[] = [];
    await auditAndRepairMashupClips({
      clips: [clipFloor],
      sources: [srcH, srcA, srcB],
      splicePoints: [sp20],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
      hardMinSec: 100,
      softUpperSec: 170,
      diffs: diffsFloor,
      checkVisualTail: false,
    });
    expect(clipFloor.segments.some((s) => s.role === "body_splice")).toBe(false);
    expect(clipFloor.midSpliceCount).toBe(0);
    expect(clipFloor.bodySourceIds).toEqual(["src_a"]);
    const floorBody = clipFloor.segments.find((s) => s.role === "body")!;
    expect(floorBody.trimStartSec).toBe(0);
    expect(floorBody.trimEndSec).toBeCloseTo(150, 2);
    expect(floorBody.trimEndSec - floorBody.trimStartSec).toBeGreaterThanOrEqual(25);
    expect(clipFloor.totalDurationSec).toBeCloseTo(156, 2);
    const floorDiff = diffsFloor.find((d) => d.field === "midSplice");
    expect(floorDiff).toBeDefined();
    expect(floorDiff!.afterValue).toContain("单源连续");
    expect(floorDiff!.afterValue).not.toContain("@20.00s");
    expect(clipFloor.audioCheckOk).toBe(false);
    expect(clipFloor.audioCheckStatus).toBe("unverified");

    // --- B) altSp 恰好 25s：边界必须放行，两段各 >= 25s ---
    const sp25: MashupMidSplicePointDto = { sourceIdA: "src_a", timeA: 25, sourceIdB: "src_b", timeB: 70, matchedText: "真相只有一个", postSilenceSec: 0.3, speedRatioDelta: 0.02, audioCorr: 0.9, compatible: true };
    const clipEdge = mkRelayClip(2);
    const diffsEdge: CutMutationDiffDto[] = [];
    await auditAndRepairMashupClips({
      clips: [clipEdge],
      sources: [srcH, srcA, srcB],
      splicePoints: [sp25],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
      hardMinSec: 100,
      softUpperSec: 170,
      diffs: diffsEdge,
      checkVisualTail: false,
    });
    const edgeBody = clipEdge.segments.find((s) => s.role === "body")!;
    const edgeSplice = clipEdge.segments.find((s) => s.role === "body_splice")!;
    expect(edgeSplice).toBeDefined();
    expect(edgeBody.trimEndSec).toBeCloseTo(25, 2);
    expect(edgeBody.trimEndSec - edgeBody.trimStartSec).toBeGreaterThanOrEqual(25);
    expect(edgeSplice.trimStartSec).toBeCloseTo(70, 2);
    expect(edgeSplice.trimEndSec - edgeSplice.trimStartSec).toBeGreaterThanOrEqual(25);
    expect(clipEdge.midSpliceCount).toBe(1);
    expect(clipEdge.totalDurationSec).toBeCloseTo(111, 2);
    const edgeDiff = diffsEdge.find((d) => d.field === "midSplice");
    expect(edgeDiff).toBeDefined();
    expect(edgeDiff!.afterValue).toContain("src_a@25.00s→src_b@70.00s");

    // --- C) Minor #1：AI 精选结尾被 evaluateEndingCliffhanger 判 weak 时，pool score 回落到 aiHook.score（不再 8.6） ---
    const aiText = "好的，我知道了，谢谢你";
    const directHook = evaluateEndingCliffhanger(aiText);
    expect(directHook.strength).toBe("weak");
    expect(directHook.score).toBeLessThanOrEqual(5.4);
    const flatSrc = makeSource("src_flat", 100, { bodyStartSec: 0, bodyEndSec: 100 });
    const pool = buildEndingPoolBySource({
      activeSources: [flatSrc],
      screenwriter: {
        cliffhangerEndings: [{ sourceId: "src_flat", endSec: 100, quote: aiText, score: 8.6, reason: "AI 精选平淡句" }],
      },
      subtitlesBySourceId: new Map<string, SubtitleLine[]>([
        ["src_flat", [mkLine(1, 30.0, 32.0, "原来是这样"), mkLine(1, 90.0, 92.0, aiText)]],
      ]),
      audioBySourceId: new Map(),
    });
    const pickedFlat = pool.endingsBySource.get("src_flat")?.find((e) => e.aiPicked);
    expect(pickedFlat).toBeDefined();
    expect(pickedFlat!.strength).toBe("weak");
    expect(pickedFlat!.score).toBeLessThanOrEqual(5.4);
    expect(pickedFlat!.score).toBeLessThanOrEqual(directHook.score + 1e-6);
  });
});
