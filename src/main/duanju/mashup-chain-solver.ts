import type {
  CutMutationDiffDto,
  MashupCandidateEndingDto,
  MashupClipDto,
  MashupClipOrigin,
  MashupDedupRecipeDto,
  MashupDepthMode,
  MashupDirectorQualityScoreDto,
  MashupDurationMode,
  MashupEndingHookDto,
  MashupHookToBodyBridgeDto,
  MashupMidSplicePointDto,
  MashupOrientationMode,
  MashupOriginalityScoreDto,
  MashupOutroSelectionMode,
  MashupRelayHopDto,
  MashupSegmentDto,
  MashupSourceItemDto,
  MashupSplicePolicy,
  OutroItemDto,
  PublishedFingerprintRecordDto,
} from "../../shared/duanju-ipc";
import {
  type BodyArcAnchor,
  CONJUNCTION_CONTINUATION_PREFIX_RE,
  type EndingCandidate,
  evaluateEndingCliffhanger,
  formatHookOriginLabel,
  type HookCandidate,
  targetCanvasFor,
} from "./mashup-candidate-pools";
import {
  buildDedupRecipe,
  computeGainDbForSource,
  computeWallClockDurationSec,
  pickBestOutroForOrientation,
  rebalanceClipSegmentGains,
} from "./mashup-policy";
import {
  findRealEndTextForSegment,
  hookBodyLinesRepeat,
  linesRepeatEachOther,
  normalizeTextSimple,
  resolveCrossSourceBodyStart,
  resolveCrossSourceHookEnd,
  textOverlapRatio,
} from "./mashup-seam-gate";
import { evaluateSpliceContinuity } from "./mashup-splice-aligner";
import type { EpisodeAudioIndex } from "./audio-envelope";
import type { SubtitleLine } from "./subtitle-extractor";

/**
 * 混剪正片链与全局矩阵求解器深模块（MashupChainSolver）：
 * 负责单对 (Hook, BodyArc) 的直连与兼容顺延接力链搜索、响度落差护栏、
 * 多轮唯一结尾/跨源组合矩阵求解，以及原创度/导演双轴评分。
 */

export interface BuiltChainCandidate {
  hook: HookCandidate;
  bodySegs: MashupSegmentDto[];
  bodySourceIds: string[];
  ending: EndingCandidate;
  allCandidateEndings: MashupCandidateEndingDto[];
  midSpliceCount: number;
  speedDeltaMax: number;
  primaryBody: MashupSourceItemDto;
  entryMatched: boolean;
  totalDurationSec: number;
  durationCompliant: boolean;
  score: number;
  chainKey: string;
  hookToBodyBridge?: MashupHookToBodyBridgeDto;
}

export function matchPublishedMashupSig(sourceId: string, quote: string, sig: string): boolean {
  const s = (sig || "").trim();
  if (!s) return false;
  const colon = s.indexOf(":");
  const sigSrc = colon >= 0 ? s.slice(0, colon).trim() : "";
  const sigQuote = colon >= 0 ? s.slice(colon + 1).trim() : s;
  if (sigSrc && sigSrc === sourceId) {
    if (!sigQuote || sigQuote.length < 4) return true;
    if (quote && textOverlapRatio(quote, sigQuote) >= 0.45) return true;
  }
  return Boolean(sigQuote.length >= 6 && quote.length >= 6 && textOverlapRatio(quote, sigQuote) >= 0.65);
}

/** Normalize entry group label: strip whitespace, punctuation, trailing "组" */
export function normalizeEntryGroupLabel(label: string): string {
  return label.replace(/[\s，。、；：！？""''《》]/g, "").replace(/组$/, "").toLowerCase();
}

