import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MashupMidSplicePointDto, MashupSourceItemDto } from "../src/shared/duanju-ipc";
import { extractFirstJsonObject, setAiGatewayTestTransport } from "../src/main/duanju/ai-gateway";
import { saveAiRouting, upsertAiProvider } from "../src/main/duanju/ai-provider-registry";
import {
  buildVerifiedSplicePoints,
  fuseWhisperAndOcrLines,
  guessDramaTitleFromFolder,
} from "../src/main/duanju/mashup-analyzer";
import { writeMashupMultiTimelineJianyingDraft } from "../src/main/duanju/jianying-direct-writer";
import {
  clampMashupGainDb,
  clampMashupZoomRatio,
  gainDbToLinearVolume,
  MASHUP_POLICY,
} from "../src/main/duanju/mashup-policy";
import {
  buildDedupRecipe,
  computeGainDbForSource,
  computeWallClockDurationSec,
  pickBestOutroForOrientation,
  planMashupClips,
  sanitizeClipJoinSeams,
  validateMashupPlan,
} from "../src/main/duanju/mashup-planner";
import { batchExportCompletedSessions } from "../src/main/duanju/mashup-series";
import {
  buildH264VideoEncodeArgs,
  detectHardwareH264Encoder,
} from "../src/main/media/ffmpeg";
import type { SubtitleLine } from "../src/main/duanju/subtitle-extractor";
import { closeAppStore, setStoreDataDirForTests } from "../src/main/storage/app-store";

function makeFakeSource(overrides: Partial<MashupSourceItemDto> & { id: string; durationSec: number }): MashupSourceItemDto {
  return {
    fileName: `${overrides.id}.mp4`,
    filePath: `/nonexistent/${overrides.id}.mp4`,
    fileSizeBytes: 10_000_000,
    width: 1080,
    height: 1920,
    fps: 30,
    bitrateKbps: 2600,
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
    ctaTrimStartSec: overrides.durationSec,
    ctaDetected: false,
    ctaText: "",
    bodyStartSec: 0,
    bodyEndSec: overrides.durationSec,
    usableBodySec: overrides.durationSec,
    isLongCompilation: overrides.durationSec >= 300,
    relativeSpeedRatio: 1.0,
    ...overrides,
  };
}

describe("v0.7 AI Director Mashup & Hard Duration Envelope", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "muxi-v07-test-"));
    closeAppStore();
    setStoreDataDirForTests(tmpDir);
  });

  afterEach(() => {
    setAiGatewayTestTransport(null, null);
    closeAppStore();
    setStoreDataDirForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("strips <think> blocks with embedded braces and unclosed trailing <think> before parsing final JSON", () => {
    const raw = `<think>Let me consider {"draft": "wrong"} and maybe {another}...</think>\n\`\`\`json\n{"logline": "16亿遗产反杀", "score": 9.5}\n\`\`\``;
    const parsed = extractFirstJsonObject<{ logline: string; score: number }>(raw);
    expect(parsed.logline).toBe("16亿遗产反杀");
    expect(parsed.score).toBe(9.5);

    const truncated = `{"logline": "截断思考兜底", "score": 8.8}\n<think>still reasoning without closing tag...`;
    const parsed2 = extractFirstJsonObject<{ logline: string; score: number }>(truncated);
    expect(parsed2.logline).toBe("截断思考兜底");
  });

  it("enforces 1%–3% zoom cap, 1–2dB max audio attenuation, zero-repeat seam dedup, and portrait/landscape outro auto-matching", () => {
    // 1. Zoom strictly capped within [1.01, 1.03]
    for (let i = 1; i <= 15; i++) {
      const r = buildDedupRecipe(i, "deep_remix", true);
      expect(r.zoomRatio).toBeGreaterThanOrEqual(1.01);
      expect(r.zoomRatio).toBeLessThanOrEqual(1.03);
      expect(r.horizontalFlip).toBe(false);
    }

    // 2. Audio gain reduction strictly clamped to [-2.0, 0] dB even for very loud Douyin sources (-6 LUFS)
    expect(computeGainDbForSource(-6.0)).toBe(-2.0);
    expect(computeGainDbForSource(-11.5)).toBe(-1.5);
    expect(computeGainDbForSource(-13.0)).toBe(0);
    expect(computeGainDbForSource(-16.0)).toBe(3.0);

    // 3. Zero-repeat join seam guard prevents speaking a sentence twice across hook -> body & mid-splice joins
    const mockClip: import("../src/shared/duanju-ipc").MashupClipDto = {
      no: 1,
      title: "防重句测试",
      orientation: "portrait",
      targetWidth: 1080,
      targetHeight: 1920,
      segments: [
        {
          role: "hook",
          sourceId: "src_a",
          filePath: "/a.mp4",
          fileName: "a.mp4",
          trimStartSec: 0,
          trimEndSec: 8.0,
          durationSec: 8.0,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_b",
          filePath: "/b.mp4",
          fileName: "b.mp4",
          trimStartSec: 5.0,
          trimEndSec: 150.0,
          durationSec: 145.0,
          sourceWidth: 1080,
          sourceHeight: 1920,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_a",
      bodySourceIds: ["src_b"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 153.0,
      hookDurationSec: 8.0,
      midSpliceCount: 0,
      dedupRecipe: buildDedupRecipe(1, "hook_swap", false),
      originality: { totalScore: 90, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "",
      hookText: "",
      endText: "",
      aiScore: 9.0,
    };
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          { episodeNum: 1, localStartSec: 5.2, localEndSec: 7.9, absStartSec: 5.2, absEndSec: 7.9, text: "你要离婚没问题，家产全都给你" },
        ],
      ],
      [
        "src_b",
        [
          { episodeNum: 2, localStartSec: 5.1, localEndSec: 7.6, absStartSec: 5.1, absEndSec: 7.6, text: "你要离婚没问题，家产全都给你" },
          { episodeNum: 2, localStartSec: 8.1, localEndSec: 10.5, absStartSec: 8.1, absEndSec: 10.5, text: "反正姑婆留给我十六亿遗产" },
        ],
      ],
    ]);
    const audioBySrc = new Map<string, import("../src/main/duanju/audio-envelope").EpisodeAudioIndex>([
      [
        "src_b",
        {
          episodeNum: 2,
          noiseFloorDb: -34,
          runs: [
            { episodeNum: 2, absStartSec: 5.1, absEndSec: 7.6, peakDb: -12 },
            { episodeNum: 2, absStartSec: 8.1, absEndSec: 10.5, peakDb: -12 },
          ],
        },
      ],
    ]);
    const diffs: import("../src/shared/duanju-ipc").CutMutationDiffDto[] = [];
    sanitizeClipJoinSeams({ clips: [mockClip], subtitlesBySourceId: subs, audioBySourceId: audioBySrc, diffs });
    expect(mockClip.segments[1].trimStartSec).toBeGreaterThanOrEqual(7.9);
    expect(mockClip.segments[1].trimStartSec).toBeLessThanOrEqual(8.15);
    expect(diffs.some((d) => d.round === "seam_dedup")).toBe(true);

    // 4. Portrait / Landscape outro auto-selection
    const outros: import("../src/shared/duanju-ipc").OutroItemDto[] = [
      { id: "t1", fileName: "竖屏片尾.mp4", filePath: "/p.mp4", durationSec: 3.2, width: 1080, height: 1920 },
      { id: "t2", fileName: "横屏片尾.mp4", filePath: "/l.mp4", durationSec: 3.5, width: 1920, height: 1080 },
    ];
    expect(pickBestOutroForOrientation(outros, "portrait", 0, "auto")?.id).toBe("t1");
    expect(pickBestOutroForOrientation(outros, "landscape", 0, "auto")?.id).toBe("t2");
    expect(pickBestOutroForOrientation(outros, "portrait", 0, "force_landscape")?.id).toBe("t2");
    expect(pickBestOutroForOrientation([], "portrait", 0, "auto")).toBeNull();
  });

  it("fuses Whisper timestamps with clean OCR proper nouns while rejecting garbled OCR", () => {
    const whisper: SubtitleLine[] = [
      { episodeNum: 1, localStartSec: 0.0, localEndSec: 2.1, absStartSec: 0.0, absEndSec: 2.1, text: "你要离婚加强我不要了" },
      { episodeNum: 1, localStartSec: 2.2, localEndSec: 4.5, absStartSec: 2.2, absEndSec: 4.5, text: "留给我十六亿一产" },
    ];
    const ocr: SubtitleLine[] = [
      // Garbled OCR should be rejected so Whisper stays intact
      { episodeNum: 1, localStartSec: 0.2, localEndSec: 2.0, absStartSec: 0.2, absEndSec: 2.0, text: "你要离婚 氵殳钅昔 隊产个要了" },
      // Clean OCR corrects homophone 一产 -> 遗产
      { episodeNum: 1, localStartSec: 2.3, localEndSec: 4.4, absStartSec: 2.3, absEndSec: 4.4, text: "留给我十六亿遗产" },
      // Silent comic card rescued at t=6.5s
      { episodeNum: 1, localStartSec: 6.5, localEndSec: 8.2, absStartSec: 6.5, absEndSec: 8.2, text: "明天律师打电话记得接" },
    ];
    const fused = fuseWhisperAndOcrLines(whisper, ocr);
    expect(fused.length).toBe(3);
    expect(fused[0].text).toBe("你要离婚加强我不要了");
    expect(fused[1].text).toBe("留给我十六亿遗产");
    expect(fused[2].text).toBe("明天律师打电话记得接");
  });

  it("enforces hard floor >= 120s and allows soft upper overrun (+20s), using AI Screenwriter + Relay Extension + Critic repair", async () => {
    upsertAiProvider({
      id: "mock_director",
      name: "MockDirector",
      baseUrl: "https://mock.local/v1",
      keys: [{ label: "k1", apiKey: "sk-mock-v07-key-12345678", enabled: true }],
      models: [{ id: "director-pro", enabled: true, supportsVision: false, supportsReasoning: true }],
    });
    saveAiRouting({
      primaryText: "mock_director::director-pro",
      primaryVision: null,
      fallbackChain: [],
    });

    let callIdx = 0;
    setAiGatewayTestTransport(async () => {
      callIdx++;
      if (callIdx === 1) {
        // Screenwriter response
        const payload = {
          logline: "继承16亿遗产当天丈夫提离婚，女主淡定反杀",
          mainPlot: "苏女士继承姑婆16亿遗产，回家撞见丈夫周铭出轨提离婚，步步反击。",
          characterConflicts: ["女主隐忍继承16亿 vs 渣男婚内出轨抢房"],
          storyEntryGroups: [
            { label: "旁白开场组", sourceIds: ["src_short_hd", "src_long"], description: "从律师通知继承遗产切入" },
          ],
          sourceHooks: [
            { sourceId: "src_hook_a", hasDistinctHook: true, hookStartSec: 0, hookEndSec: 8.5, hookCategory: "遗产暴击", score: 9.5, quote: "丫头16亿遗产已经转给你，明天律师打电话记得接", reason: "开局直接抛16亿悬念", bestEntryGroup: "旁白开场组" },
            { sourceId: "src_hook_b", hasDistinctHook: true, hookStartSec: 0, hookEndSec: 6.5, hookCategory: "离婚反杀", score: 9.3, quote: "你要离婚？没问题家产都给你，反正我有十六亿", reason: "强爽感反杀钩子", bestEntryGroup: "旁白开场组" },
          ],
          flashForwardHooks: [
            { sourceId: "src_long", trimStartSec: 260, trimEndSec: 267.5, category: "律师现身打脸", score: 9.1, quote: "周先生，这栋楼连同十六亿资产全在苏女士名下", reason: "中后段高能揭底不剧透结局" },
          ],
          cliffhangerEndings: [
            { sourceId: "src_long", endSec: 155, score: 9.2, quote: "我爱上别人了，咱们离婚吧", reason: "首次婚变炸弹" },
            { sourceId: "src_long", endSec: 198, score: 9.4, quote: "好啊，好戏才刚刚开始", reason: "女主黑化反击悬念" },
            { sourceId: "src_long", endSec: 235, score: 9.5, quote: "看来周铭婚内出轨也不是一两天了", reason: "实锤证据留白" },
            { sourceId: "src_long", endSec: 320, score: 9.6, quote: "你签完字可别跪下来求我", reason: "高潮断崖" },
          ],
          strategySummary: "用三条高能前贴配高清主源与长合集顺延续长，全部停在独立反转悬念点。",
        };
        return new Response(
          JSON.stringify({ choices: [{ message: { content: `<think>analyzing {meta}</think>\n${JSON.stringify(payload)}` } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      // Critic response: repair clip 1 to candidate ending idx 1 if available
      const criticPayload = {
        clipReviews: [
          { clipNo: 1, title: "十六亿遗产反杀渣男", whyThisCombo: "离婚反杀前贴无缝接主线，停在核心反转处", rejectedCompare: [{ label: "旧弱尾", whyWeaker: "情绪张力不足" }], issueSeverity: "repair_ending", preferredEndingIdx: 1, criticNote: "替换到更强悬念断崖" },
          { clipNo: 2, title: "姑婆百亿遗嘱来电", whyThisCombo: "电话前贴因果呼应主线", issueSeverity: "none", criticNote: "节奏紧凑过审" },
          { clipNo: 3, title: "律师空降当场打脸", whyThisCombo: "中后段倒叙前置拉满好奇", issueSeverity: "none", criticNote: "悬念收尾利落" },
        ],
      };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(criticPayload) } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }, 1);

    // Note: src_short_hd is only 95s (shorter than 120s hard floor!), so it MUST relay into src_long (420s)!
    const sources: MashupSourceItemDto[] = [
      makeFakeSource({ id: "src_hook_a", durationSec: 96, width: 720, height: 1280, qualityScore: 76, qualityTier: "high", hookEndSec: 4.0, hasDistinctHook: true, bodyStartSec: 4.0, usableBodySec: 92 }),
      makeFakeSource({ id: "src_hook_b", durationSec: 140, width: 720, height: 1280, qualityScore: 80, qualityTier: "high", hookEndSec: 6.5, hasDistinctHook: true, bodyStartSec: 6.5, usableBodySec: 133.5 }),
      makeFakeSource({ id: "src_short_hd", durationSec: 95, width: 1080, height: 1920, qualityScore: 100, qualityTier: "high" }),
      makeFakeSource({ id: "src_long", durationSec: 420, width: 720, height: 1280, qualityScore: 82, qualityTier: "high", isLongCompilation: true }),
    ];

    const splicePoints: MashupMidSplicePointDto[] = [
      {
        sourceIdA: "src_short_hd",
        timeA: 78,
        sourceIdB: "src_long",
        timeB: 80,
        matchedText: "我妈提过几次这位姑婆",
        postSilenceSec: 0.45,
        speedRatioDelta: 0.03,
        nearSceneCut: true,
        compatible: true,
      },
    ];

    const subs = new Map<string, SubtitleLine[]>([
      ["src_hook_a", [{ episodeNum: 1, localStartSec: 1, localEndSec: 8, absStartSec: 1, absEndSec: 8, text: "丫头16亿遗产已经转给你明天律师打电话记得接" }]],
      ["src_hook_b", [{ episodeNum: 2, localStartSec: 0, localEndSec: 6, absStartSec: 0, absEndSec: 6, text: "你要离婚没问题反正我有十六亿" }]],
      ["src_short_hd", [{ episodeNum: 3, localStartSec: 2, localEndSec: 12, absStartSec: 2, absEndSec: 12, text: "律师通知我远房姑母去世留给我遗产" }]],
      [
        "src_long",
        [
          { episodeNum: 4, localStartSec: 2, localEndSec: 12, absStartSec: 2, absEndSec: 12, text: "律师通知我远房姑母去世留给我遗产" },
          { episodeNum: 4, localStartSec: 150, localEndSec: 155, absStartSec: 150, absEndSec: 155, text: "我爱上别人了咱们离婚吧" },
          { episodeNum: 4, localStartSec: 194, localEndSec: 198, absStartSec: 194, absEndSec: 198, text: "好啊好戏才刚刚开始" },
          { episodeNum: 4, localStartSec: 230, localEndSec: 235, absStartSec: 230, absEndSec: 235, text: "看来周铭婚内出轨也不是一两天了" },
        ],
      ],
    ]);

    const res = await planMashupClips({
      dramaTitle: "最爱我的人只见过一面",
      sources,
      splicePoints,
      outros: [],
      audioIndex: [],
      subtitlesBySourceId: subs,
      clipCount: 3,
      minDurationSec: 120,
      maxDurationSec: 240,
      softMaxOverrunSec: 20,
      durationMode: "strict_range",
      depthMode: "deep_remix",
      orientationMode: "auto_group",
      aiQualityMode: "director_deep",
      splicePolicy: "smart_compatible",
      useAiRanking: true,
      enableTransitionWhoosh: true,
    });

    expect(res.plannerUsed).toBe("cloud_ai");
    expect(res.aiDegradedReason).toBeNull();
    expect(res.directorReport?.logline).toContain("16亿遗产");
    // AI Screenwriter restored src_hook_a's full 8.5s hook instead of broken 4.0s!
    expect(sources[0].hookEndSec).toBeCloseTo(8.5, 1);
    expect(res.clips.length).toBe(3);
    expect(res.validation.durationViolations).toBe(0);
    expect(res.validation.uniqueEndings).toBe(3);
    for (const c of res.clips) {
      expect(c.totalDurationSec).toBeGreaterThanOrEqual(119.5);
      expect(c.totalDurationSec).toBeLessThanOrEqual(260.5);
      expect(c.totalDurationSec).toBeCloseTo(computeWallClockDurationSec(c.segments, c.dedupRecipe.speedRatio), 2);
    }
  });

  it("never swallows AI errors silently: surfaces aiDegradedReason and marks local_fallback when AI fails", async () => {
    upsertAiProvider({
      id: "broken_prov",
      name: "BrokenRelay",
      baseUrl: "https://broken.local/v1",
      keys: [{ label: "k1", apiKey: "sk-broken-key-12345678", enabled: true }],
      models: [{ id: "bad-model", enabled: true, supportsVision: false, supportsReasoning: false }],
    });
    saveAiRouting({ primaryText: "broken_prov::bad-model", primaryVision: null, fallbackChain: [] });
    setAiGatewayTestTransport(async () => new Response("upstream down", { status: 502 }), 1);

    const sources = [
      makeFakeSource({ id: "src_1", durationSec: 210, hookEndSec: 6, hasDistinctHook: true, bodyStartSec: 6, usableBodySec: 204 }),
      makeFakeSource({ id: "src_2", durationSec: 250 }),
    ];
    const res = await planMashupClips({
      dramaTitle: "测试降级",
      sources,
      splicePoints: [],
      outros: [],
      audioIndex: [],
      subtitlesBySourceId: new Map(),
      clipCount: 2,
      minDurationSec: 120,
      maxDurationSec: 220,
      softMaxOverrunSec: 20,
      depthMode: "deep_remix",
      orientationMode: "auto_group",
      aiQualityMode: "director_deep",
      useAiRanking: true,
      enableTransitionWhoosh: false,
    });

    expect(res.plannerUsed).toBe("local_rules");
    expect(res.aiDegradedReason).toContain("502");
    expect(res.warnings.some((w) => w.includes("502"))).toBe(true);
    expect(res.clips.every((c) => c.origin === "local_fallback")).toBe(true);

    // Also verify validateMashupPlan catches a <120s hard floor violation!
    const fakeTooShort = { ...res.clips[0], totalDurationSec: 95 };
    const v = validateMashupPlan([fakeTooShort], sources, {
      minDurationSec: 120,
      maxDurationSec: 220,
      softMaxOverrunSec: 20,
    });
    expect(v.passed).toBe(false);
    expect(v.durationViolations).toBe(1);
  });

  it("builds valid GPU/CPU H.264 encode args, detects encoder cleanly, and generates batch export summary reports", async () => {
    expect(buildH264VideoEncodeArgs("h264_nvenc", "mashup")).toContain("h264_nvenc");
    expect(buildH264VideoEncodeArgs("h264_qsv", "mashup")).toContain("h264_qsv");
    expect(buildH264VideoEncodeArgs("h264_amf", "mashup")).toContain("h264_amf");
    expect(buildH264VideoEncodeArgs("libx264", "series")).toContain("-crf");

    const cpuOnly = await detectHardwareH264Encoder(false);
    expect(cpuOnly.encoder).toBe("libx264");

    const detected = await detectHardwareH264Encoder(true);
    expect(["h264_nvenc", "h264_qsv", "h264_amf", "libx264"]).toContain(detected.encoder);

    const outRoot = path.join(tmpDir, "batch-out");
    const batchRes = await batchExportCompletedSessions({
      items: [
        { sessionId: "nonexistent_mashup", workflowKind: "mashup" },
        { sessionId: "nonexistent_series", workflowKind: "series" },
      ],
      target: "mp4",
      outputDir: outRoot,
      includeAuditBundle: false,
    });
    expect(batchRes.totalCount).toBe(2);
    expect(batchRes.successCount).toBe(0);
    expect(batchRes.failedCount).toBe(2);
    expect(fs.existsSync(batchRes.summaryReportPath)).toBe(true);
    const md = fs.readFileSync(batchRes.summaryReportPath, "utf8");
    expect(md).toContain("MUXI 批量交付总汇总表");
    expect(md).toContain("nonexistent_mashup");
  });

  it("enforces single-source-of-truth MashupPolicy boundaries across zoom, dB gain, and linear volume", () => {
    expect(MASHUP_POLICY.MAX_DEDUP_ZOOM).toBe(1.03);
    expect(MASHUP_POLICY.MAX_AUDIO_ATTENUATION_DB).toBe(-2.0);
    expect(clampMashupZoomRatio(1.08, false)).toBe(1.03);
    expect(clampMashupZoomRatio(1.02, true)).toBe(1.0);
    expect(clampMashupGainDb(-7.5)).toBe(-2.0);
    expect(clampMashupGainDb(9.0)).toBe(4.0);
    expect(gainDbToLinearVolume(-6.0)).toBeGreaterThanOrEqual(0.79);
    expect(gainDbToLinearVolume(-6.0)).toBeLessThanOrEqual(0.8);

    // Regression: numeric folder "8" extracts real title from leading "(疏影钦安行)..." filename!
    expect(
      guessDramaTitleFromFolder("d:\\抖音素材下载\\8", [
        "(疏影钦安行)熬夜追完！这部短剧太绝了.mp4",
        "发现更多精彩视频 - 抖音搜索 (13).mp4",
      ]),
    ).toBe("疏影钦安行");
  });

  it("buildVerifiedSplicePoints rejects >4.8s merged Whisper lines and RANSAC outlier phrase matches", () => {
    const srcA = makeFakeSource({ id: "src_a", durationSec: 200 });
    const srcB = makeFakeSource({ id: "src_b", durationSec: 200 });

    const mk = (ep: number, s: number, e: number, text: string): SubtitleLine => ({
      episodeNum: ep,
      localStartSec: s,
      localEndSec: e,
      absStartSec: s,
      absEndSec: e,
      text,
    });

    // True mapping: tB = tA - 5.0
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mk(1, 22.0, 24.0, "晚九点准时收手机规矩真严"),
          mk(1, 24.5, 26.5, "这二十条家规我必须亲自核验"),
          // Repeated-phrase outlier trap at 42s in A matching 128s in B (+86s jump!)
          mk(1, 40.5, 42.2, "电梯旁边那个柜子不能乱放"),
          mk(1, 58.0, 60.0, "刘家答应给两套全款江景房"),
          mk(1, 60.6, 62.4, "这亲事原本是挑给雪彤的呀"),
          // Corrupted 17s merged Whisper line trap (68 -> 85s)
          mk(1, 68.0, 85.0, "前三十八个全被挑哭了"),
          mk(1, 98.0, 100.0, "在外面装三年正常人太累了"),
          mk(1, 100.6, 102.5, "白天都不敢碰安抚毯子"),
          mk(1, 138.0, 140.0, "要是刘家规矩这么严我才不去"),
          mk(1, 140.6, 142.5, "大宅里会不会准我摆吸管杯"),
        ],
      ],
      [
        "src_b",
        [
          mk(2, 17.0, 19.0, "晚九点准时收手机规矩真严"),
          mk(2, 19.5, 21.5, "这二十条家规我必须亲自核验"),
          mk(2, 53.0, 55.0, "刘家答应给两套全款江景房"),
          mk(2, 55.6, 57.4, "这亲事原本是挑给雪彤的呀"),
          mk(2, 63.0, 64.5, "前三十八个全被挑哭了"),
          mk(2, 93.0, 95.0, "在外面装三年正常人太累了"),
          mk(2, 95.6, 97.5, "白天都不敢碰安抚毯子"),
          // Outlier repeated phrase far away at 128s
          mk(2, 126.5, 128.2, "电梯旁边那个柜子不能乱放"),
          mk(2, 133.0, 135.0, "要是刘家规矩这么严我才不去"),
          mk(2, 135.6, 137.5, "大宅里会不会准我摆吸管杯"),
        ],
      ],
    ]);

    const { splicePoints } = buildVerifiedSplicePoints({
      activeSources: [srcA, srcB],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
    });

    expect(splicePoints.length).toBeGreaterThanOrEqual(3);
    for (const sp of splicePoints) {
      expect(sp.compatible).toBe(true);
      expect(sp.matchedText).not.toContain("电梯旁边");
      expect(sp.matchedText).not.toContain("三十八个");
      expect(Math.abs(sp.timeB - sp.timeA - -5.0)).toBeLessThanOrEqual(1.0);
    }
  });

  it("buildVerifiedSplicePoints aligns 0.92x audio to ±0.25s via 10Hz cross-correlation and rejects mismatched audio", () => {
    const srcA = makeFakeSource({ id: "src_a", durationSec: 200 });
    const srcB = makeFakeSource({ id: "src_b", durationSec: 220 });
    const srcC = makeFakeSource({ id: "src_c", durationSec: 200 });

    // Rich deterministic 10Hz speech-like RMS envelope for A
    const lenA = 2000;
    const vecA = new Float32Array(lenA);
    for (let k = 0; k < lenA; k++) {
      const t = k / 10;
      const burst = Math.sin(t * 1.37) * Math.cos(t * 0.43) + 0.6 * Math.sin(t * 2.91 + 0.7) + 0.4 * Math.sin(t * 0.19);
      vecA[k] = Math.max(0.002, 0.08 + 0.075 * Math.tanh(burst * 2.2));
    }

    // B plays at slope dA/dB = 0.92 with offset: tB = tA / 0.92 - 10  => tA = (tB + 10) * 0.92
    const slope = 0.92;
    const lenB = 2200;
    const vecB = new Float32Array(lenB);
    for (let k = 0; k < lenB; k++) {
      const posA = (k + 100) * slope;
      const lo = Math.floor(posA);
      const frac = posA - lo;
      vecB[k] = lo >= 0 && lo + 1 < lenA ? vecA[lo] * (1 - frac) + vecA[lo + 1] * frac : 0.005;
    }

    // C has completely unrelated audio envelope
    const vecC = new Float32Array(lenA);
    for (let k = 0; k < lenA; k++) {
      const t = k / 10;
      vecC[k] = Math.max(0.002, 0.08 + 0.07 * Math.sin(t * 3.73 + 2.1) * Math.cos(t * 1.13));
    }

    const mk = (ep: number, s: number, e: number, text: string): SubtitleLine => ({
      episodeNum: ep,
      localStartSec: s,
      localEndSec: e,
      absStartSec: s,
      absEndSec: e,
      text,
    });
    const mapB = (tA: number) => Math.round((tA / slope - 10) * 100) / 100;

    // Intentionally drift the subtitle at tA=80s by +2.5s in B!
    const subs = new Map<string, SubtitleLine[]>([
      [
        "src_a",
        [
          mk(1, 33.0, 35.0, "晚九点准时收手机规矩真严"),
          mk(1, 78.0, 80.0, "小静你真的打算替姐姐去相亲吗"),
          mk(1, 128.0, 130.0, "要是刘家规矩这么严我绝不答应"),
        ],
      ],
      [
        "src_b",
        [
          mk(2, mapB(33.0), mapB(35.0), "晚九点准时收手机规矩真严"),
          // Drifted +2.5s late in B!
          mk(2, mapB(78.0) + 2.5, mapB(80.0) + 2.5, "小静你真的打算替姐姐去相亲吗"),
          mk(2, mapB(128.0), mapB(130.0), "要是刘家规矩这么严我绝不答应"),
        ],
      ],
      [
        "src_c",
        [
          mk(3, 33.0, 35.0, "晚九点准时收手机规矩真严"),
          mk(3, 78.0, 80.0, "小静你真的打算替姐姐去相亲吗"),
          mk(3, 128.0, 130.0, "要是刘家规矩这么严我绝不答应"),
        ],
      ],
    ]);

    const { splicePoints } = buildVerifiedSplicePoints({
      activeSources: [srcA, srcB, srcC],
      subtitlesBySourceId: subs,
      audioBySourceId: new Map(),
      energyVecsBySourceId: new Map([
        ["src_a", vecA],
        ["src_b", vecB],
        ["src_c", vecC],
      ]),
    });

    const abAt80 = splicePoints.find(
      (sp) => sp.sourceIdA === "src_a" && sp.sourceIdB === "src_b" && Math.abs(sp.timeA - 80) <= 1.0,
    );
    expect(abAt80).toBeDefined();
    expect(abAt80!.compatible).toBe(true);
    expect(abAt80!.audioCorr).toBeGreaterThanOrEqual(0.85);
    const expectedB = abAt80!.timeA / slope - 10;
    expect(Math.abs(abAt80!.timeB - expectedB)).toBeLessThanOrEqual(0.25);

    const acSplices = splicePoints.filter((sp) => sp.sourceIdA === "src_a" && sp.sourceIdB === "src_c");
    expect(acSplices.length).toBeGreaterThan(0);
    for (const sp of acSplices) {
      expect(sp.compatible).toBe(false);
      expect(sp.audioCorr ?? 0).toBeLessThan(0.62);
      expect(sp.incompatReason).toContain("音轨波形不连续");
    }
  });

  it("planMashupClips never uses compatible=false splices even when extendsStory is true, and sanitizeClipJoinSeams protects body_splice", async () => {
    const srcShort = makeFakeSource({ id: "src_short", durationSec: 95, qualityScore: 100 });
    const srcLong = makeFakeSource({ id: "src_long", durationSec: 280, qualityScore: 88 });
    const badSplice: MashupMidSplicePointDto = {
      sourceIdA: "src_short",
      timeA: 72,
      sourceIdB: "src_long",
      timeB: 75,
      matchedText: "音轨不连续测试",
      postSilenceSec: 0.4,
      speedRatioDelta: 0.02,
      audioCorr: 0.31,
      compatible: false,
      incompatReason: "音轨波形不连续 (r=0.31<0.62)",
    };

    for (const splicePolicy of ["smart_compatible", "relay_extend_only"] as const) {
      const res = await planMashupClips({
        dramaTitle: "禁止不兼容换源测试",
        sources: [srcShort, srcLong],
        splicePoints: [badSplice],
        outros: [],
        audioIndex: [],
        subtitlesBySourceId: new Map(),
        clipCount: 2,
        minDurationSec: 120,
        maxDurationSec: 240,
        softMaxOverrunSec: 20,
        depthMode: "deep_remix",
        orientationMode: "auto_group",
        splicePolicy,
        useAiRanking: false,
        enableTransitionWhoosh: false,
      });
      for (const clip of res.clips) {
        expect(clip.segments.some((s) => s.role === "body_splice")).toBe(false);
      }
    }

    // sanitizeClipJoinSeams on body -> body_splice: ignore >4.5s merged line AND pull back slightly instead of dropping a full sentence
    const spliceClip: import("../src/shared/duanju-ipc").MashupClipDto = {
      no: 7,
      title: "中段换源保护",
      orientation: "landscape",
      targetWidth: 1920,
      targetHeight: 1080,
      segments: [
        {
          role: "body",
          sourceId: "src_5",
          filePath: "/s5.mp4",
          fileName: "s5.mp4",
          trimStartSec: 4.88,
          trimEndSec: 70.11,
          durationSec: 65.23,
          sourceWidth: 1920,
          sourceHeight: 1080,
          gainDb: 0,
        },
        {
          role: "body_splice",
          sourceId: "src_6",
          filePath: "/s6.mp4",
          fileName: "s6.mp4",
          trimStartSec: 70.35,
          trimEndSec: 192.4,
          durationSec: 122.05,
          sourceWidth: 1920,
          sourceHeight: 1080,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_5",
      bodySourceIds: ["src_5", "src_6"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 187.28,
      hookDurationSec: 0,
      midSpliceCount: 1,
      dedupRecipe: buildDedupRecipe(7, "deep_remix", false),
      originality: { totalScore: 95, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "",
      hookText: "",
      endText: "",
      aiScore: 8.8,
    };
    const spliceSubs = new Map<string, SubtitleLine[]>([
      [
        "src_5",
        [{ episodeNum: 5, localStartSec: 69.2, localEndSec: 70.04, absStartSec: 69.2, absEndSec: 70.04, text: "小静你真想去" }],
      ],
      [
        "src_6",
        [
          // Corrupted 8.5s line that should be ignored by body_splice dedup
          { episodeNum: 6, localStartSec: 70.1, localEndSec: 78.6, absStartSec: 70.1, absEndSec: 78.6, text: "小静你真想去咱家资金周转困难" },
        ],
      ],
    ]);
    const spliceAudio = new Map<string, import("../src/main/duanju/audio-envelope").EpisodeAudioIndex>([
      [
        "src_6",
        {
          episodeNum: 6,
          noiseFloorDb: -34,
          runs: [
            { episodeNum: 6, absStartSec: 70.1, absEndSec: 72.8, peakDb: -12 },
            { episodeNum: 6, absStartSec: 73.2, absEndSec: 75.0, peakDb: -12 },
          ],
        },
      ],
    ]);
    const diffs: import("../src/shared/duanju-ipc").CutMutationDiffDto[] = [];
    sanitizeClipJoinSeams({ clips: [spliceClip], subtitlesBySourceId: spliceSubs, audioBySourceId: spliceAudio, diffs });
    // Pulled back slightly to 70.06s instead of advancing past 78.6s or dropping the 70.1..72.8s sentence!
    expect(spliceClip.segments[1].trimStartSec).toBeCloseTo(70.06, 2);
  });

  it("writeMashupMultiTimelineJianyingDraft sets video material duration >= max(trimEndSec) + 1 when reused in hook and body_splice", async () => {
    const fakeMediaA = path.join(tmpDir, "src_5.mp4");
    const fakeMediaB = path.join(tmpDir, "src_6.mp4");
    fs.writeFileSync(fakeMediaA, "mock-a");
    fs.writeFileSync(fakeMediaB, "mock-b");

    const clip: import("../src/shared/duanju-ipc").MashupClipDto = {
      no: 7,
      title: "复用素材时长测试",
      orientation: "landscape",
      targetWidth: 1920,
      targetHeight: 1080,
      segments: [
        {
          role: "hook",
          sourceId: "src_6",
          filePath: fakeMediaB,
          fileName: "src_6.mp4",
          trimStartSec: 184.02,
          trimEndSec: 190.5,
          durationSec: 6.48,
          sourceWidth: 1920,
          sourceHeight: 1080,
          gainDb: 0,
        },
        {
          role: "body",
          sourceId: "src_5",
          filePath: fakeMediaA,
          fileName: "src_5.mp4",
          trimStartSec: 4.88,
          trimEndSec: 70.11,
          durationSec: 65.23,
          sourceWidth: 1920,
          sourceHeight: 1080,
          gainDb: 0,
        },
        {
          role: "body_splice",
          sourceId: "src_6",
          filePath: fakeMediaB,
          fileName: "src_6.mp4",
          trimStartSec: 69.7,
          trimEndSec: 196.4,
          durationSec: 126.7,
          sourceWidth: 1920,
          sourceHeight: 1080,
          gainDb: 0,
        },
      ],
      hookSourceId: "src_6",
      bodySourceIds: ["src_5", "src_6"],
      outroId: null,
      outroFileName: null,
      totalDurationSec: 198.41,
      hookDurationSec: 6.48,
      midSpliceCount: 1,
      dedupRecipe: buildDedupRecipe(7, "deep_remix", false),
      originality: { totalScore: 95, level: "high", breakdown: [], warnings: [] },
      audioCheckOk: true,
      audioNote: "",
      hookText: "",
      endText: "",
      aiScore: 9.0,
    };

    const draftsRoot = path.join(tmpDir, "drafts");
    const res = await writeMashupMultiTimelineJianyingDraft({
      draftsRoot,
      draftName: "test-mat-dur",
      clips: [clip],
    });
    const projectJson = JSON.parse(
      fs.readFileSync(path.join(res.draftPath, "Timelines", "project.json"), "utf8"),
    ) as { timelines: Array<{ id: string }> };
    const draftContent = JSON.parse(
      fs.readFileSync(path.join(res.draftPath, "Timelines", projectJson.timelines[0].id, "draft_content.json"), "utf8"),
    ) as { materials: { videos: Array<{ path: string; duration: number }> } };
    const matB = draftContent.materials.videos.find((v) => v.path.endsWith("src_6.mp4"));
    expect(matB).toBeDefined();
    expect(matB!.duration).toBeGreaterThanOrEqual(Math.round((196.4 + 1) * 1_000_000));
  });
});