function entryGroupMatches(a: string, b: string): boolean {
  const na = normalizeEntryGroupLabel(a);
  const nb = normalizeEntryGroupLabel(b);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

/** Single hard-reject predicate shared by planner, Oracle and persisted legacy sessions. */
export function isRejectedHookToBodyBridge(bridge: MashupHookToBodyBridgeDto | undefined): boolean {
  if (!bridge) return false;
  return bridge.label === "跨源倒叙重播" ||
    bridge.label === "倒叙越点" ||
    bridge.label === "跨源倒叙（无时间轴映射）" ||
    (bridge.relation === "unverified_fallback" && Boolean(bridge.riskNote?.includes("无法验证倒叙")));
}

/**
 * v2.3 主题 / 人物关系 / 冲突词词典：用于前贴尾句 ↔ 正片开场前 20s 的真实词面回响证据。
 * 纯本地规则、可解释，绝不依赖云端。
 */
// v2.3 Fix Pass A：词典分层 —— 已移出「钱/死/杀/滚/公司/身份/小姐/夫人/老板/孩子/房子/医生/医院」
// 等高频泛词（几乎每部短剧都会共现，不构成真实主题回响证据），只保留具体的冲突/道具/关系/动作词。
const THEME_ECHO_KEYWORDS: string[] = [
  "离婚", "结婚", "婚礼", "婚约", "退婚", "悔婚", "逼婚", "替嫁", "闪婚", "求婚", "彩礼",
  "遗产", "继承", "遗嘱", "股权", "股份", "豪门", "千金", "总裁", "董事长", "家族",
  "家产", "财产", "房产", "亲生", "认亲", "身世", "冒充", "顶替",
  "背叛", "出轨", "小三", "情人", "未婚妻", "未婚夫", "前妻", "前夫", "复婚", "复仇", "报仇",
  "陷害", "诬陷", "冤枉", "坐牢", "出狱", "律师", "法庭", "官司", "起诉", "证据", "监控",
  "合同", "欠债", "债务", "破产", "威胁", "绑架", "救命", "病危", "手术", "癌症",
  "失忆", "车祸", "真相", "秘密", "误会", "打脸", "翻盘", "跪下", "下跪", "道歉", "后悔",
  "巴掌", "耳光", "赶出", "扫地出门", "少爷", "太太", "婆婆", "丈母娘",
  "保姆", "管家", "秘书", "保镖", "护士", "开除", "辞退", "面试", "奖金",
  "工资", "报警",
];

/** 抽出两段真实台词中共现的主题/人物关系/冲突词（按词典顺序，去重）。 */
export function findThemeEchoWords(a: string, b: string): string[] {
  const ta = (a ?? "").replace(/\s+/g, "");
  const tb = (b ?? "").replace(/\s+/g, "");
  if (!ta || !tb) return [];
  return THEME_ECHO_KEYWORDS.filter((w) => ta.includes(w) && tb.includes(w));
}

/** 前贴尾句是否以强悬念/反问/冲突/强宣告收口 */
const HOOK_STRONG_TAIL_RE =
  /[？?！!…]|(吗|呢|凭什么|为什么|难道|竟然|居然|休想|等着|后悔|滚|跪下|打脸|翻盘|真相|秘密|遗产|遗嘱|继承|离婚|背叛|出事|报警|威胁|住手|死|杀|摊牌|认亲|开始)/;

/**
 * Evaluate the logical coherence of a hook → body connection.
 * Returns bridge DTO + score adjustment + optional hard reject.
 */
export function evaluateHookToBodyLink(options: {
  hook: HookCandidate;
  body: MashupSourceItemDto;
  arcStartSec: number;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  splicePoints: MashupMidSplicePointDto[];
  groupSources: MashupSourceItemDto[];
}): { bridge: MashupHookToBodyBridgeDto; scoreDelta: number; reject: boolean } {
  const { hook, body, arcStartSec, subtitlesBySourceId, splicePoints, groupSources } = options;

  // v2.3：抽取真实 hookTailLines（前贴最后 1–2 句，剔除 >4.8s 合并块并按时间排序）与
  // bodyLeadLines（正片起播后 2–3 句 + 前 20s 开场句），作为逻辑咬合评分的硬证据。
  const hookSubs = (subtitlesBySourceId.get(hook.source.id) ?? [])
    .filter((l) => l.absEndSec - l.absStartSec <= 4.8)
    .slice()
    .sort((a, b) => a.absStartSec - b.absStartSec);
  const hookTailLines = hookSubs
    .filter(
      (l) =>
        l.absEndSec >= hook.trimEnd - 5.0 &&
        l.absStartSec <= hook.trimEnd - 0.05 &&
        l.absStartSec >= hook.trimStart - 0.4,
    )
    .slice(-2);
  const hookTailText = hookTailLines.map((l) => l.text.trim()).join(" ").slice(0, 80);

  const bodySubs = (subtitlesBySourceId.get(body.id) ?? [])
    .filter((l) => l.absEndSec - l.absStartSec <= 4.8)
    .slice()
    .sort((a, b) => a.absStartSec - b.absStartSec);
  const bodyLeadLines = bodySubs
    .filter((l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 10)
    .slice(0, 3);
  const bodyOpeningLines = bodySubs
    .filter((l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 20)
    .slice(0, 6);
  const bodyLeadText = (bodyLeadLines.length > 0 ? bodyLeadLines : bodyOpeningLines.slice(0, 2))
    .map((l) => l.text.trim())
    .join(" ")
    .slice(0, 80);
  const bodyOpeningText = bodyOpeningLines.map((l) => l.text).join(" ").slice(0, 240);

  const validHookSubs = hookSubs.filter(
    (l) => l.absStartSec >= hook.trimStart - 0.2 && l.absEndSec <= hook.trimEnd + 0.2,
  );
  const hookFullText =
    validHookSubs.length > 0 ? validHookSubs.map((l) => l.text).join(" ") : hook.text || "";
  const echoHits = findThemeEchoWords(hookFullText, bodyOpeningText || bodyLeadText);
  const echoSentence =
    echoHits.length > 0 ? `共现主题/人物/冲突词：${echoHits.slice(0, 4).join("、")}` : "";
  const hookTailEndsStrong = HOOK_STRONG_TAIL_RE.test(hookTailText || hook.text || "");
  const continuationPrefix = Boolean(bodyLeadText && CONJUNCTION_CONTINUATION_PREFIX_RE.test(bodyLeadText));
  const tailRepeatsLead =
    hookTailLines.some((hl) => bodyLeadLines.some((bl) => hookBodyLinesRepeat(hl.text, bl.text))) ||
    textOverlapRatio(hookTailText, bodyLeadText) >= 0.45;

  let relation: MashupHookToBodyBridgeDto["relation"] = "unverified_fallback";
  let label = "未验证兜底";
  let scoreDelta = 0;
  let riskNote = "";
  const details: string[] = [];

  // Cross-source flash forward / same-source flash forward payoff evidence
  let flashMappedBodyTime: number | null = null;
  let flashMapDistance: number | null = null;
  let sameSourceFlashDist: number | null = null;

  // Check entry group match
  const entryMatched = Boolean(
    hook.bestEntryGroup && body.storyEntryGroup && entryGroupMatches(hook.bestEntryGroup, body.storyEntryGroup),
  );
  if (entryMatched) {
    relation = "entry_group_matched";
    label = "入口组匹配";
    details.push(`入口组「${hook.bestEntryGroup}」≈「${body.storyEntryGroup}」`);
  }

  // Cross-source flash forward: replay prevention
  if (hook.isFlashForward && hook.source.id !== body.id) {
    relation = relation === "entry_group_matched" ? relation : "flash_forward_payoff";
    label = relation === "entry_group_matched" ? label : "跨源倒叙回收";

    // Check if flash forward dialogue replays within body opening 25s
    const bodyOpeningLines25 = bodySubs
      .filter((l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 25)
      .slice(0, 6);
    const bodyOpeningText25 = bodyOpeningLines25.map((l) => l.text).join(" ");
    // Exclude >4.8s collapsed Whisper spans; fall back to hook.text when no valid subs
    const hookText =
      validHookSubs.length > 0 ? validHookSubs.map((l) => l.text).join(" ") : hook.text;

    const replayOverlap = textOverlapRatio(hookText, bodyOpeningText25);
    const directReplay = hookTailLines.some((hl) =>
      bodyOpeningLines25.some((bl) => linesRepeatEachOther(hl.text, bl.text)),
    );

    if (replayOverlap >= 0.48 || directReplay) {
      return {
        bridge: {
          relation: "flash_forward_payoff",
          label: "跨源倒叙重播",
          hookTailText,
          bodyLeadText,
          detail: `倒叙台词在正片开头 25s 内直接重演（重叠度 ${(replayOverlap * 100).toFixed(0)}%），观众会看到两遍`,
          riskNote: "倒叙前贴与正片开头重播",
          coherenceScore: 12,
          coherenceLevel: "weak",
          logicEvidence: `倒叙台词与正片开头 25s 重叠度 ${(replayOverlap * 100).toFixed(0)}%${directReplay ? "且存在逐句重演" : ""}，观众会看到两遍`,
        },
        scoreDelta: -99,
        reject: true,
      };
    }

    // Map flash forward position to body timeline via compatible splice points only
    const relevantSplices = splicePoints.filter(
      (sp) =>
        sp.compatible !== false &&
        ((sp.sourceIdA === hook.source.id && sp.sourceIdB === body.id) ||
          (sp.sourceIdB === hook.source.id && sp.sourceIdA === body.id)),
    );
    if (relevantSplices.length === 0) {
      // I5: 跨源倒叙且两源之间没有任何兼容对齐点时，绝不能命名为"跨源倒叙回收"放行无风险高分！
      return {
        bridge: {
          relation: "unverified_fallback",
          label: "跨源倒叙（无时间轴映射）",
          hookTailText,
          bodyLeadText,
          detail: "两源之间缺少兼容对齐点，无法将倒叙片段映射到正片时间轴，倒叙是否越点/能否回收均未验证",
          riskNote: "两源之间缺少兼容对齐点，无法验证倒叙在正片中的位置与回收，请人工试看确认",
          coherenceScore: 18,
          coherenceLevel: "weak",
          logicEvidence: `两源「${hook.source.id}」与「${body.id}」之间无兼容对齐点，倒叙片段 ${hook.trimStart.toFixed(1)}–${hook.trimEnd.toFixed(1)}s 无法映射到正片时间轴`,
        },
        scoreDelta: -99,
        reject: true,
      };
    }
    if (relevantSplices.length > 0) {
      const nearest = relevantSplices.reduce((best, sp) => {
        const hookTime = sp.sourceIdA === hook.source.id ? sp.timeA : sp.timeB;
        const bodyTime = sp.sourceIdA === hook.source.id ? sp.timeB : sp.timeA;
        const dist = Math.abs(hookTime - (hook.trimStart + hook.trimEnd) / 2);
        return dist < best.dist ? { sp, hookTime, bodyTime, dist } : best;
      }, { sp: relevantSplices[0], hookTime: 0, bodyTime: 0, dist: Infinity });

      const hookSpeed = hook.source.relativeSpeedRatio ?? 1.0;
      const bodySpeed = body.relativeSpeedRatio ?? 1.0;
      const mappedBodyTime = nearest.bodyTime + ((hook.trimStart + hook.trimEnd) / 2 - nearest.hookTime) * (hookSpeed / Math.max(0.5, bodySpeed));

      if (arcStartSec > mappedBodyTime - 1.0) {
        return {
          bridge: {
            relation: "flash_forward_payoff",
            label: "倒叙越点",
            hookTailText,
            bodyLeadText,
            detail: `倒叙片段映射到正片 ${mappedBodyTime.toFixed(1)}s，但正片从 ${arcStartSec.toFixed(1)}s 起播，观众看不到倒叙回收`,
            riskNote: "正片起播点在倒叙映射点之后，倒叙无法回收",
            coherenceScore: 15,
            coherenceLevel: "weak",
            logicEvidence: `倒叙按对齐点映射到正片 ${mappedBodyTime.toFixed(1)}s，正片起播 ${arcStartSec.toFixed(1)}s 已越过回收点，观众看不到倒叙回收`,
          },
          scoreDelta: -99,
          reject: true,
        };
      }

      flashMappedBodyTime = mappedBodyTime;
      flashMapDistance = mappedBodyTime - arcStartSec;
      if (mappedBodyTime >= arcStartSec && mappedBodyTime <= arcStartSec + 35) {
        scoreDelta -= 8;
        riskNote = `倒叙映射点 ${mappedBodyTime.toFixed(1)}s 距正片起播过近（${(mappedBodyTime - arcStartSec).toFixed(0)}s），可能过近重演`;
        details.push(riskNote);
      } else {
        details.push(`倒叙映射到正片 ${mappedBodyTime.toFixed(1)}s，正片从 ${arcStartSec.toFixed(1)}s 起播`);
      }
    }
  }

  // Same-source flash forward preview: body plays before the flash-forward excerpt (no overlap)
  if (hook.isFlashForward && hook.source.id === body.id) {
    sameSourceFlashDist = hook.trimStart - arcStartSec;
    // M-4：同源倒叙（含 opening_pre_roll 来源标记）绝不得落入 continuous_same_source
    if (relation === "unverified_fallback") {
      relation = "flash_forward_payoff";
      label = "同源倒叙前置";
    }
  }

  // Forbid opening pre-roll → staggered mid-body splice
  const staggeredMidEntry = !hook.isFlashForward && arcStartSec > body.bodyStartSec + 2.0;
  if (staggeredMidEntry) {
    if (relation === "unverified_fallback") {
      relation = "staggered_mid_entry";
      label = "片头前贴接错峰中段";
    }
    scoreDelta -= 10;
    riskNote = "片头前贴直接切入正片中段起播，可能缺少前情铺垫";
    details.push(riskNote);
  }

  // Check body lead text for conjunction continuation prefix
  if (continuationPrefix) {
    scoreDelta -= 3;
    riskNote = riskNote ? `${riskNote}；正片首句以承接词开头，可能缺少定场` : "正片首句以承接词开头，可能缺少定场";
    details.push(`正片首句「${bodyLeadText.slice(0, 20)}」以承接词开头`);
  }

  // Same-source continuous succession (non-flashforward, hook ends where body starts, no repeat)
  const sameSourceContinuous =
    !hook.isFlashForward &&
    hook.source.id === body.id &&
    Math.abs(arcStartSec - hook.trimEnd) <= 1.2 &&
    !tailRepeatsLead;

  // Pre-roll type scoring
  if (hook.origin === "opening_pre_roll" || hook.origin === "asset_bank") {
    scoreDelta += 2.0;
    if (relation === "unverified_fallback") {
      relation =
        hook.source.id === body.id && !hook.isFlashForward ? "continuous_same_source" : "cross_source_opening";
      label =
        hook.source.id === body.id && !hook.isFlashForward
          ? "同源连续"
          : hook.source.id === body.id
            ? "同源倒叙前置"
            : "跨源片头";
    }
  } else if (hook.origin === "source_opening_fallback") {
    scoreDelta -= 3.5;
    if (relation === "unverified_fallback") {
      relation =
        hook.source.id === body.id && !hook.isFlashForward ? "continuous_same_source" : "cross_source_opening";
      label = hook.source.id === body.id && !hook.isFlashForward ? "同源连续" : "原片开场兜底";
    }
    details.push("原片开场兜底（非独立前贴）");
  }

  // Low quality hook penalty
  if (hook.source.qualityTier === "low") {
    scoreDelta -= 2.5;
    details.push("前贴源画质偏低");
  }

  if (hook.source.id === body.id && relation === "unverified_fallback") {
    relation = hook.isFlashForward ? "flash_forward_payoff" : "continuous_same_source";
    label = hook.isFlashForward ? "同源倒叙前置" : "同源连续";
  }
  if (sameSourceContinuous && relation !== "entry_group_matched") {
    relation = "continuous_same_source";
    label = "同源连续";
  }

  // ---- v2.3 前贴 ↔ 正片真实逻辑咬合分（0–100，诚实评分，不虚标） ----
  const hasHardEvidence = entryMatched || echoHits.length > 0;
  let coherenceScore = 50;
  let logicEvidence = "";

  if (sameSourceContinuous) {
    // 1) 同源连续顺延：正片紧接前贴收尾，无重播 → strong 85–95
    coherenceScore = Math.min(95, 85 + (entryMatched ? 5 : 0) + Math.min(5, echoHits.length * 2));
    logicEvidence = `同源连续：正片 ${arcStartSec.toFixed(1)}s 紧接前贴收尾 ${hook.trimEnd.toFixed(1)}s（间隔 ${Math.abs(arcStartSec - hook.trimEnd).toFixed(2)}s ≤ 1.2s），尾句「${(hookTailText || hook.text).slice(0, 20)}」与正片首句「${bodyLeadText.slice(0, 20) || "无字幕"}」无重复${entryMatched ? `，入口组「${hook.bestEntryGroup}」一致` : ""}${echoHits.length > 0 ? `，${echoSentence}` : ""}`;
  } else if (hook.isFlashForward && hook.source.id !== body.id) {
    // 2) 跨源倒叙回收：按映射距离（35–260s 甜区）+ 入口组 + 真实词面回响评分
    const mapDist = flashMapDistance ?? 0;
    coherenceScore = 58;
    if (mapDist >= 35 && mapDist <= 260) coherenceScore += 16;
    else if (mapDist > 260) coherenceScore += 4;
    else coherenceScore -= 14;
    if (entryMatched) coherenceScore += 10;
    coherenceScore += Math.min(12, echoHits.length * 4);
    coherenceScore = Math.max(10, Math.min(96, Math.round(coherenceScore)));
    logicEvidence = `跨源倒叙映射到正片 ${(flashMappedBodyTime ?? 0).toFixed(1)}s，距正片起播 ${mapDist.toFixed(0)}s${mapDist >= 35 && mapDist <= 260 ? "（落在 35–260s 回收甜区）" : mapDist < 35 ? "（距起播过近，易造成重演感）" : "（回收点偏远）"}${entryMatched ? `；入口组「${hook.bestEntryGroup}」≈「${body.storyEntryGroup}」` : ""}${echoHits.length > 0 ? `；前贴与正片前 20s ${echoSentence}` : "；前贴与正片前 20s 未检出共同主题/人物/冲突词"}`;
  } else if (hook.isFlashForward && hook.source.id === body.id) {
    // 2b) 同源倒叙前置：正片在倒叙区间前收束，不会重演倒叙画面
    const distToFlash = sameSourceFlashDist ?? 0;
    coherenceScore = 62 + (distToFlash >= 35 && distToFlash <= 260 ? 14 : distToFlash < 35 ? -8 : 2) +
      (entryMatched ? 8 : 0) + Math.min(10, echoHits.length * 3);
    coherenceScore = Math.max(10, Math.min(95, Math.round(coherenceScore)));
    // Fix Pass A：无入口组匹配且无强主题回响时不得虚高到 strong，封顶 acceptable（<=68）；
    // 倒叙点距正片起播 <35s（过近易重演）时一律封顶 <=49（weak）。
    if (!entryMatched && echoHits.length === 0) coherenceScore = Math.min(68, coherenceScore);
    if (distToFlash < 35) coherenceScore = Math.min(49, coherenceScore);
    coherenceScore = Math.max(8, Math.round(coherenceScore));
    logicEvidence = `同源倒叙前置：前贴取自 ${hook.trimStart.toFixed(1)}–${hook.trimEnd.toFixed(1)}s，正片自 ${arcStartSec.toFixed(1)}s 起播（倒叙点距正片起播 ${distToFlash.toFixed(0)}s），正片不覆盖倒叙区间避免画面/台词重播${entryMatched ? `；入口组「${hook.bestEntryGroup}」一致` : ""}${echoHits.length > 0 ? `；${echoSentence}` : "；未检出共同主题/人物/冲突词"}${!entryMatched && echoHits.length === 0 ? "；无入口组匹配且无强主题回响，咬合证据不足" : ""}`;
  } else {
    // 3) 入口组匹配 / 跨源片头 / 错峰中段：入口组 + 前 20s 主题词回响 + 前贴尾句悬念语势
    coherenceScore = 48;
    if (entryMatched) coherenceScore += 22;
    coherenceScore += Math.min(18, echoHits.length * 5);
    if (hookTailEndsStrong && !continuationPrefix) coherenceScore += 6;
    if (continuationPrefix) coherenceScore -= 16;
    if (staggeredMidEntry) coherenceScore -= 20;
    coherenceScore = Math.max(8, Math.min(92, Math.round(coherenceScore)));
    // Fix Pass A：防虚高 —— 既无 entryMatched 又无强 echoHits 时，哪怕前贴带 ！/？ 也封顶 <=45（weak）；
    // 仅 entryMatched 而无强 echoHits 时封顶 <=70（acceptable）。
    if (!entryMatched && echoHits.length === 0) {
      coherenceScore = Math.min(45, coherenceScore);
    } else if (entryMatched && echoHits.length === 0) {
      coherenceScore = Math.min(70, coherenceScore);
    }
    const evParts: string[] = [];
    evParts.push(
      entryMatched
        ? `入口组「${hook.bestEntryGroup}」≈「${body.storyEntryGroup}」`
        : "前贴与正片未标注同一入口组",
    );
    evParts.push(
      echoHits.length > 0
        ? `前贴尾句与正片前 20s ${echoSentence}`
        : "前贴尾句与正片前 20s 未检出共同主题/人物/冲突词",
    );
    if (hookTailEndsStrong && !continuationPrefix) {
      evParts.push(`前贴尾句「${(hookTailText || hook.text).slice(0, 20)}」以反问/冲突/强宣告收口，正片首句「${bodyLeadText.slice(0, 20) || "无字幕"}」可直接接住`);
    } else if (continuationPrefix) {
      evParts.push(`正片首句「${bodyLeadText.slice(0, 20)}」以承接词（所以/但是/然后…）开头，缺少定场`);
    }
    if (staggeredMidEntry) {
      evParts.push(`正片从 ${arcStartSec.toFixed(1)}s 错峰中段起播（正片入口 ${body.bodyStartSec.toFixed(1)}s），前情铺垫断裂`);
    }
    logicEvidence = evParts.join("；");

    // 无入口组匹配、无主题词回响，且错峰中段/承接词开头 → 诚实判弱并重扣，存在更好搭档时自动淘汰
    if (!hasHardEvidence && staggeredMidEntry) {
      scoreDelta -= 8;
    }
    if (!hasHardEvidence && continuationPrefix) {
      scoreDelta -= 6;
    }
  }

  const coherenceLevel: "strong" | "acceptable" | "weak" =
    coherenceScore >= 75 ? "strong" : coherenceScore >= 50 ? "acceptable" : "weak";
  details.push(
    `逻辑咬合 ${coherenceScore}/100（${coherenceLevel === "strong" ? "强" : coherenceLevel === "acceptable" ? "可接受" : "弱"}）：${logicEvidence}`,
  );
  if (coherenceLevel === "weak") {
    const weakMsg = `前贴与正片逻辑咬合偏弱（${coherenceScore}/100）`;
    riskNote = riskNote ? `${riskNote}；${weakMsg}` : weakMsg;
  }

  return {
    bridge: {
      relation,
      label,
      hookTailText,
      bodyLeadText,
      detail: details.join("；") || "前贴与正片衔接未检测到异常",
      ...(riskNote ? { riskNote } : {}),
      coherenceScore,
      coherenceLevel,
      logicEvidence,
    },
    scoreDelta,
    reject: false,
  };
}

export function computeOriginalityScore(options: {
  /** Count by source as well as exact interval: locked clips may lack candidate-pool hook IDs. */
  hookSourceId: string;
  bodySourceIds: string[];
  midSpliceCount: number;
  ctaStrippedOnBody: boolean;
  hasOwnOutro: boolean;
  recipe: MashupDedupRecipeDto;
  bodyQualityTier: "high" | "medium" | "low";
  blackBarFixed: boolean;
  isLongMinedFlashHook: boolean;
  isEndingUnique?: boolean;
  isAiDriven?: boolean;
}): MashupOriginalityScoreDto {
  const breakdown: MashupOriginalityScoreDto["breakdown"] = [];
  const warnings: string[] = [];

  const crossHook = options.isLongMinedFlashHook || !options.bodySourceIds.includes(options.hookSourceId);
  const hookPts = crossHook ? 25 : 9;
  breakdown.push({
    label: "前贴跨源换头 / 高光前置",
    score: hookPts,
    maxScore: 25,
    detail: options.isLongMinedFlashHook
      ? options.isAiDriven
        ? "AI 精挑剧内高冲突倒叙前置"
        : "本地规则筛选剧内高冲突倒叙前置"
      : crossHook
      ? "前贴与正片来自不同源，前 3 秒指纹独立"
      : "单源裁剪开头，建议搭配不同正片源",
  });
  if (!crossHook) warnings.push("开头与正片同源，前段视觉指纹重合度偏高");

  const uniqueEnd = options.isEndingUnique !== false;
  // v2.3：多段连续接力（midSpliceCount >= 2，如 4 源 A→B→C→D）在结构分上获得合理加成，但不超过 22 分上限
  const structPts =
    options.midSpliceCount >= 2
      ? 15 + (uniqueEnd ? 7 : 2)
      : (options.midSpliceCount >= 1 ? 12 : 6) + (uniqueEnd ? 10 : 2);
  breakdown.push({
    label: "主体结构错峰 / 顺延接力 & 唯一尾点",
    score: structPts,
    maxScore: 22,
    detail: `${
      options.midSpliceCount >= 2
        ? `多段连续接力换源 ${options.midSpliceCount} 次（${options.midSpliceCount + 2} 源连贯接力）`
        : options.midSpliceCount > 0
        ? `兼容接力换源 ${options.midSpliceCount} 次`
        : "高清纯净单主源无拼凑感"
    } · ${uniqueEnd ? "悬念结尾全批唯一" : "存在重复结尾"}`,
  });
  if (!uniqueEnd) warnings.push("与其他条共享同一结尾时间点，建议换用独立悬念尾");

  const speedOk = Math.abs(options.recipe.speedRatio - 1.0) >= 0.005;
  const zoomOk = options.recipe.zoomRatio >= 1.01;
  const colorOk =
    Math.abs(options.recipe.eqBrightness) > 0 ||
    options.recipe.eqContrast !== 1.0 ||
    options.recipe.filmGrainStrength > 0;
  const dedupPts = (speedOk ? 7 : 0) + (zoomOk ? 6 : 0) + (colorOk ? 5 : 0);
  breakdown.push({
    label: "字幕安全微去重（保调变速+缩放+色域）",
    score: dedupPts,
    maxScore: 18,
    detail:
      dedupPts > 0
        ? `${options.recipe.speedRatio.toFixed(3)}x 保调 · ${Math.round(options.recipe.zoomRatio * 100)}% 安全缩放 · 轻微色域/颗粒微扰（严禁镜像）`
        : "纯原速 1.00x / 100% 原画未做像素扰动",
  });

  const ctaPts = (options.ctaStrippedOnBody ? 7 : 4) + (options.hasOwnOutro ? 6 : 2);
  breakdown.push({
    label: "去同行片尾 & 换自有尾卡",
    score: ctaPts,
    maxScore: 13,
    detail: `${options.ctaStrippedOnBody ? "已剥离同行尾卡" : "原片无同行尾卡"} · ${
      options.hasOwnOutro ? "已接自有片尾池" : "未启用自有片尾"
    }`,
  });

  const loudPts = 12;
  breakdown.push({
    label: "全片 EBU R128 响度归一化",
    score: loudPts,
    maxScore: 12,
    detail: "统一规范至 -13.0 LUFS / -1.0 dBTP 限幅，消除拼接跳音与削波",
  });

  const qualPts =
    (options.bodyQualityTier === "high" ? 7 : options.bodyQualityTier === "medium" ? 5 : 2) + 3;
  breakdown.push({
    label: "画质优选与零双黑边保障",
    score: qualPts,
    maxScore: 10,
    detail:
      options.bodyQualityTier === "low"
        ? "主体为低清源，画质偏低"
        : options.blackBarFixed
        ? "已自动裁切假黑边并还原目标画幅"
        : "原生高清画幅无黑边",
  });

  const totalScore = breakdown.reduce((acc, b) => acc + b.score, 0);
  const level: "high" | "medium" | "low" =
    totalScore >= 80 ? "high" : totalScore >= 60 ? "medium" : "low";
  return { totalScore, level, breakdown, warnings };
}

/** The one shared ending-collision ruler used by planning, mutations and export validation. */
export function areMashupEndingsColliding(
  a: { sourceId: string; endSec: number; quote: string },
  b: { sourceId: string; endSec: number; quote: string },
): boolean {
  const placeholder = new Set(["悬念自然收尾", "正片自然收尾", "人工修改后结尾（无字幕索引可提取真实末句）"]);
  if (a.sourceId === b.sourceId && Math.abs(a.endSec - b.endSec) < 7.0) return true;
  return a.quote.length >= 6 && b.quote.length >= 6 &&
    !placeholder.has(a.quote) && !placeholder.has(b.quote) &&
    textOverlapRatio(a.quote, b.quote) >= 0.72;
}

export function computeDirectorQualityScore(options: {
  hookScore: number;
  hookDurationSec: number;
  endingScore: number;
  hasDistinctHook: boolean;
  entryMatched: boolean;
  speedDeltaMax: number;
  bodyQualityTier: "high" | "medium" | "low";
  durationCompliant: boolean;
  aiDriven: boolean;
  hasBridgeRisk?: boolean;
  isTruePreRoll?: boolean;
}): MashupDirectorQualityScoreDto {
  const notes: string[] = [];
  const hookIntegrity = Math.round(
    Math.min(25, Math.max(8, (options.hookScore / 10) * 20 + (options.hookDurationSec >= 3.5 ? 5 : 2))),
  );
  const bridgePenalty = options.hasBridgeRisk ? -4 : 0;
  const truePreRollBonus = options.isTruePreRoll ? 2 : 0;
  const narrativeCoherence = Math.round(
    Math.min(25, Math.max(4, (options.aiDriven ? 17 : 11) + (options.entryMatched ? 6 : 2) + (options.hasDistinctHook ? 2 : 0) + bridgePenalty + truePreRollBonus)),
  );
  const cliffhangerTension = Math.round(Math.min(20, Math.max(6, (options.endingScore / 10) * 20)));
  const avSmoothness = Math.round(
    Math.min(
      15,
      (options.bodyQualityTier === "high" ? 8 : options.bodyQualityTier === "medium" ? 6 : 3) +
        (options.speedDeltaMax <= 0.1 ? 7 : options.speedDeltaMax <= 0.14 ? 5 : 2),
    ),
  );
  const durationCompliance = options.durationCompliant ? 15 : 4;
  if (!options.durationCompliant) notes.push("时长未命中目标区间");
  if (!options.aiDriven) notes.push("当前为本地离线降级规划（未启用云端 AI 导演）");
  if (options.speedDeltaMax > 0.14) notes.push(`跨源倍速差偏大 (${Math.round(options.speedDeltaMax * 100)}%)`);
  if (options.entryMatched) notes.push("前贴与正片入口因果高度呼应");
  if (options.hasBridgeRisk) notes.push("前贴→正片衔接存在风险，已限制导演分不得进入高分档");

  const rawTotalScore =
    hookIntegrity + narrativeCoherence + cliffhangerTension + avSmoothness + durationCompliance;
  const totalScore = options.hasBridgeRisk ? Math.min(78, rawTotalScore) : rawTotalScore;
  const level: "high" | "medium" | "low" =
    totalScore >= 82 ? "high" : totalScore >= 64 ? "medium" : "low";
  return {
    totalScore,
    level,
    hookIntegrity,
    narrativeCoherence,
    cliffhangerTension,
    avSmoothness,
    durationCompliance,
    notes,
  };
}

/**
 * v2.3：为一条 clip 计算每一棒接力（body→body_splice 以及 body_splice→body_splice）的真实交棒证据。
 * 纯函数：取交棒前最后一个正片片段的真实末句、接棒片段的真实首句、以及匹配点/音频相关性/下一句连贯性校验结果。
 * 任何结构变化（Oracle 修复、碰撞避让改尾、人工编辑）后都应调用本函数刷新 clip.relayHops。
 */
export function buildRelayHopsForClip(
  clip: Pick<MashupClipDto, "segments">,
  sources: MashupSourceItemDto[],
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
  splicePoints: MashupMidSplicePointDto[],
): MashupRelayHopDto[] {
  const hops: MashupRelayHopDto[] = [];
  const srcById = new Map(sources.map((s) => [s.id, s]));
  const subById = (id: string) =>
    (subtitlesBySourceId.get(id) ?? []).slice().sort((a, b) => a.absStartSec - b.absStartSec);
  const lastLineIn = (sourceId: string, startSec: number, endSec: number): string => {
    const subs = subById(sourceId).filter(
      (l) => l.absStartSec >= startSec - 0.35 && l.absEndSec <= endSec + 0.45,
    );
    return subs.length > 0 ? subs[subs.length - 1].text.trim().slice(0, 80) : "";
  };
  const firstLineIn = (sourceId: string, startSec: number, endSec: number): string => {
    // 接棒首句 = 跨过切入点的锚定对白（与 evaluateSpliceContinuity 的 B 侧锚点语义一致）：
    // 优先取切入前 9s 内、结束于切入点 +0.6s 以内的最后一句；找不到再回退到切入点后的第一句
    const sorted = subById(sourceId);
    const anchor = [...sorted]
      .reverse()
      .find((l) => l.absEndSec <= startSec + 0.6 && l.absEndSec >= startSec - 9);
    if (anchor) return anchor.text.trim().slice(0, 80);
    const subs = sorted.filter(
      (l) => l.absStartSec >= startSec - 0.4 && l.absStartSec <= endSec + 0.3,
    );
    return subs.length > 0 ? subs[0].text.trim().slice(0, 80) : "";
  };
  const findSplice = (
    fromId: string,
    cutOut: number,
    toId: string,
    cutIn: number,
  ): MashupMidSplicePointDto | undefined => {
    let best: MashupMidSplicePointDto | undefined;
    let bestDist = Infinity;
    for (const sp of splicePoints) {
      const fwd =
        sp.sourceIdA === fromId &&
        sp.sourceIdB === toId &&
        Math.abs(sp.timeA - cutOut) <= 2.0 &&
        Math.abs(sp.timeB - cutIn) <= 2.0;
      const rev =
        sp.sourceIdB === fromId &&
        sp.sourceIdA === toId &&
        Math.abs(sp.timeB - cutOut) <= 2.0 &&
        Math.abs(sp.timeA - cutIn) <= 2.0;
      if (!fwd && !rev) continue;
      const dist = fwd
        ? Math.abs(sp.timeA - cutOut) + Math.abs(sp.timeB - cutIn)
        : Math.abs(sp.timeB - cutOut) + Math.abs(sp.timeA - cutIn);
      if (dist < bestDist) {
        bestDist = dist;
        best = sp;
      }
    }
    return best;
  };

  const isRelayPrev = (role: string) => role === "body" || role === "body_splice";
  const activeSegs = clip.segments.filter((s) => s.role !== "outro");
  for (let i = 0; i < activeSegs.length - 1; i++) {
    const prev = activeSegs[i];
    const next = activeSegs[i + 1];
    if (!isRelayPrev(prev.role) || next.role !== "body_splice") continue;

    const hopIndex = hops.length + 1;
    const fromFileName = prev.fileName || srcById.get(prev.sourceId)?.fileName || prev.sourceId;
    const toFileName = next.fileName || srcById.get(next.sourceId)?.fileName || next.sourceId;
    const outLineText = lastLineIn(prev.sourceId, prev.trimStartSec, prev.trimEndSec);
    const inLineText = firstLineIn(next.sourceId, next.trimStartSec, next.trimEndSec);
    const sp = findSplice(prev.sourceId, prev.trimEndSec, next.sourceId, next.trimStartSec);
    const continuity = evaluateSpliceContinuity({
      sourceAId: prev.sourceId,
      cutA: prev.trimEndSec,
      sourceBId: next.sourceId,
      cutB: next.trimStartSec,
      matchedText: sp?.matchedText,
      subtitlesBySourceId,
    });
    const continuityStatus: MashupRelayHopDto["continuityStatus"] = continuity.ok
      ? continuity.status === "verified"
        ? "verified"
        : "insufficient_evidence"
      : continuity.status === "insufficient_evidence"
        ? "insufficient_evidence"
        : "failed";
    const reasonParts: string[] = [];
    reasonParts.push(continuity.reason || (continuity.ok ? "交棒点下一句衔接通过校验" : "交棒点下一句衔接校验未通过"));
    if (outLineText || inLineText) {
      reasonParts.push(
        `交棒前末句「${(outLineText || "无字幕").slice(0, 24)}」→ 接棒首句「${(inLineText || "无字幕").slice(0, 24)}」`,
      );
    }
    if (sp) reasonParts.push(`对齐点匹配词「${(sp.matchedText || "未标注").slice(0, 20)}」`);
    hops.push({
      hopIndex,
      fromSourceId: prev.sourceId,
      fromFileName,
      cutOutSec: Math.round(prev.trimEndSec * 100) / 100,
      toSourceId: next.sourceId,
      toFileName,
      cutInSec: Math.round(next.trimStartSec * 100) / 100,
      outLineText,
      inLineText,
      ...(sp?.matchedText ? { matchedText: sp.matchedText } : {}),
      ...(typeof sp?.audioCorr === "number" && Number.isFinite(sp.audioCorr)
        ? { audioCorr: Math.round(sp.audioCorr * 1000) / 1000 }
        : {}),
      continuityStatus,
      reason: reasonParts.join("；"),
    });
  }
  return hops;
}

/** v2.3：从 clip 当前真实结尾段（最后一段非片尾 body/body_splice）计算结尾悬念钩子。 */
/**
 * Fix Pass A：共用倒叙前贴判定 helper（planner / Oracle / validateMashupPlan / critic 共用同一尺子）。
 * - 优先看 clip.hookOrigin 是否包含 "flash_forward"；
 * - 仅当 hookOrigin 缺失（legacy 旧会话）时回退到区间启发式：hook 起点明显晚于源正片入口。
 * 不再使用错误的 sourceId 前缀（如 ff_/hf_）判断。
 */
export function isFlashForwardHookSeg(
  clip: Pick<MashupClipDto, "hookOrigin">,
  hookSeg: Pick<MashupSegmentDto, "sourceId" | "trimStartSec"> | undefined,
  sources: MashupSourceItemDto[],
): boolean {
  if (clip.hookOrigin) return clip.hookOrigin.includes("flash_forward");
  if (!hookSeg) return false;
  const hookSrc = sources.find((s) => s.id === hookSeg.sourceId);
  return hookSeg.trimStartSec > Math.max(1.5, (hookSrc?.bodyStartSec ?? 0) + 1.0);
}

export function buildEndingHookForClip(
  clip: Pick<MashupClipDto, "segments" | "endText" | "endingHook">,
  subtitlesBySourceId: Map<string, SubtitleLine[]>,
  endingScore?: number,
  endingReason?: string,
): MashupEndingHookDto | undefined {
  const active = clip.segments.filter((s) => s.role !== "outro");
  const lastBody = [...active].reverse().find((s) => s.role === "body" || s.role === "body_splice");
  if (!lastBody) return undefined;
  const sorted = (subtitlesBySourceId.get(lastBody.sourceId) ?? [])
    .filter((l) => l.absEndSec - l.absStartSec <= 4.8)
    .slice()
    .sort((a, b) => a.absStartSec - b.absStartSec);
  const linesInTail = sorted.filter(
    (l) => l.absStartSec >= lastBody.trimEndSec - 12 && l.absEndSec <= lastBody.trimEndSec + 0.6,
  );
  const lastSub = linesInTail[linesInTail.length - 1];
  const prevSub = linesInTail[linesInTail.length - 2];
  const rawEnd = (lastSub?.text ?? clip.endText ?? "").trim();
  const endText = rawEnd && !/^悬念自然收尾|^正片自然收尾|^人工修改后结尾/.test(rawEnd) ? rawEnd : (clip.endText ?? "").trim() || "悬念自然收尾";
  const prevLine = prevSub?.text ?? clip.endingHook?.preLineText;

  // 若同句已有 AI 精选悬念信息，保留其分数/类别，避免手动/后处理刷新丢信息
  const existing = clip.endingHook;
  const sameEnd = existing && normalizeTextSimple(existing.endLineText) === normalizeTextSimple(endText);
  const aiInfo =
    sameEnd && existing && existing.score >= 8.2
      ? { score: existing.score, reason: existing.reason }
      : undefined;
  const evaluated = evaluateEndingCliffhanger(endText, prevLine, aiInfo);
  if (typeof endingScore === "number" && Number.isFinite(endingScore) && endingScore > evaluated.score) {
    // Fix Pass A：采用 AI/候选更高分覆盖本地分数时，同步更新 category 与 reason，消除「强钩子 · 自然句尾 · 9.2分」矛盾
    evaluated.score = Math.round(Math.min(9.9, endingScore) * 10) / 10;
    evaluated.strength = evaluated.score >= 8.0 ? "strong" : evaluated.score >= 6.4 ? "medium" : "weak";
    evaluated.category = "AI 精选悬念";
    const reasonTail = (endingReason ?? "").trim();
    evaluated.reason = reasonTail
      ? `AI 精选高分悬念断崖（${evaluated.score.toFixed(1)} 分）：${reasonTail}`
      : `AI 精选高分悬念断崖（${evaluated.score.toFixed(1)} 分），末句「${endText.slice(0, 20)}」`;
  }
  // 保留已有真实 preLineText（当字幕索引缺失时）
  if (!evaluated.preLineText && existing?.preLineText && sameEnd) {
    evaluated.preLineText = existing.preLineText;
  }
  return evaluated;
}

export function solveBestChainForPair(options: {
  hook: HookCandidate;
  body: MashupSourceItemDto;
  arcStartSec: number;
  outroDur: number;
  recipe: MashupDedupRecipeDto;
  desiredDur: number;
  requireUniqueEnding: boolean;
  groupSources: MashupSourceItemDto[];
  splicePoints: MashupMidSplicePointDto[];
  splicePolicy: MashupSplicePolicy;
  endingsBySource: Map<string, EndingCandidate[]>;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  hardMinSec: number;
  rawMaxSec: number;
  softUpperSec: number;
  usedComboKeys: Set<string>;
  isEndingAlreadyUsed: (sourceId: string, endSec: number, quote: string) => boolean;
  hookUseCount: Map<string, number>;
  bodyArcUseCount: Map<string, number>;
  avoidFps: PublishedFingerprintRecordDto[];
}): BuiltChainCandidate | null {
  const {
    hook,
    body,
    arcStartSec: rawArcStartSec,
    outroDur,
    recipe,
    desiredDur,
    requireUniqueEnding,
    groupSources,
    splicePoints,
    splicePolicy,
    endingsBySource,
    subtitlesBySourceId,
    hardMinSec,
    rawMaxSec,
    softUpperSec,
    usedComboKeys,
    isEndingAlreadyUsed,
    hookUseCount,
    bodyArcUseCount,
    avoidFps,
  } = options;

  // I7：同源非倒叙前贴（含 source_opening_fallback）与同源正片配对时，若正片起播早于前贴收尾，
  // 直接把实际正片起点推到 max(arcStartSec, hook.trimEnd)，避免前贴 0→8s + 正片 0→end 画面重叠被 Oracle 拦截。
  let arcStartSec = rawArcStartSec;
  if (!hook.isFlashForward && hook.source.id === body.id && arcStartSec < hook.trimEnd - 0.15) {
    arcStartSec = Math.max(arcStartSec, hook.trimEnd);
    if (body.bodyEndSec - arcStartSec < 15) return null;
  }

  const hookDur = Math.round((hook.trimEnd - hook.trimStart) * 100) / 100;
  const hookOut = hookDur / recipe.speedRatio;
  const minBodyOutNeeded = Math.max(15, hardMinSec - hookOut - outroDur);
  const maxBodyOutAllowed = Math.max(minBodyOutNeeded + 5, softUpperSec - hookOut - outroDur);
  const desiredBodyOut = Math.max(
    minBodyOutNeeded,
    Math.min(maxBodyOutAllowed, desiredDur - hookOut - outroDur),
  );

  // Evaluate hook → body logical coherence
  const bridgeResult = evaluateHookToBodyLink({
    hook,
    body,
    arcStartSec,
    subtitlesBySourceId,
    splicePoints,
    groupSources,
  });
  if (bridgeResult.reject) return null;

  const bodyStartArr = (subtitlesBySourceId.get(body.id) ?? []).filter(
    (l) => l.absStartSec >= arcStartSec - 0.3 && l.absStartSec <= arcStartSec + 15,
  );
  const bodyStartLines = bodyStartArr.map((l) => l.text).join(" ");
  const hookSubs = (subtitlesBySourceId.get(hook.source.id) ?? [])
    .filter(
      (l) =>
        l.absEndSec >= hook.trimStart - 0.2 &&
        l.absStartSec <= hook.trimEnd + 0.2 &&
        l.absEndSec - l.absStartSec <= 5.0,
    )
    .slice()
    .sort((x, y) => x.absStartSec - y.absStartSec);
  const hookFullText = hookSubs.length > 0 ? hookSubs.map((l) => l.text).join(" ") : hook.text;
  const spoilerOverlap = textOverlapRatio(hookFullText, bodyStartLines);
  if (spoilerOverlap >= 0.65 && groupSources.length > 1) {
    return null;
  }

  // 同源倒叙前贴不得与正片/接力播放区间重叠（否则同一段画面/台词演两遍），
  // 且同源正片必须从倒叙点之前回放（倒叙 → 回顾），绝不允许从倒叙点之后向前跳剧情。
  // Fix Pass A（I7）：同源非倒叙前贴与接力伙伴 C/D 同样禁止落入前贴区间。
  const overlapsHookRange = (sourceId: string, segStart: number, segEnd: number): boolean =>
    sourceId === hook.source.id &&
    segStart < hook.trimEnd - 0.5 &&
    segEnd > hook.trimStart + 0.5;
  const startsAheadOfFlashHook = (sourceId: string, segStart: number): boolean =>
    hook.isFlashForward && sourceId === hook.source.id && segStart > hook.trimStart - 1.0;

  const hookTailSubs = (subtitlesBySourceId.get(hook.source.id) ?? [])
    .filter((l) => l.absEndSec >= hook.trimEnd - 4.0 && l.absStartSec <= hook.trimEnd + 0.3)
    .slice(-2);
  const bodyHeadSubs = bodyStartArr.slice(0, 2);
  const directTailRepeat = hookTailSubs.some((hl) =>
    bodyHeadSubs.some((bl) => linesRepeatEachOther(hl.text, bl.text)),
  );
  const rawHookBodyLufsGap =
    hook.source.loudnessLufs !== null &&
    hook.source.loudnessLufs !== undefined &&
    body.loudnessLufs !== null &&
    body.loudnessLufs !== undefined
      ? Math.abs(hook.source.loudnessLufs - body.loudnessLufs)
      : 0;
  if (rawHookBodyLufsGap > 10.0 && groupSources.length > 1 && requireUniqueEnding) {
    return null;
  }

  const isHookPublished = (sourceId: string, quote: string) =>
    avoidFps.some((fp) => matchPublishedMashupSig(sourceId, quote, fp.hookSig));
  const isEndingPublished = (sourceId: string, quote: string) =>
    avoidFps.some((fp) => matchPublishedMashupSig(sourceId, quote, fp.endSig));

  const bodyEndings = endingsBySource.get(body.id) ?? [];
  const candidates: Array<{
    segs: MashupSegmentDto[];
    bodyIds: string[];
    ending: EndingCandidate;
    midSpliceCount: number;
    speedDeltaMax: number;
    candList: MashupCandidateEndingDto[];
  }> = [];

  // Option 1: Direct body（v2.3：先剔除与同源倒叙前贴重叠的结尾，再按悬念分降序取高分断崖）
  const directEndingsInWindow = bodyEndings
    .filter((e) => {
      if (e.endSec <= arcStartSec + 15) return false;
      const bodyOut = (e.endSec - arcStartSec) / recipe.speedRatio;
      return bodyOut >= minBodyOutNeeded - 0.3 && bodyOut <= maxBodyOutAllowed + 0.3;
    })
    .filter((e) => !overlapsHookRange(body.id, arcStartSec, e.endSec) && !startsAheadOfFlashHook(body.id, arcStartSec))
    .slice()
    .sort((a, b) => b.score - a.score);
  const directCandDtos: MashupCandidateEndingDto[] = directEndingsInWindow.slice(0, 6).map((e) => ({
    sourceId: body.id,
    endSec: e.endSec,
    text: e.quote,
    score: e.score,
    reason: e.reason,
    resultingTotalSec:
      Math.round((hookOut + (e.endSec - arcStartSec) / recipe.speedRatio + outroDur) * 100) / 100,
  }));

  for (const e of directEndingsInWindow) {
    if (requireUniqueEnding && isEndingAlreadyUsed(e.sourceId, e.endSec, e.quote)) continue;
    if (overlapsHookRange(body.id, arcStartSec, e.endSec)) continue;
    if (startsAheadOfFlashHook(body.id, arcStartSec)) continue;
    candidates.push({
      segs: [
        {
          role: "body",
          sourceId: body.id,
          filePath: body.filePath,
          fileName: body.fileName,
          trimStartSec: arcStartSec,
          trimEndSec: e.endSec,
          durationSec: Math.round((e.endSec - arcStartSec) * 100) / 100,
          crop: body.activeCrop,
          sourceWidth: body.width,
          sourceHeight: body.height,
          gainDb: computeGainDbForSource(body.loudnessLufs),
        },
      ],
      bodyIds: [body.id],
      ending: e,
      midSpliceCount: 0,
      speedDeltaMax: 0,
      candList: directCandDtos,
    });
  }

  // Option 2: Verified Compatible Mid-Splice / Relay Extension
  if (splicePolicy !== "no_mid_splice" && arcStartSec === body.bodyStartSec) {
    const usableSplices = splicePoints.filter((sp) => {
      const isA = sp.sourceIdA === body.id;
      const isB = sp.sourceIdB === body.id;
      if (!isA && !isB) return false;
      const cutPrimary = isA ? sp.timeA : sp.timeB;
      const partnerId = isA ? sp.sourceIdB : sp.sourceIdA;
      const partnerStart = isA ? sp.timeB : sp.timeA;
      const partner = groupSources.find((s) => s.id === partnerId);
      if (!partner || partner.id === body.id) return false;
      if (cutPrimary < arcStartSec + 25 || cutPrimary > body.bodyEndSec - 6) return false;
      if (partner.bodyEndSec - partnerStart < 25) return false;
      if (body.qualityTier === "high" && partner.qualityTier === "low") return false;
      if (!sp.compatible) return false;
      // 缓存/外部注入的换源点也必须在当前字幕索引下重新通过「下一句连贯性」校验，绝不允许切成很后面的台词
      if (
        !evaluateSpliceContinuity({
          sourceAId: body.id,
          cutA: cutPrimary,
          sourceBId: partner.id,
          cutB: partnerStart,
          matchedText: sp.matchedText,
          subtitlesBySourceId,
        }).ok
      ) {
        return false;
      }
      const extendsStory = partner.bodyEndSec - partnerStart > body.bodyEndSec - cutPrimary + 18;
      if (splicePolicy === "relay_extend_only" && !extendsStory) return false;
      return true;
    });

    usableSplices.sort((x, y) => {
      const scoreSp = (sp: MashupMidSplicePointDto) => {
        const pId = sp.sourceIdA === body.id ? sp.sourceIdB : sp.sourceIdA;
        const p = groupSources.find((s) => s.id === pId);
        return (
          (sp.compatible ? 20 : 0) +
          (sp.audioCorr ?? 0.7) * 18 +
          (sp.nearSceneCut ? 8 : 0) +
          (p ? Math.min(15, p.usableBodySec / 35) : 0) -
          (sp.speedRatioDelta ?? 0) * 35
        );
      };
      return scoreSp(y) - scoreSp(x);
    });

    for (const sp of usableSplices.slice(0, 6)) {
      const isA = sp.sourceIdA === body.id;
      const cutPrimary = isA ? sp.timeA : sp.timeB;
      const partnerId = isA ? sp.sourceIdB : sp.sourceIdA;
      const partnerStart = isA ? sp.timeB : sp.timeA;
      const partner = groupSources.find((s) => s.id === partnerId)!;
      const firstDur = Math.round((cutPrimary - arcStartSec) * 100) / 100;
      const partnerEndings = (endingsBySource.get(partner.id) ?? [])
        .filter((e) => {
          if (e.endSec <= partnerStart + 20) return false;
          const totalBodyOut = (firstDur + (e.endSec - partnerStart)) / recipe.speedRatio;
          return totalBodyOut >= minBodyOutNeeded - 0.3 && totalBodyOut <= maxBodyOutAllowed + 0.3;
        })
        .filter((e) => !overlapsHookRange(partner.id, partnerStart, e.endSec) && !startsAheadOfFlashHook(partner.id, partnerStart))
        .slice()
        .sort((a, b) => b.score - a.score);
      const relayCandDtos: MashupCandidateEndingDto[] = partnerEndings.slice(0, 6).map((e) => ({
        sourceId: partner.id,
        endSec: e.endSec,
        text: e.quote,
        score: e.score,
        reason: e.reason,
        resultingTotalSec:
          Math.round((hookOut + (firstDur + (e.endSec - partnerStart)) / recipe.speedRatio + outroDur) * 100) /
          100,
      }));

      for (const e of partnerEndings) {
        if (requireUniqueEnding && isEndingAlreadyUsed(e.sourceId, e.endSec, e.quote)) continue;
        if (overlapsHookRange(body.id, arcStartSec, cutPrimary)) continue;
        if (overlapsHookRange(partner.id, partnerStart, e.endSec)) continue;
        if (startsAheadOfFlashHook(body.id, arcStartSec)) continue;
        if (startsAheadOfFlashHook(partner.id, partnerStart)) continue;
        candidates.push({
          segs: [
            {
              role: "body",
              sourceId: body.id,
              filePath: body.filePath,
              fileName: body.fileName,
              trimStartSec: arcStartSec,
              trimEndSec: cutPrimary,
              durationSec: firstDur,
              crop: body.activeCrop,
              sourceWidth: body.width,
              sourceHeight: body.height,
              gainDb: computeGainDbForSource(body.loudnessLufs),
            },
            {
              role: "body_splice",
              sourceId: partner.id,
              filePath: partner.filePath,
              fileName: partner.fileName,
              trimStartSec: partnerStart,
              trimEndSec: e.endSec,
              durationSec: Math.round((e.endSec - partnerStart) * 100) / 100,
              crop: partner.activeCrop,
              sourceWidth: partner.width,
              sourceHeight: partner.height,
              gainDb: computeGainDbForSource(partner.loudnessLufs),
            },
          ],
          bodyIds: [body.id, partner.id],
          ending: e,
          midSpliceCount: 1,
          speedDeltaMax: sp.speedRatioDelta ?? 0,
          candList: relayCandDtos,
        });
      }
    }

    // Option 3: v2.3 4-source two-hop relay —— [body(B), body_splice(C), body_splice(D)]
    // 前提：合法 sp1（B→C）已通过连贯性/画质不降级/首段 ≥25s 校验，再找 C→D 的合法 sp2；
    // 任一条件不满足自然回退到 3 源/2 源，绝不硬凑。
    if (groupSources.length >= 3 && usableSplices.length > 0) {
      const spliceBySource = new Map<string, MashupMidSplicePointDto[]>();
      for (const sp of splicePoints) {
        for (const sid of [sp.sourceIdA, sp.sourceIdB]) {
          const arr = spliceBySource.get(sid) ?? [];
          arr.push(sp);
          spliceBySource.set(sid, arr);
        }
      }
      const lufsOf = (s: MashupSourceItemDto | undefined): number | null =>
        s && s.loudnessLufs !== null && s.loudnessLufs !== undefined ? s.loudnessLufs : null;
      const scoreSp2 = (sp: MashupMidSplicePointDto, cId: string) => {
        const dId = sp.sourceIdA === cId ? sp.sourceIdB : sp.sourceIdA;
        const d = groupSources.find((s) => s.id === dId);
        return (
          (sp.compatible ? 20 : 0) +
          (sp.audioCorr ?? 0.7) * 18 +
          (sp.nearSceneCut ? 8 : 0) +
          (d ? Math.min(15, d.usableBodySec / 35) : 0) -
          (sp.speedRatioDelta ?? 0) * 35
        );
      };

      for (const sp1 of usableSplices.slice(0, 4)) {
        const isA1 = sp1.sourceIdA === body.id;
        const cutB = isA1 ? sp1.timeA : sp1.timeB;
        const cId = isA1 ? sp1.sourceIdB : sp1.sourceIdA;
        const startInC = isA1 ? sp1.timeB : sp1.timeA;
        const cSrc = groupSources.find((s) => s.id === cId);
        if (!cSrc || cSrc.id === body.id) continue;
        const firstDur = Math.round((cutB - arcStartSec) * 100) / 100;
        if (firstDur < 25) continue;
        const hop1SpeedDelta = sp1.speedRatioDelta ?? 0;

        const legalSp2 = (spliceBySource.get(cSrc.id) ?? []).filter((sp2) => {
          const cIsA = sp2.sourceIdA === cSrc.id;
          const cIsB = sp2.sourceIdB === cSrc.id;
          if (!cIsA && !cIsB) return false;
          const cutC = cIsA ? sp2.timeA : sp2.timeB;
          const dId = cIsA ? sp2.sourceIdB : sp2.sourceIdA;
          const startInD = cIsA ? sp2.timeB : sp2.timeA;
          if (dId === body.id || dId === cSrc.id) return false;
          const dSrc = groupSources.find((s) => s.id === dId);
          if (!dSrc) return false;
          if (cutC < startInC + 25 || cutC > cSrc.bodyEndSec - 6) return false;
          if (dSrc.bodyEndSec - startInD < 25) return false;
          if (cSrc.qualityTier === "high" && dSrc.qualityTier === "low") return false;
          const lc = lufsOf(cSrc);
          const ld = lufsOf(dSrc);
          if (lc !== null && ld !== null && Math.abs(lc - ld) > 10) return false;
          if (sp2.compatible !== true) return false;
          if (
            !evaluateSpliceContinuity({
              sourceAId: cSrc.id,
              cutA: cutC,
              sourceBId: dSrc.id,
              cutB: startInD,
              matchedText: sp2.matchedText,
              subtitlesBySourceId,
            }).ok
          ) {
            return false;
          }
          if (
            splicePolicy === "relay_extend_only" &&
            !(dSrc.bodyEndSec - startInD > cSrc.bodyEndSec - cutC + 18)
          ) {
            return false;
          }
          return true;
        });
        legalSp2.sort((x, y) => scoreSp2(y, cSrc.id) - scoreSp2(x, cSrc.id));

        for (const sp2 of legalSp2.slice(0, 4)) {
          const cIsA2 = sp2.sourceIdA === cSrc.id;
          const cutC = cIsA2 ? sp2.timeA : sp2.timeB;
          const dId = cIsA2 ? sp2.sourceIdB : sp2.sourceIdA;
          const startInD = cIsA2 ? sp2.timeB : sp2.timeA;
          const dSrc = groupSources.find((s) => s.id === dId)!;
          const secondDur = Math.round((cutC - startInC) * 100) / 100;
          if (secondDur < 25) continue;
          if (overlapsHookRange(body.id, arcStartSec, cutB)) continue;
          if (overlapsHookRange(cSrc.id, startInC, cutC)) continue;
          if (startsAheadOfFlashHook(body.id, arcStartSec)) continue;
          if (startsAheadOfFlashHook(cSrc.id, startInC)) continue;
          if (startsAheadOfFlashHook(dSrc.id, startInD)) continue;

          const hop2RootEndings = (endingsBySource.get(dSrc.id) ?? [])
            .filter((e) => {
              if (e.endSec < startInD + 25) return false;
              if (overlapsHookRange(dSrc.id, startInD, e.endSec)) return false;
              const totalRaw = firstDur + secondDur + (e.endSec - startInD);
              const totalBodyOut = totalRaw / recipe.speedRatio;
              return totalBodyOut >= minBodyOutNeeded - 0.3 && totalBodyOut <= maxBodyOutAllowed + 0.3;
            })
            .slice()
            .sort((a, b) => b.score - a.score);

          const relay2CandDtos: MashupCandidateEndingDto[] = hop2RootEndings.slice(0, 6).map((e) => ({
            sourceId: dSrc.id,
            endSec: e.endSec,
            text: e.quote,
            score: e.score,
            reason: e.reason,
            resultingTotalSec:
              Math.round(
                (hookOut + (firstDur + secondDur + (e.endSec - startInD)) / recipe.speedRatio + outroDur) * 100,
              ) / 100,
          }));

          for (const e of hop2RootEndings) {
            if (requireUniqueEnding && isEndingAlreadyUsed(e.sourceId, e.endSec, e.quote)) continue;
            candidates.push({
              segs: [
                {
                  role: "body",
                  sourceId: body.id,
                  filePath: body.filePath,
                  fileName: body.fileName,
                  trimStartSec: arcStartSec,
                  trimEndSec: cutB,
                  durationSec: firstDur,
                  crop: body.activeCrop,
                  sourceWidth: body.width,
                  sourceHeight: body.height,
                  gainDb: computeGainDbForSource(body.loudnessLufs),
                },
                {
                  role: "body_splice",
                  sourceId: cSrc.id,
                  filePath: cSrc.filePath,
                  fileName: cSrc.fileName,
                  trimStartSec: startInC,
                  trimEndSec: cutC,
                  durationSec: secondDur,
                  crop: cSrc.activeCrop,
                  sourceWidth: cSrc.width,
                  sourceHeight: cSrc.height,
                  gainDb: computeGainDbForSource(cSrc.loudnessLufs),
                },
                {
                  role: "body_splice",
                  sourceId: dSrc.id,
                  filePath: dSrc.filePath,
                  fileName: dSrc.fileName,
                  trimStartSec: startInD,
                  trimEndSec: e.endSec,
                  durationSec: Math.round((e.endSec - startInD) * 100) / 100,
                  crop: dSrc.activeCrop,
                  sourceWidth: dSrc.width,
                  sourceHeight: dSrc.height,
                  gainDb: computeGainDbForSource(dSrc.loudnessLufs),
                },
              ],
              bodyIds: [body.id, cSrc.id, dSrc.id],
              ending: e,
              midSpliceCount: 2,
              speedDeltaMax: Math.max(hop1SpeedDelta, sp2.speedRatioDelta ?? 0),
              candList: relay2CandDtos,
            });
          }
        }
      }
    }
  }

  if (candidates.length === 0) return null;

  let best: BuiltChainCandidate | null = null;
  const entryMatched = Boolean(
    hook.bestEntryGroup && body.storyEntryGroup && entryGroupMatches(hook.bestEntryGroup, body.storyEntryGroup),
  );

  for (const c of candidates) {
    const bodyRaw = c.segs.reduce((a, s) => a + s.durationSec, 0);
    const totalDur = Math.round((hookOut + bodyRaw / recipe.speedRatio + outroDur) * 100) / 100;
    const durationCompliant = totalDur >= hardMinSec - 0.5 && totalDur <= softUpperSec + 0.5;
    if (directTailRepeat && totalDur < hardMinSec + 4.0 && groupSources.length > 1) {
      continue;
    }
    const durDistPen = Math.abs(bodyRaw / recipe.speedRatio - desiredBodyOut) / 45;
    const overrunPen = totalDur > rawMaxSec ? (totalDur - rawMaxSec) * 0.12 : 0;
    const qualBonus = body.qualityTier === "high" ? 3.0 : body.qualityTier === "medium" ? 1.2 : -3.5;
    const spliceBonus =
      c.midSpliceCount >= 2
        ? c.speedDeltaMax <= 0.12
          ? 3.0 + (c.bodyIds[c.bodyIds.length - 1] !== hook.source.id ? 0.4 : 0)
          : -0.6
        : c.midSpliceCount > 0
        ? c.speedDeltaMax <= 0.12
          ? 1.4
          : -0.6
        : 0.6;
    const relaySrcs = c.segs
      .filter((s) => s.role === "body_splice")
      .map((s) => groupSources.find((g) => g.id === s.sourceId))
      .filter((s): s is MashupSourceItemDto => Boolean(s));
    const rawSpliceLufsGap = relaySrcs.reduce((maxGap, ps) => {
      const pl = ps.loudnessLufs;
      if (pl === null || pl === undefined || body.loudnessLufs === null || body.loudnessLufs === undefined) {
        return maxGap;
      }
      return Math.max(maxGap, Math.abs(body.loudnessLufs - pl));
    }, 0);
    const lufsPen =
      (rawHookBodyLufsGap > 10.0 ? 35 : rawHookBodyLufsGap > 8.0 ? 12 : 0) +
      (rawSpliceLufsGap > 10.0 ? 30 : rawSpliceLufsGap > 8.0 ? 10 : 0);
    const aiEndBonus = c.ending.aiPicked ? 1.5 : 0;
    const entryBonus = entryMatched ? 2.2 : 0;
    const sameSourcePen =
      !hook.isFlashForward && groupSources.length > 1 && hook.source.id === body.id ? 7.5 : 0;
    const spoilerPen = spoilerOverlap * 6.0 + (directTailRepeat ? 3.5 : 0);
    const hookReusePen = (hookUseCount.get(hook.id) ?? 0) * 2.4;
    const arcKey = `${body.id}@${Math.round(arcStartSec / 30)}`;
    const bodyReusePen = (bodyArcUseCount.get(arcKey) ?? 0) * 2.0;
    const pubHookPen = isHookPublished(hook.source.id, hook.text) ? 4.0 : 0;
    const pubEndPen = isEndingPublished(c.ending.sourceId, c.ending.quote) ? 3.0 : 0;

    const score =
      hook.score * 1.1 +
      c.ending.score * 1.25 +
      aiEndBonus +
      qualBonus +
      spliceBonus +
      entryBonus +
      bridgeResult.scoreDelta -
      sameSourcePen -
      durDistPen -
      overrunPen -
      spoilerPen -
      lufsPen -
      hookReusePen -
      bodyReusePen -
      pubHookPen -
      pubEndPen;

    const endKey = `${c.ending.sourceId}@${Math.round(c.ending.endSec / 3)}`;
    const chainKey = `${hook.id}|${c.bodyIds.join("+")}@${Math.round(arcStartSec)}|${endKey}`;
    if (usedComboKeys.has(chainKey)) continue;

    if (isBetterChain({ ending: c.ending, score, durationCompliant }, best)) {
      best = {
        hook,
        bodySegs: c.segs,
        bodySourceIds: c.bodyIds,
        ending: c.ending,
        allCandidateEndings: c.candList,
        midSpliceCount: c.midSpliceCount,
        speedDeltaMax: c.speedDeltaMax,
        primaryBody: body,
        entryMatched,
        totalDurationSec: totalDur,
        durationCompliant,
        score,
        chainKey,
        hookToBodyBridge: bridgeResult.bridge,
      };
    }
  }
  return best;
}

// 时长、重播、撞尾与组合去重均校验后，单对求解和全组排片保持相同的选尾优先级。
function isBetterChain(
  candidate: Pick<BuiltChainCandidate, "ending" | "score" | "durationCompliant">,
  best: BuiltChainCandidate | null,
): boolean {
  if (!best) return true;
  if (candidate.durationCompliant !== best.durationCompliant) return candidate.durationCompliant;
  const clean = Boolean(candidate.ending.cleanTail);
  if (clean !== Boolean(best.ending.cleanTail)) return clean;
  return candidate.score > best.score;
}

export function solveMashupMatrixForGroup(options: {
  dramaTitle: string;
  groupOrientation: "portrait" | "landscape";
  groupSources: MashupSourceItemDto[];
  orientationMode: MashupOrientationMode;
  grpTargetCount: number;
  startClipNo: number;
  hookPool: HookCandidate[];
  bodyArcs: BodyArcAnchor[];
  endingsBySource: Map<string, EndingCandidate[]>;
  splicePoints: MashupMidSplicePointDto[];
  splicePolicy: MashupSplicePolicy;
  outros: OutroItemDto[];
  outroSelectionMode: MashupOutroSelectionMode;
  depthMode: MashupDepthMode;
  enableTransitionWhoosh: boolean;
  durationMode: MashupDurationMode;
  targetDurationSec?: number;
  hardMinSec: number;
  rawMaxSec: number;
  softUpperSec: number;
  subtitlesBySourceId: Map<string, SubtitleLine[]>;
  audioBySourceId?: Map<string, EpisodeAudioIndex>;
  lufsBySourceId: Map<string, number | null>;
  plannerUsed: "local_rules" | "cloud_ai";
  isVisionUsed: boolean;
  usedComboKeys: Set<string>;
  usedEndings: Array<{ sourceId: string; endSec: number; quote: string }>;
  initialHookUseCount?: Map<string, number>;
  diffs?: CutMutationDiffDto[];
  avoidFps: PublishedFingerprintRecordDto[];
  warnings: string[];
}): { clips: MashupClipDto[]; nextClipNo: number } {
  const {
    dramaTitle,
    groupOrientation,
    groupSources,
    orientationMode,
    grpTargetCount,
    hookPool,
    bodyArcs,
    endingsBySource,
    splicePoints,
    splicePolicy,
    outros,
    outroSelectionMode,
    depthMode,
    enableTransitionWhoosh,
    durationMode,
    targetDurationSec,
    hardMinSec,
    rawMaxSec,
    softUpperSec,
    subtitlesBySourceId,
    lufsBySourceId,
    plannerUsed,
    isVisionUsed,
    usedComboKeys,
    usedEndings,
    avoidFps,
    warnings,
  } = options;

  const canvas = targetCanvasFor(groupOrientation, orientationMode);
  // 先按换源后的真实起止点求解时长、防撞与复用。保留原候选给同源原子接缝。
  const crossHooks = new Map<HookCandidate, HookCandidate>();
  for (const hook of hookPool) {
    const id = hook.source.id;
    const trimEnd = resolveCrossSourceHookEnd(
      hook.trimStart, hook.trimEnd, subtitlesBySourceId.get(id) ?? [], options.audioBySourceId?.get(id),
    );
    if (trimEnd !== null && trimEnd <= hook.source.durationSec) {
      crossHooks.set(hook, trimEnd === hook.trimEnd ? hook : { ...hook, trimEnd });
    }
  }
  const resolvePair = (hook: HookCandidate, body: MashupSourceItemDto, start: number) => {
    if (hook.source.id === body.id) return { hook, start };
    const safeHook = crossHooks.get(hook);
    if (!safeHook) return null;
    const safeStart = resolveCrossSourceBodyStart(
      start, subtitlesBySourceId.get(body.id) ?? [], options.audioBySourceId?.get(body.id),
    );
    return safeStart === null ? null : { hook: safeHook, start: safeStart };
  };
  const longestSources = [...groupSources].sort((a, b) => b.usableBodySec - a.usableBodySec);
  const maxAchievableBody = longestSources[0]?.usableBodySec ?? 0;
  const maxHookDur = Math.max(...hookPool.map((h) => h.trimEnd - h.trimStart), 0);
  const avgOutroDur = outros.length > 0 ? outros[0].durationSec : 0;
  if (maxAchievableBody + maxHookDur + avgOutroDur < hardMinSec) {
    warnings.push(
      `当前分组最长可用连续正片仅 ${maxAchievableBody.toFixed(0)}s（含前贴/片尾约 ${(maxAchievableBody + maxHookDur + avgOutroDur).toFixed(0)}s），低于设定下限 ${hardMinSec}s，已尽力最大化延长。`,
    );
  }

  const desiredDurations = Array.from({ length: grpTargetCount }, (_, i) => {
    if (durationMode === "target_exact" && targetDurationSec) {
      return targetDurationSec;
    }
    const span = Math.max(10, rawMaxSec - hardMinSec);
    const frac = grpTargetCount <= 1 ? 0.5 : (i * 0.61803398875 + 0.2) % 1;
    return Math.round(hardMinSec + frac * span);
  });

  const isEndingAlreadyUsed = (sourceId: string, endSec: number, quote: string): boolean =>
    usedEndings.some((u) => areMashupEndingsColliding(u, { sourceId, endSec, quote }));

  const hookUseCount = new Map<string, number>(options.initialHookUseCount ?? []);
  const bodyArcUseCount = new Map<string, number>();
  const clips: MashupClipDto[] = [];
  let clipNoCounter = options.startClipNo;

  for (let slot = 0; slot < grpTargetCount; slot++) {
    const clipNo = clipNoCounter;
    const recipe = buildDedupRecipe(clipNo, depthMode, enableTransitionWhoosh);
    const outro = pickBestOutroForOrientation(outros, groupOrientation, slot, outroSelectionMode);
    const outroDur = outro ? Math.round(outro.durationSec * 100) / 100 : 0;
    const desiredDur = desiredDurations[slot];

    const searchSlot = (
      requireUniqueEnding: boolean,
      forbidSameSource: boolean,
    ): BuiltChainCandidate | null => {
      let bestCand: BuiltChainCandidate | null = null;
      for (const h of hookPool) {
        for (const ba of bodyArcs) {
          if (!h.isFlashForward && h.source.id === ba.body.id) {
            // M3: 真正按 forbidSameSource 控制多源同源过滤
            if (forbidSameSource && groupSources.length > 1) continue;
            if (!forbidSameSource && groupSources.length > 1) {
              // 放宽搜索时仍禁止同源前贴直接跳入长合集错峰中段
              if (Math.abs(ba.arcStartSec - ba.body.bodyStartSec) > 1.0) continue;
            }
            if (groupSources.length <= 1 && Math.abs(ba.arcStartSec - ba.body.bodyStartSec) > 1.0) continue;
          }
          // C6: 同开头复用 ≤2 次且同开头不得配同一结尾 —— 在搜索阶段即硬约束
          if ((hookUseCount.get(h.id) ?? 0) >= 2) continue;
          const pair = resolvePair(h, ba.body, ba.arcStartSec);
          if (!pair) continue;
          const cand = solveBestChainForPair({
            hook: pair.hook,
            body: ba.body,
            arcStartSec: pair.start,
            outroDur,
            recipe,
            desiredDur,
            requireUniqueEnding,
            groupSources,
            splicePoints,
            splicePolicy,
            endingsBySource,
            subtitlesBySourceId,
            hardMinSec,
            rawMaxSec,
            softUpperSec,
            usedComboKeys,
            isEndingAlreadyUsed,
            hookUseCount,
            bodyArcUseCount,
            avoidFps,
          });
          if (cand && isBetterChain(cand, bestCand)) {
            bestCand = cand;
          }
        }
      }
      return bestCand;
    };

    let chosen = searchSlot(true, true);
    if (!chosen) chosen = searchSlot(true, false);
    // C6: 全局结尾唯一为硬约束，绝不再降级 requireUniqueEnding=false 放行重复尾。
    if (!chosen) {
      warnings.push(
        `第 ${clipNo} 条在全局结尾唯一 + 同开头复用≤2 的硬约束下找不到合格组合，已诚实减少产量（不为凑条数放行重复尾或超限开头）。`,
      );
    }

    if (!chosen && longestSources[0] && hookPool.length > 0) {
      // C1: 兜底必须遍历候选并严格要求 fbBridge.reject === false；
      // 同源倒叙还需重新执行区间重叠与起点越点检查。无合格候选时宁可少出条，绝不放行被拒绝的倒叙组合。
      outer: for (const b of longestSources) {
        const candidateHooks = [
          ...hookPool.filter((hp) => hp.source.id !== b.id),
          ...hookPool.filter((hp) => hp.source.id === b.id && !hp.isFlashForward && hp.trimStart <= b.bodyStartSec + 1.0),
          ...hookPool.filter((hp) => hp.source.id === b.id && !hp.isFlashForward),
        ];
        for (const original of candidateHooks) {
          const pair = resolvePair(original, b, b.bodyStartSec);
          if (!pair) continue;
          const h = pair.hook;
          // C6: 同开头复用 ≤2 硬约束，兜底同样不得豁免
          if ((hookUseCount.get(h.id) ?? 0) >= 2) continue;
          const hDur = Math.round((h.trimEnd - h.trimStart) * 100) / 100;
          let fbBodyStart = pair.start;
          const fbBodyEnd = b.bodyEndSec;
          if (h.source.id === b.id && h.trimStart < fbBodyEnd - 0.5 && h.trimEnd > fbBodyStart + 0.5) {
            fbBodyStart = Math.max(fbBodyStart, h.trimEnd);
          }
          if (fbBodyEnd - fbBodyStart < 2.0) {
            // Fix Pass A：剩余区间过短直接拒绝该候选，绝不重置回 bodyStartSec 制造与前贴重叠
            continue;
          }
          // C1: 同源倒叙兜底必须重新执行区间重叠与起点越点检查
          if (h.isFlashForward && h.source.id === b.id) {
            const overlaps = fbBodyStart < h.trimEnd - 0.5 && fbBodyEnd > h.trimStart + 0.5;
            const startsAhead = fbBodyStart > h.trimStart - 1.0;
            if (overlaps || startsAhead) continue;
          }
          // C6: 全局结尾唯一硬约束，兜底同样不得放行重复尾
          const fbEndTxt = findRealEndTextForSegment(
            {
              role: "body",
              sourceId: b.id,
              filePath: b.filePath,
              fileName: b.fileName,
              trimStartSec: fbBodyStart,
              trimEndSec: fbBodyEnd,
              durationSec: fbBodyEnd - fbBodyStart,
              sourceWidth: b.width,
              sourceHeight: b.height,
              gainDb: 0,
            },
            subtitlesBySourceId,
          );
          if (isEndingAlreadyUsed(b.id, fbBodyEnd, fbEndTxt)) continue;
          const key = `${h.id}|${b.id}@fallback_${slot}`;
          if (usedComboKeys.has(key)) continue;
          const fbBridge = evaluateHookToBodyLink({
            hook: h,
            body: b,
            arcStartSec: fbBodyStart,
            subtitlesBySourceId,
            splicePoints,
            groupSources,
          });
          // C1: 兜底绝不允许放行已被拒绝的倒叙重播/越点组合
          if (fbBridge.reject) continue;

          const bDur = Math.round((fbBodyEnd - fbBodyStart) * 100) / 100;
          const seg: MashupSegmentDto = {
            role: "body",
            sourceId: b.id,
            filePath: b.filePath,
            fileName: b.fileName,
            trimStartSec: fbBodyStart,
            trimEndSec: fbBodyEnd,
            durationSec: bDur,
            crop: b.activeCrop,
            sourceWidth: b.width,
            sourceHeight: b.height,
            gainDb: computeGainDbForSource(b.loudnessLufs),
          };
          const tot = Math.round(((hDur + bDur) / recipe.speedRatio + outroDur) * 100) / 100;
          chosen = {
            hook: h,
            bodySegs: [seg],
            bodySourceIds: [b.id],
            ending: {
              sourceId: b.id,
              endSec: fbBodyEnd,
              score: 7.0,
              quote: fbEndTxt,
              reason: "最长可用全段兜底（已通过倒叙拒绝与全局唯一尾校验）",
              aiPicked: false,
            },
            allCandidateEndings: [],
            midSpliceCount: 0,
            speedDeltaMax: 0,
            primaryBody: b,
            entryMatched: false,
            totalDurationSec: tot,
            durationCompliant: tot >= hardMinSec - 0.5 && tot <= softUpperSec + 0.5,
            score: 5.0,
            chainKey: key,
            hookToBodyBridge: fbBridge.bridge,
          };
          break outer;
        }
      }
      if (!chosen) {
        warnings.push(
          `第 ${clipNo} 条兜底同样未找到满足「倒叙拒绝 + 全局唯一尾 + 开头复用≤2」的合格组合，已诚实减少产量。`,
        );
      }
    }

    if (!chosen) break;

    clipNoCounter++;
    usedComboKeys.add(chosen.chainKey);
    usedEndings.push({
      sourceId: chosen.ending.sourceId,
      endSec: chosen.ending.endSec,
      quote: chosen.ending.quote,
    });
    hookUseCount.set(chosen.hook.id, (hookUseCount.get(chosen.hook.id) ?? 0) + 1);
    const arcKey = `${chosen.primaryBody.id}@${Math.round(chosen.bodySegs[0].trimStartSec / 30)}`;
    bodyArcUseCount.set(arcKey, (bodyArcUseCount.get(arcKey) ?? 0) + 1);

    const original = hookPool.find((h) => h.id === chosen!.hook.id);
    if (original && original.trimEnd !== chosen.hook.trimEnd) {
      options.diffs?.push({
        round: "seam_dedup", clipNo, field: "endAbsSec",
        beforeValue: `hook ${original.source.id}@${original.trimEnd.toFixed(2)}s`,
        afterValue: `hook ${original.source.id}@${chosen.hook.trimEnd.toFixed(2)}s`,
        reason: "跨源前贴按上一句收声、字幕换句和下次起音修整后配对",
      });
    }
    const hookDur = Math.round((chosen.hook.trimEnd - chosen.hook.trimStart) * 100) / 100;
    const rawSegments: MashupSegmentDto[] = [
      {
        role: "hook",
        sourceId: chosen.hook.source.id,
        filePath: chosen.hook.source.filePath,
        fileName: chosen.hook.source.fileName,
        trimStartSec: chosen.hook.trimStart,
        trimEndSec: chosen.hook.trimEnd,
        durationSec: hookDur,
        crop: chosen.hook.source.activeCrop,
        sourceWidth: chosen.hook.source.width,
        sourceHeight: chosen.hook.source.height,
        gainDb: computeGainDbForSource(chosen.hook.source.loudnessLufs),
      },
      ...chosen.bodySegs,
    ];
    if (outro) {
      rawSegments.push({
        role: "outro",
        sourceId: outro.id,
        filePath: outro.filePath,
        fileName: outro.fileName,
        trimStartSec: 0,
        trimEndSec: outroDur,
        durationSec: outroDur,
        crop: null,
        sourceWidth: outro.width,
        sourceHeight: outro.height,
        gainDb: 0,
      });
    }
    const segments = rebalanceClipSegmentGains(rawSegments, lufsBySourceId);

    const totalDurationSec = computeWallClockDurationSec(segments, recipe.speedRatio);
    const durationCompliant =
      totalDurationSec >= hardMinSec - 0.5 && totalDurationSec <= softUpperSec + 0.5;
    // C6: isEndingUnique 必须根据全批实际尾点分布计算，绝不硬编码 true。
    const thisEndSec = chosen.bodySegs[chosen.bodySegs.length - 1]?.trimEndSec ?? chosen.ending.endSec;
    const thisEndSrc = chosen.ending.sourceId;
    const sameEndCount = usedEndings.filter((u) =>
      areMashupEndingsColliding(u, {
        sourceId: thisEndSrc,
        endSec: thisEndSec,
        quote: chosen.ending.quote,
      }),
    ).length;
    const isEndingActuallyUnique = sameEndCount <= 1;
    const originality = computeOriginalityScore({
      hookSourceId: chosen.hook.source.id,
      bodySourceIds: chosen.bodySourceIds,
      midSpliceCount: chosen.midSpliceCount,
      ctaStrippedOnBody: chosen.primaryBody.ctaDetected,
      hasOwnOutro: Boolean(outro),
      recipe,
      bodyQualityTier: chosen.primaryBody.qualityTier,
      blackBarFixed: Boolean(chosen.primaryBody.activeCrop || chosen.hook.source.activeCrop),
      isLongMinedFlashHook: chosen.hook.isFlashForward,
      isEndingUnique: isEndingActuallyUnique,
      isAiDriven: plannerUsed === "cloud_ai",
    });
    const bridge = chosen.hookToBodyBridge;
    const hasBridgeRisk = Boolean(bridge?.riskNote);
    const directorQuality = computeDirectorQualityScore({
      hookScore: chosen.hook.score,
      hookDurationSec: hookDur,
      endingScore: chosen.ending.score,
      hasDistinctHook: chosen.hook.source.hasDistinctHook || chosen.hook.isFlashForward,
      entryMatched: chosen.entryMatched,
      speedDeltaMax: chosen.speedDeltaMax,
      bodyQualityTier: chosen.primaryBody.qualityTier,
      durationCompliant,
      aiDriven: plannerUsed === "cloud_ai",
      hasBridgeRisk,
      isTruePreRoll: chosen.hook.origin === "opening_pre_roll" || chosen.hook.origin === "asset_bank",
    });

    const origin: MashupClipOrigin =
      plannerUsed === "cloud_ai"
        ? isVisionUsed
          ? "ai_vision_director"
          : "ai_director"
        : "local_fallback";

    const rejectedNotes: Array<{ label: string; whyWeaker: string }> = [];
    const weakerHook = hookPool.find(
      (hp) => hp.id !== chosen!.hook.id && hp.score < chosen!.hook.score - 0.1,
    );
    if (weakerHook) {
      const scoreDiff = (chosen.hook.score - weakerHook.score).toFixed(1);
      const originDiff = chosen.hook.origin !== weakerHook.origin
        ? `，来源类型 ${formatHookOriginLabel(weakerHook.origin)} vs ${formatHookOriginLabel(chosen.hook.origin)}`
        : "";
      rejectedNotes.push({
        label: `备选前贴 ${weakerHook.source.id}「${weakerHook.text.slice(0, 18)}」(${weakerHook.score.toFixed(1)}分)`,
        whyWeaker: `前贴综合分差 ${scoreDiff}${originDiff}`,
      });
    }
    const altEnd = chosen.allCandidateEndings.find((ce) => Math.abs(ce.endSec - chosen!.ending.endSec) > 8);
    if (altEnd) {
      rejectedNotes.push({
        label: `备选结尾 ${altEnd.sourceId}@${altEnd.endSec.toFixed(0)}s「${altEnd.text.slice(0, 16)}」(${altEnd.score.toFixed(1)}分)`,
        whyWeaker: `结尾评分差 ${(chosen.ending.score - altEnd.score).toFixed(1)} 分`,
      });
    }

    const hookOrigin = chosen.hook.origin;
    const hookOriginLabel = formatHookOriginLabel(hookOrigin);
    const hookSelectionReason = chosen.hook.reason;
    const bodyLeadText = bridge?.bodyLeadText ?? "";

    const bridgeFact = bridge
      ? `【衔接】${bridge.label}（${bridge.detail}）`
      : "";
    const bridgeRisk = bridge?.riskNote ? `；注意：${bridge.riskNote}` : "";
    const whyThisCombo = `【${hookOriginLabel}·${chosen.hook.category}】${chosen.hook.reason}；${bridgeFact}【主体】${chosen.bodySourceIds.join(" → 接力 ")}（${chosen.primaryBody.width}×${chosen.primaryBody.height}），【悬念尾】「${chosen.ending.quote.slice(0, 26)}」：${chosen.ending.reason}${bridgeRisk}。`;
    const relayHops = buildRelayHopsForClip(
      { segments },
      groupSources,
      subtitlesBySourceId,
      splicePoints,
    );
    const endingHook = buildEndingHookForClip(
      { segments, endText: chosen.ending.quote },
      subtitlesBySourceId,
      chosen.ending.score,
      chosen.ending.reason,
    );

    clips.push({
      no: clipNo,
      title: `${dramaTitle}-${chosen.hook.category}${String(clipNo).padStart(2, "0")}`,
      orientation: canvas.orientation,
      targetWidth: canvas.width,
      targetHeight: canvas.height,
      segments,
      hookSourceId: chosen.hook.source.id,
      bodySourceIds: chosen.bodySourceIds,
      outroId: outro?.id ?? null,
      outroFileName: outro?.fileName ?? null,
      totalDurationSec,
      hookDurationSec: hookDur,
      midSpliceCount: chosen.midSpliceCount,
      dedupRecipe: recipe,
      originality,
      directorQuality,
      origin,
      durationCompliant,
      candidateEndings: chosen.allCandidateEndings,
      audioCheckOk: true,
      audioNote: "待 04 原片 PCM 三轮闸门复核",
      hookText: chosen.hook.text,
      endText: chosen.ending.quote,
      hookOrigin,
      hookOriginLabel,
      hookSelectionReason,
      bodyLeadText,
      hookToBodyBridge: bridge,
      ...(relayHops.length > 0 ? { relayHops } : {}),
      ...(endingHook ? { endingHook } : {}),
      aiScore: Math.round(Math.min(9.9, Math.max(5.5, (chosen.hook.score + chosen.ending.score) / 2)) * 10) / 10,
      whyThisCombo,
      rejectedComboNotes: rejectedNotes,
    });
  }

  return { clips, nextClipNo: clipNoCounter };
}
